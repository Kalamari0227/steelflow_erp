// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readOreLoaderArtifact } from './oreLoaderSource';
import { compileFullOreMotion, sampleFullOreMotion } from './fullOreMotion';
import { advanceFullOreJourney, cancelFullOreJourney, fullOreSourceTime, initialFullOreState, pauseFullOreJourney, setFullOreGate, startFullOreJourney } from './fullOreJourney';
import { transferDuration } from './chargeTransferMotion';

const artifact = await readOreLoaderArtifact(
  async () => readFileSync('shared/miniature-ore-loader.json', 'utf8'),
  async () => readFileSync('shared/miniature-route-topology.json', 'utf8'),
  async () => readFileSync('shared/miniature-charge-bypass.json', 'utf8'),
);
const plan = await compileFullOreMotion(artifact);

describe('full ORE closed hold and explicit OPEN journey', () => {
  it.each([[1e12, 1], [60, 1e12], [Number.MAX_VALUE, Number.MAX_VALUE]])('cannot bypass closed wait with delta%s speed%s', (delta, speed) => {
    const initial = initialFullOreState();
    expect(setFullOreGate(plan, initial, 'open')).toBe(initial);
    const held = advanceFullOreJourney(plan, startFullOreJourney(plan, initial), delta, speed);
    expect(held).toMatchObject({ time_s: plan.motion.closed_stop_s, gate: 'closed', status: 'gate_wait', wait_observed: true });
    expect(fullOreSourceTime(held)).toBe(0);
    expect(sampleFullOreMotion(plan, held.time_s).position_m).toEqual([53.95, 16.01, 10.11]);
    expect(advanceFullOreJourney(plan, held, delta, speed)).toBe(held);
  });

  it('resumes the same clock/sample, keeps source open during split and fall, finishes on actual chute', () => {
    let state = startFullOreJourney(plan, initialFullOreState());
    const times = [state.time_s];
    for (let frame = 0; frame < 1000 && state.status === 'running'; frame++) {
      state = advanceFullOreJourney(plan, state, .1, 60);
      times.push(state.time_s);
    }
    expect(state.status).toBe('gate_wait');
    const held = sampleFullOreMotion(plan, state.time_s);
    state = setFullOreGate(plan, state, 'open');
    expect(state.status).toBe('running');
    expect(sampleFullOreMotion(plan, state.time_s)).toEqual(held);
    expect(fullOreSourceTime(state)).toBe(1.5);
    state = advanceFullOreJourney(plan, state, .1);
    expect(setFullOreGate(plan, state, 'closed')).toBe(state);
    state = advanceFullOreJourney(plan, state, .3);
    expect(fullOreSourceTime(state)).toBe(1.5);
    expect(state.time_s).toBeGreaterThan(times.at(-1) ?? Infinity);
    state = advanceFullOreJourney(plan, state, 1e6);
    expect(state).toMatchObject({ time_s: transferDuration(plan.motion), status: 'finished', gate: 'open' });
    expect(sampleFullOreMotion(plan, state.time_s)).toMatchObject({ sample_id: held.sample_id, position_m: [53.95, 1.5099999509563722, 10.11] });
    expect(times.every((time, index) => index === 0 || time >= (times[index - 1] ?? Infinity))).toBe(true);
    expect(startFullOreJourney(plan, state)).toBe(state);
  });

  it('permits explicit CLOSE cancelling OPEN only before release and pauses without losing wait', () => {
    const held = advanceFullOreJourney(plan, startFullOreJourney(plan, initialFullOreState()), 1e6);
    const opened = setFullOreGate(plan, held, 'open');
    const closed = setFullOreGate(plan, opened, 'closed');
    expect(closed).toMatchObject({ time_s: held.time_s, status: 'gate_wait', gate: 'closed' });
    const paused = pauseFullOreJourney(closed);
    expect(setFullOreGate(plan, paused, 'open')).toBe(paused);
    expect(advanceFullOreJourney(plan, paused, 100)).toBe(paused);
    expect(startFullOreJourney(plan, paused).status).toBe('gate_wait');
    const resumed = setFullOreGate(plan, startFullOreJourney(plan, paused), 'open');
    expect(resumed.time_s).toBe(held.time_s);
  });

  it('cancels without rewind, source switch or implicit restart', () => {
    let state = advanceFullOreJourney(plan, startFullOreJourney(plan, initialFullOreState()), 1e6);
    state = advanceFullOreJourney(plan, setFullOreGate(plan, state, 'open'), .4);
    const pose = sampleFullOreMotion(plan, state.time_s);
    const cancelled = cancelFullOreJourney(state);
    expect(cancelled.status).toBe('cancelled');
    expect(sampleFullOreMotion(plan, cancelled.time_s)).toEqual(pose);
    expect(fullOreSourceTime(cancelled)).toBe(1.5);
    expect(startFullOreJourney(plan, cancelled)).toBe(cancelled);
    expect(setFullOreGate(plan, cancelled, 'closed')).toBe(cancelled);
    expect(advanceFullOreJourney(plan, cancelled, 1e6)).toBe(cancelled);
    expect(initialFullOreState()).toMatchObject({ time_s: 0, status: 'ready', gate: 'closed', wait_observed: false });
  });

  it.each([NaN, Infinity, -1])('rejects invalid delta/speed%s and sample clock', bad => {
    const state = startFullOreJourney(plan, initialFullOreState());
    expect(() => advanceFullOreJourney(plan, state, bad)).toThrow(RangeError);
    expect(() => advanceFullOreJourney(plan, state, 1, bad)).toThrow(RangeError);
    expect(() => sampleFullOreMotion(plan, bad)).toThrow(RangeError);
  });
});
