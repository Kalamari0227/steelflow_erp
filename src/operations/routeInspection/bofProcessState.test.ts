import { expect, it } from 'vitest';
import { advanceBofProcess, initialBofProcessState, pauseBofProcess, resetBofProcess, sampleBofProcess, sampleBofProcessGate, setBofProcessGate, startBofProcess } from './bofProcessState';

const ready = () => initialBofProcessState('same-pool-and-returned-car');
const processed = () => advanceBofProcess(startBofProcess(ready(), true), 6);

it('freezes gate request, release intervals and stage during an explicit pause while allowing processed manual admission', () => {
  const flowing = advanceBofProcess(setBofProcessGate(processed(), true, true), .4), paused = pauseBofProcess(flowing);
  expect(setBofProcessGate(paused, false, true)).toBe(paused);
  expect(setBofProcessGate(paused, true, true)).toBe(paused);
  expect(setBofProcessGate(processed(), true, true).status).toBe('running');
});

it('keeps an unbound downstream state empty instead of duplicating the transport inventory', () => {
  const waiting = initialBofProcessState();
  expect(sampleBofProcess(waiting).quantities).toEqual({ bof: 0, transit: 0, ladle: 0 });
  expect(startBofProcess(waiting, true)).toBe(waiting);
});

it('holds the same hot metal through six seconds of processing and requires deliberate discharge', () => {
  const start = startBofProcess(ready(), true), before = advanceBofProcess(start, 5.999), done = advanceBofProcess(before, 100);
  expect(sampleBofProcess(before).form).toBe('HOT_METAL');
  expect(sampleBofProcess(done).form).toBe('LIQUID_STEEL');
  expect(done.stage).toBe('processed'); expect(done.process_s).toBe(6); expect(done.status).toBe('paused');
  expect(sampleBofProcess(done).quantities).toEqual({ bof: 1, transit: 0, ladle: 0 });
  expect(setBofProcessGate(before, true, true)).toBe(before);
  expect(startBofProcess(ready(), false).status).toBe('ready');
});

it('keeps a positive finite transit slug and only completes after the last released material arrives', () => {
  const opened = setBofProcessGate(processed(), true, true), early = sampleBofProcess(advanceBofProcess(opened, .1));
  expect(early.quantities).toEqual({ bof: .9875, transit: .0125, ladle: 0 });
  const empty = advanceBofProcess(opened, 8);
  expect(empty.gateOpen).toBe(false); expect(empty.status).toBe('running');
  expect(sampleBofProcess(empty).quantities.transit).toBeCloseTo(.15, 12);
  const done = advanceBofProcess(empty, 1.2);
  expect(done.status).toBe('finished'); expect(done.stage).toBe('received');
  expect(sampleBofProcess(done).quantities).toEqual({ bof: 0, transit: 0, ladle: 1 });
});

it('ignores paused gate commands and drains only released inventory after resume and close', () => {
  const flowing = advanceBofProcess(setBofProcessGate(processed(), true, true), .4), paused = pauseBofProcess(flowing);
  expect(setBofProcessGate(paused, false, true)).toBe(paused);
  expect(advanceBofProcess(paused, 100)).toBe(paused);
  const closed = setBofProcessGate(startBofProcess(paused, true), false, true);
  const draining = advanceBofProcess(closed, 2), q = sampleBofProcess(draining).quantities;
  expect(q).toEqual({ bof: .95, transit: 0, ladle: .05 });
  expect(draining.stage).toBe('processed'); expect(draining.status).toBe('paused');
});

it('holds the physical gate open until its accounted inlet tail clears and cancels pending closure on reopen', () => {
  const opened = setBofProcessGate(processed(), true, true), closed = setBofProcessGate(advanceBofProcess(opened, .4), false, true);
  const passageS = 1.2 * .003 / (1.149999976158142 - .5);
  for (const delta of [0, .001, .003, .006, .010]) {
    const state = advanceBofProcess(closed, delta), gate = sampleBofProcessGate(state);
    expect(gate.requested_open).toBe(false); expect(gate.actual_open).toBe(delta < passageS);
    expect(gate.passage_s).toBeCloseTo(passageS, 14);
    expect(gate.passage_quantity + gate.lower_transit_quantity).toBeCloseTo(sampleBofProcess(state).quantities.transit, 14);
  }
  const tail = advanceBofProcess(closed, .003), paused = pauseBofProcess(tail);
  expect(advanceBofProcess(paused, 10)).toBe(paused); expect(setBofProcessGate(paused, true, true)).toBe(paused);
  const reopened = setBofProcessGate(startBofProcess(paused, true), true, true);
  expect(sampleBofProcess(reopened).quantities).toEqual(sampleBofProcess(tail).quantities);
  expect(sampleBofProcessGate(advanceBofProcess(reopened, .01)).actual_open).toBe(true);
  const automatic = advanceBofProcess(opened, 8);
  expect(sampleBofProcessGate(automatic).closing_clearance).toBe(true);
  expect(sampleBofProcessGate(advanceBofProcess(automatic, .006)).actual_open).toBe(false);
  expect(sampleBofProcessGate(resetBofProcess(tail, true)).actual_open).toBe(false);
});

it('conserves normalized trace during partial release, reclose, reopen and arbitrary time partitions', () => {
  let state = setBofProcessGate(processed(), true, true);
  for (let index = 0; index < 700; index++) {
    if (index === 10) state = setBofProcessGate(state, false, true);
    if (index === 60) state = setBofProcessGate(state, true, true);
    state = advanceBofProcess(state, .031);
    const q = sampleBofProcess(state).quantities;
    expect(Object.values(q).every(value => Number.isFinite(value) && value >= 0)).toBe(true);
    expect(q.bof + q.transit + q.ladle).toBeCloseTo(1, 12);
  }
  expect(state.status).toBe('finished');
  const large = advanceBofProcess(setBofProcessGate(processed(), true, true), 100);
  expect(sampleBofProcess(state).quantities).toEqual(sampleBofProcess(large).quantities);
});

it('rejects invalid deltas and stale callbacks and resets only against an admitted same receipt', () => {
  const flowing = advanceBofProcess(setBofProcessGate(processed(), true, true), 2);
  for (const delta of [0, -1, NaN, Infinity]) expect(advanceBofProcess(flowing, delta)).toBe(flowing);
  expect(advanceBofProcess(flowing, 1, { epoch: 99, bindingKey: flowing.bindingKey })).toBe(flowing);
  expect(advanceBofProcess(flowing, 1, { epoch: flowing.epoch, bindingKey: 'foreign' })).toBe(flowing);
  expect(setBofProcessGate(flowing, false, false)).toBe(flowing);
  expect(resetBofProcess(flowing, false)).toBe(flowing);
  const reset = resetBofProcess(flowing, true);
  expect(reset.epoch).toBe(flowing.epoch + 1); expect(reset.gateOpen).toBe(false);
  expect(sampleBofProcess(reset).form).toBe('HOT_METAL');
  expect(sampleBofProcess(reset).quantities).toEqual({ bof: 1, transit: 0, ladle: 0 });
});
