import { expect, it } from 'vitest';
import { advanceBFTapping, BF_TAPPING_TIMING, initialBFTappingState, pauseBFTapping, releasedBFTappingAt, resetBFTapping, sampleBFTapping, setBFTappingTap, startBFTapping } from './bfTappingState';
import { departTorpedoBof, initialTorpedoBofState, stageTorpedoBof } from './torpedoBofState';

it('completes the reproduced fractional endpoint and admits only the same downstream car', () => {
  const opened = setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8.000001), true);
  const closed = advanceBFTapping(opened, 12.1);
  expect(closed.intervals[0]).toEqual({ start_s: 8.000001, end_s: 20.000000999999997 });
  expect(closed.tapOpen).toBe(false);
  expect(sampleBFTapping(closed).released).toBe(1);
  expect(releasedBFTappingAt(closed, closed.time_s)).toBe(1);
  const done = advanceBFTapping(closed, 100);
  const frame = sampleBFTapping(done);
  expect(done.status).toBe('finished');
  expect(done.time_s).toBe(20.000000999999997 + 6 + .2);
  expect(frame.phase).toBe('received');
  expect(frame.quantities).toEqual({ solid: 0, molten: 0, runner: 0, falling: 0, received: 1 });
  expect(frame.cumulativeAt(0)).toBe(1);
  expect(frame.cumulativeAt(6)).toBe(1);
  expect(frame.cumulativeAt(6.2)).toBe(1);
  expect(frame.cumulativeAt(6.2 + 1e-8)).toBeLessThan(1);
  expect(frame.outflowAt(0)).toBe(0);
  const admission = { tapping: done, bindingKey: 'same-car', sourceReady: true, hardwareReady: true };
  const car = stageTorpedoBof(initialTorpedoBofState('same-car'), admission);
  expect(departTorpedoBof(car, admission).stage).toBe('outbound');
  expect(departTorpedoBof(car, { ...admission, bindingKey: 'other-car' })).toBe(car);
  expect(stageTorpedoBof(initialTorpedoBofState('same-car'), { ...admission, tapping: closed }).stage).toBe('waiting-load');
  const exactStep = advanceBFTapping(opened, 12);
  expect(exactStep.tapOpen).toBe(false);
  expect(sampleBFTapping(exactStep).released).toBe(1);
});

it('retains a genuinely incomplete 1e-9 fraction and preserves inventory on reopen', () => {
  const opened = setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8.000001), true);
  const partial = setBFTappingTap(advanceBFTapping(opened, 12 * (1 - 1e-9)), false);
  const held = advanceBFTapping(partial, 100), before = sampleBFTapping(held);
  expect(held.status).toBe('running');
  expect(before.released).toBeLessThan(1);
  expect(before.quantities.molten).toBeGreaterThan(0);
  expect(before.quantities.received).toBe(before.released);
  expect(before.cumulativeAt(6.2)).toBe(before.released);
  const reopened = setBFTappingTap(held, true);
  expect(sampleBFTapping(reopened).quantities).toEqual(before.quantities);
  const done = advanceBFTapping(reopened, 100);
  expect(done.status).toBe('finished');
  expect(sampleBFTapping(done).quantities).toEqual({ solid: 0, molten: 0, runner: 0, falling: 0, received: 1 });
});

it('keeps the same single charge closed and molten until deliberate release', () => {
  const ready = initialBFTappingState();
  expect(startBFTapping(ready, false)).toBe(ready);
  let state = advanceBFTapping(startBFTapping(ready, true), 100);
  expect(sampleBFTapping(state).quantities).toEqual({ solid: 0, molten: 1, runner: 0, falling: 0, received: 0 });
  expect(state.tapOpen).toBe(false);
  state = setBFTappingTap(state, true);
  expect(sampleBFTapping(state).quantities.received).toBe(0);
  const arrived = advanceBFTapping(state, BF_TAPPING_TIMING.runner_s + BF_TAPPING_TIMING.fall_s + .1);
  expect(sampleBFTapping(arrived).quantities.received).toBeGreaterThan(0);
});

it('conserves nonnegative trace quantity across melt, reclose, residual drain and completion', () => {
  let state = startBFTapping(initialBFTappingState(), true);
  let previousSolid = 1, previousReceived = 0;
  for (let index = 0; index < 1000; index++) {
    if (index === 180 || index === 300) state = setBFTappingTap(state, true);
    if (index === 220) state = setBFTappingTap(state, false);
    state = advanceBFTapping(state, .05);
    const frame = sampleBFTapping(state), q = frame.quantities;
    expect(Object.values(q).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    for (const value of Object.values(q)) { expect(value).toBeGreaterThanOrEqual(0); expect(value).toBeLessThanOrEqual(1); }
    expect(q.solid).toBeLessThanOrEqual(previousSolid);
    expect(q.received).toBeGreaterThanOrEqual(previousReceived);
    previousSolid = q.solid; previousReceived = q.received;
  }
  expect(state.status).toBe('finished');
  expect(sampleBFTapping(state).quantities).toEqual({ solid: 0, molten: 0, runner: 0, falling: 0, received: 1 });
  expect(startBFTapping(state, true)).toBe(state);
});

it('drains already released material with the tap closed and forbids early opening', () => {
  let state = startBFTapping(initialBFTappingState(), true);
  expect(setBFTappingTap(state, true)).toBe(state);
  state = advanceBFTapping(state, BF_TAPPING_TIMING.melt_end_s);
  state = advanceBFTapping(setBFTappingTap(state, true), 1);
  state = setBFTappingTap(state, false);
  const before = sampleBFTapping(state);
  state = advanceBFTapping(state, 10);
  const after = sampleBFTapping(state);
  expect(after.released).toBe(before.released);
  expect(after.quantities.received).toBeGreaterThan(before.quantities.received);
  expect(after.quantities.runner + after.quantities.falling).toBe(0);
  expect(after.quantities.molten).toBe(before.quantities.molten);
});

it('freezes on pause, rejects invalid elapsed and ignores stale epoch callbacks after local reset', () => {
  let state = advanceBFTapping(startBFTapping(initialBFTappingState(), true), 3);
  const oldEpoch = state.epoch;
  state = pauseBFTapping(state);
  expect(advanceBFTapping(state, 3)).toBe(state);
  for (const delta of [0, -1, NaN, Infinity]) expect(advanceBFTapping(startBFTapping(state, true), delta)).toEqual(startBFTapping(state, true));
  const reset = resetBFTapping(state);
  expect(reset.epoch).toBe(oldEpoch + 1);
  expect(reset.intervals).toEqual([]);
  expect(sampleBFTapping(reset).quantities.solid).toBe(1);
  const restarted = startBFTapping(reset, true);
  expect(advanceBFTapping(restarted, 3, oldEpoch)).toBe(restarted);
});

it('samples the same result with a single step or many small steps', () => {
  const start = setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), BF_TAPPING_TIMING.melt_end_s), true);
  let partitioned = start;
  for (let index = 0; index < 100; index++) partitioned = advanceBFTapping(partitioned, .01);
  const a = sampleBFTapping(partitioned), b = sampleBFTapping(advanceBFTapping(start, 1));
  for (const key of ['solid', 'molten', 'runner', 'falling', 'received'] as const) expect(a.quantities[key]).toBeCloseTo(b.quantities[key], 12);
});
