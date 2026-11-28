import { describe, expect, it } from 'vitest';
import { advanceLfTundish, confirmLfTundish, initialLfTundishState, LF_TUNDISH_DURATION_S, pauseLfTundish, sampleLfTundish, startLfTundish } from './lfTundishState';

describe('same refined sample to original tundish', () => {
  it('never emits through the closed bowl before the liquid reaches its open lip', () => {
    const state = startLfTundish(initialLfTundishState('current', 3), true);
    for (let t = 0; t <= LF_TUNDISH_DURATION_S; t += .05) {
      const frame = sampleLfTundish({ ...state, elapsed_s: t });
      expect(frame.volumes.lf + frame.volumes.ladle + frame.volumes.air + frame.volumes.tundish).toBeCloseTo(8e-6, 13);
      if (frame.angle_rad < Math.atan(32) - 1e-9 && frame.volumes.ladle > 0) {
        expect(frame.departed_m3).toBe(0);
        expect(frame.volumes.air).toBe(0);
        expect(frame.volumes.tundish).toBe(0);
      }
    }
  });
  it('retains airborne tail after emptying then accepts only current verified full receipt', () => {
    const state = startLfTundish(initialLfTundishState('current', 3), true);
    const samples = Array.from({ length: Math.ceil(LF_TUNDISH_DURATION_S * 20) + 1 }, (_, i) => sampleLfTundish({ ...state, elapsed_s: i / 20 }));
    expect(samples.some(frame => frame.volumes.ladle === 0 && frame.volumes.air > 0 && frame.volumes.tundish < 8e-6)).toBe(true);
    let final = advanceLfTundish(state, 1000);
    expect(final.status).toBe('verifying');
    expect(sampleLfTundish(final).volumes).toEqual({ lf: 0, ladle: 0, air: 0, tundish: 8e-6 });
    expect(confirmLfTundish(final, { bindingKey: 'old', epoch: 3, received: true })).toBe(final);
    expect(confirmLfTundish(final, { bindingKey: 'current', epoch: 3, received: false })).toBe(final);
    final = confirmLfTundish(final, { bindingKey: 'current', epoch: 3, received: true });
    expect(final).toMatchObject({ stage: 'received', status: 'finished' });
    expect(startLfTundish(final, true)).toBe(final);
  });
  it('pauses without losing material and rejects stale ticks and missing admission', () => {
    const initial = initialLfTundishState('current', 3);
    expect(startLfTundish(initial, false)).toBe(initial);
    const state = startLfTundish(initial, true, true), stopped = advanceLfTundish(state, 1000);
    expect(stopped.status).toBe('paused');
    expect(stopped.elapsed_s).toBeLessThan(LF_TUNDISH_DURATION_S);
    expect(advanceLfTundish(state, 1, { bindingKey: 'old', epoch: 3 })).toBe(state);
    const paused = pauseLfTundish(advanceLfTundish(startLfTundish(stopped, true), 4));
    expect(advanceLfTundish(paused, 1000)).toBe(paused);
    expect(sampleLfTundish(paused)).toEqual(sampleLfTundish({ ...paused }));
  });
});
