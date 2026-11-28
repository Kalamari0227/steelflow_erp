import { expect, it } from 'vitest';
import { advanceLfRefining, confirmLfRefining, initialLfRefiningState, pauseLfRefining, sampleLfRefining, startLfRefining } from './lfRefiningState';

it('keeps the same liquid at LF and requires a current physical proof before exposing the next route', () => {
  const ready = initialLfRefiningState('current', 4), running = startLfRefining(ready, true);
  expect(startLfRefining(ready, false)).toBe(ready);
  expect(sampleLfRefining(ready).next_equipment_id).toBeNull();
  const final = advanceLfRefining(running, 100);
  expect(final.status).toBe('verifying');
  expect(sampleLfRefining(final).quantities).toEqual({ lf: 1, transit: 0, cast: 0 });
  expect(sampleLfRefining(final).next_equipment_id).toBeNull();
  for (const proof of [
    { bindingKey: 'current', epoch: 3, preserved: true },
    { bindingKey: 'stale', epoch: 4, preserved: true },
    { bindingKey: 'current', epoch: 4, preserved: false },
  ]) expect(confirmLfRefining(final, proof)).toBe(final);
  const done = confirmLfRefining(final, { bindingKey: 'current', epoch: 4, preserved: true });
  expect(done.stage).toBe('refined');
  expect(sampleLfRefining(done)).toMatchObject({ volume_m3: 8e-6, form: 'LIQUID_STEEL', next_equipment_id: 'CAST-SLAB', physical_handoff: 'PENDING', quantities: { lf: 1, transit: 0, cast: 0 } });
});

it('samples the real source clip schedule, is partition independent, and rejects stale or invalid clock steps', () => {
  const running = startLfRefining(initialLfRefiningState('current', 2), true);
  for (const dt of [-1, NaN, Infinity, -Infinity]) expect(advanceLfRefining(running, dt)).toBe(running);
  expect(advanceLfRefining(running, 1, { bindingKey: 'current', epoch: 1 })).toBe(running);
  const whole = advanceLfRefining(running, 8.25);
  const parts = [0.125, 1.375, 2, 3, 1.75].reduce((s, dt) => advanceLfRefining(s, dt), running);
  expect(parts).toEqual(whole);
  expect(sampleLfRefining(advanceLfRefining(running, .75)).native_clip_time_s).toBe(.75);
  expect(sampleLfRefining(advanceLfRefining(running, 4)).native_clip_time_s).toBe(1.5);
  expect(sampleLfRefining(whole).native_clip_time_s).toBe(2.25);
  expect(sampleLfRefining(advanceLfRefining(running, 11)).native_clip_time_s).toBe(3);
  const paused = pauseLfRefining(whole);
  expect(advanceLfRefining(paused, 10)).toBe(paused);
  const step = advanceLfRefining(startLfRefining(initialLfRefiningState('current'), true, true), 10);
  expect(step).toMatchObject({ status: 'paused', elapsed_s: 1.5, stage: 'local-refine' });
});
