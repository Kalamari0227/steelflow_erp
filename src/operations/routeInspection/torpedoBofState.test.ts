import { expect, it } from 'vitest';
import { advanceBFTapping, initialBFTappingState, sampleBFTapping, setBFTappingTap, startBFTapping } from './bfTappingState';
import { advanceTorpedoBof, departTorpedoBof, initialTorpedoBofState, pauseTorpedoBof, resetTorpedoBof, resumeTorpedoBof, sampleTorpedoBof, setTorpedoBofGate, stageTorpedoBof } from './torpedoBofState';
import type { TorpedoBofAdmission } from './torpedoBofState';

const loadedBF = () => advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
const admission = (): TorpedoBofAdmission => ({ tapping: loadedBF(), bindingKey: 'same-parcel-and-source:epoch0', sourceReady: true, hardwareReady: true });
const loaded = () => { const a = admission(); return stageTorpedoBof(initialTorpedoBofState(a.bindingKey), a); };
const docked = () => advanceTorpedoBof(departTorpedoBof(loaded(), admission()), 100);

it('keeps an unbound empty receiver empty and rejects partial, open, stale or unready departures', () => {
  expect(sampleTorpedoBof(initialTorpedoBofState(), 0).quantities).toEqual({ car: 0, transfer: 0, bof: 0 });
  const a = admission(), ready = loaded();
  const partial = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 8);
  for (const invalid of [{ ...a, tapping: partial }, { ...a, tapping: { ...a.tapping, tapOpen: true } }, { ...a, sourceReady: false }, { ...a, hardwareReady: false }, { ...a, bindingKey: 'different-parcel' }]) {
    expect(departTorpedoBof(ready, invalid)).toBe(ready);
  }
  expect(sampleBFTapping(partial).quantities.received).toBeGreaterThan(0);
  expect(sampleBFTapping(partial).quantities.received).toBeLessThan(1);
});

it('travels continuously with the whole charge and stops at the deliberate dock permission boundary', () => {
  let state = departTorpedoBof(loaded(), admission()), previous = sampleTorpedoBof(state, 1).position;
  expect(setTorpedoBofGate(state, true, true)).toBe(state);
  for (let index = 0; index < 500 && state.stage !== 'docked'; index++) {
    state = advanceTorpedoBof(state, .1);
    const frame = sampleTorpedoBof(state, 1);
    expect(frame.position.distanceTo(previous)).toBeLessThan(.28);
    expect(frame.quantities).toEqual({ car: 1, transfer: 0, bof: 0 }); previous = frame.position;
  }
  expect(state.stage).toBe('docked'); expect(state.status).toBe('paused');
  expect(previous.toArray()).toEqual([178.55, 5.2, 9.6]);
  expect(sampleTorpedoBof(advanceTorpedoBof(departTorpedoBof(loaded(), admission()), 100000), 1).quantities).toEqual({ car: 1, transfer: 0, bof: 0 });
  expect(setTorpedoBofGate(state, true, false)).toBe(state);
});

it('retains positive transit inventory before the original BOF receives anything and returns the same empty charge', () => {
  const start = setTorpedoBofGate(docked(), true, true), early = advanceTorpedoBof(start, .000001);
  const earlyFrame = sampleTorpedoBof(early, 1);
  expect(earlyFrame.departed).toBeGreaterThan(0); expect(earlyFrame.arrived).toBe(0);
  expect(earlyFrame.quantities.transfer).toBe(earlyFrame.departed);
  let state = start, previousArrival = 0;
  for (let index = 0; index < 1200 && state.status !== 'finished'; index++) {
    state = advanceTorpedoBof(state, .05);
    const frame = sampleTorpedoBof(state, 1), q = frame.quantities;
    expect(Object.values(q).every(value => Number.isFinite(value) && value >= 0)).toBe(true);
    expect(q.car + q.transfer + q.bof).toBeCloseTo(1, 12);
    expect(frame.arrived).toBeGreaterThanOrEqual(previousArrival); previousArrival = frame.arrived;
    if (state.stage === 'return') { expect(q).toEqual({ car: 0, transfer: 0, bof: 1 }); expect(state.gateOpen).toBe(false); }
  }
  expect(state.stage).toBe('returned'); expect(state.status).toBe('finished');
  expect(sampleTorpedoBof(state, 1).position.toArray()).toEqual([118.25, .34, 10.11]);
  expect(departTorpedoBof(state, admission())).toBe(state); expect(setTorpedoBofGate(state, true, true)).toBe(state);
});

it('preserves pause when changing the gate, holds upstream cargo and drains only released material after resume', () => {
  const flowing = advanceTorpedoBof(setTorpedoBofGate(docked(), true, true), .5), paused = pauseTorpedoBof(flowing);
  const closed = setTorpedoBofGate(paused, false, true);
  expect(closed.status).toBe('paused'); expect(advanceTorpedoBof(closed, 10)).toBe(closed);
  const residual = advanceTorpedoBof(resumeTorpedoBof(closed, admission()), 2), before = sampleTorpedoBof(closed, 1), after = sampleTorpedoBof(residual, 1);
  expect(after.departed).toBe(before.departed); expect(after.arrived).toBe(before.departed);
  expect(after.quantities.car).toBe(before.quantities.car); expect(after.quantities.transfer).toBe(0);
  const reopened = setTorpedoBofGate(residual, true, true);
  expect(sampleTorpedoBof(advanceTorpedoBof(reopened, 1000), 1).quantities).toEqual({ car: 0, transfer: 0, bof: 1 });
});

it('ignores invalid deltas and stale epochs, rewinds quantities together and requires explicit rebinding', () => {
  const running = departTorpedoBof(loaded(), admission());
  for (const delta of [0, -.1, NaN, Infinity, -Infinity]) expect(advanceTorpedoBof(running, delta)).toBe(running);
  const done = advanceTorpedoBof(setTorpedoBofGate(docked(), true, true), 1000), reset = resetTorpedoBof(done, admission());
  expect(reset.epoch).toBe(done.epoch + 1); expect(sampleTorpedoBof(reset, 1).quantities).toEqual({ car: 1, transfer: 0, bof: 0 });
  const restarted = departTorpedoBof(reset, admission());
  expect(advanceTorpedoBof(restarted, 10, { epoch: done.epoch, bindingKey: done.bindingKey })).toBe(restarted);
  expect(advanceTorpedoBof(restarted, 10, { epoch: restarted.epoch, bindingKey: 'old-product' })).toBe(restarted);
  const changed = { ...admission(), bindingKey: 'new-runtime-mesh' };
  expect(stageTorpedoBof(restarted, changed).status).toBe('paused');
  expect(stageTorpedoBof(restarted, changed).bindingKey).toBe(restarted.bindingKey);
  expect(resetTorpedoBof(restarted, changed).bindingKey).toBe('new-runtime-mesh');
});

it('produces the same finished inventory and pose for large or finely partitioned post-permission time', () => {
  const start = setTorpedoBofGate(docked(), true, true), large = advanceTorpedoBof(start, 100);
  let fine = start;
  for (let index = 0; index < 1000; index++) fine = advanceTorpedoBof(fine, .1);
  expect(fine.stage).toBe(large.stage); expect(fine.status).toBe(large.status);
  expect(sampleTorpedoBof(fine, 1).quantities).toEqual(sampleTorpedoBof(large, 1).quantities);
  expect(sampleTorpedoBof(fine, 1).position.toArray()).toEqual(sampleTorpedoBof(large, 1).position.toArray());
});

it('recouples lift support before arm withdrawal and unlocks before low rail departure during empty return', () => {
  const returning = advanceTorpedoBof(setTorpedoBofGate(docked(), true, true), 9.2);
  expect(returning.stage).toBe('return');
  for (const [time, engagement, release, lock] of [[31.75, 1, .5, 1], [31.25, .5, 0, 1], [20.75, 0, 0, .5], [20.49, 0, 0, 0]] as const) {
    const frame = sampleTorpedoBof(advanceTorpedoBof(returning, 39 - time), 1);
    expect(frame.upperEngagement).toBeCloseTo(engagement, 10);
    expect(frame.liftRelease).toBeCloseTo(release, 10);
    expect(frame.platformLock).toBeCloseTo(lock, 10);
    expect(frame.quantities).toEqual({ car: 0, transfer: 0, bof: 1 });
    if (time >= 31) expect(frame.position.toArray()).toEqual([172.3, 5.2, 9.4]);
    if (time === 20.49) expect(frame.position.x).toBeLessThan(172.3);
  }
});
