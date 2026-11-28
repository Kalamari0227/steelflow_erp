// @vitest-environment node
import { expect, it } from 'vitest';
import { advanceFirstLadleLf, confirmFirstLadleLf, initialFirstLadleLfState, pauseFirstLadleLf, sampleFirstLadleLf, startFirstLadleLf } from './firstLadleLfState';

it('requires an explicit request, preserves the same eight milliliters and waits for physical docking proof', () => {
  const ready = initialFirstLadleLfState('same-receipt', 3);
  expect(advanceFirstLadleLf(ready, 100)).toBe(ready);
  expect(startFirstLadleLf(ready, false)).toBe(ready);
  let state = startFirstLadleLf(ready, true);
  for (let i = 0; i < 600 && state.status === 'running'; i++) {
    state = advanceFirstLadleLf(state, .1);
    const frame = sampleFirstLadleLf(state);
    expect(frame.quantities.bof + frame.quantities.transit + frame.quantities.ladle + frame.quantities.lf).toBe(1);
    expect(frame.volume_m3).toBe(8e-6);
  }
  expect(state.status).toBe('verifying');
  expect(state.stage).toBe('release');
  expect(sampleFirstLadleLf(state).handoff).toBe('PENDING');
  expect(confirmFirstLadleLf(state, { bindingKey: 'foreign', epoch: 3, docked: true })).toBe(state);
  expect(confirmFirstLadleLf(state, { bindingKey: state.bindingKey, epoch: 2, docked: true })).toBe(state);
  expect(confirmFirstLadleLf(state, { bindingKey: state.bindingKey, epoch: 3, docked: false })).toBe(state);
  const received = confirmFirstLadleLf(state, { bindingKey: state.bindingKey, epoch: 3, docked: true });
  expect(received.stage).toBe('received');
  expect(sampleFirstLadleLf(received).quantities).toEqual({ bof: 0, transit: 0, ladle: 0, lf: 1 });
  expect(startFirstLadleLf(received, true)).toBe(received);
});

it('freezes all motion on pause and rejects old frames and invalid elapsed times', () => {
  const moving = advanceFirstLadleLf(startFirstLadleLf(initialFirstLadleLfState('same', 1), true), 12);
  const paused = pauseFirstLadleLf(moving);
  expect(advanceFirstLadleLf(paused, 100)).toBe(paused);
  expect(sampleFirstLadleLf(paused)).toEqual(sampleFirstLadleLf(moving));
  const resumed = startFirstLadleLf(paused, true);
  expect(sampleFirstLadleLf(resumed)).toEqual(sampleFirstLadleLf(paused));
  for (const dt of [0, -1, NaN, Infinity]) expect(advanceFirstLadleLf(resumed, dt)).toBe(resumed);
  expect(advanceFirstLadleLf(resumed, 1, { bindingKey: 'old', epoch: 1 })).toBe(resumed);
  expect(advanceFirstLadleLf(resumed, 1, { bindingKey: 'same', epoch: 0 })).toBe(resumed);
  expect(sampleFirstLadleLf(advanceFirstLadleLf(resumed, 1)).bowl_position_m[0]).toBeGreaterThan(sampleFirstLadleLf(resumed).bowl_position_m[0]);
});

it('gives the same continuous supported pose for split and large steps, with a deliberate phase stop', () => {
  const start = startFirstLadleLf(initialFirstLadleLfState('same'), true);
  let split = start;
  for (let i = 0; i < 120; i++) split = advanceFirstLadleLf(split, .1);
  const large = advanceFirstLadleLf(start, 12);
  expect(split.elapsed_s).toBeCloseTo(large.elapsed_s, 10);
  expect(sampleFirstLadleLf(split).bowl_position_m[0]).toBeCloseTo(sampleFirstLadleLf(large).bowl_position_m[0], 10);
  const step = advanceFirstLadleLf(startFirstLadleLf(initialFirstLadleLfState('same'), true, true), 100);
  expect(step.status).toBe('paused');
  expect(sampleFirstLadleLf(step).bowl_position_m).toEqual([178.3, .48, 9.6]);
  expect(sampleFirstLadleLf(step).fork_top_m).toBe(.48);
  const before = sampleFirstLadleLf(advanceFirstLadleLf(start, 3.499999));
  const after = sampleFirstLadleLf(advanceFirstLadleLf(start, 3.500001));
  expect(Math.abs(before.bowl_position_m[0] - after.bowl_position_m[0])).toBeLessThan(1e-5);
  expect(Math.abs(before.bowl_position_m[1] - after.bowl_position_m[1])).toBeLessThan(1e-5);
});

it('finishes the exact same total time when split into many floating point intervals', () => {
  const start = startFirstLadleLf(initialFirstLadleLfState('same'), true); let state = start, seed = 4, remaining = 39.5;
  while (remaining > 0) {
    seed = (1664525 * seed + 1013904223) >>> 0;
    const dt = Math.min(remaining, .001 + seed / 2 ** 32 * .19); remaining -= dt; state = advanceFirstLadleLf(state, dt);
  }
  expect(state.elapsed_s).toBe(39.5); expect(state.status).toBe('verifying');
  expect(state).toEqual(advanceFirstLadleLf(start, 39.5));
});
