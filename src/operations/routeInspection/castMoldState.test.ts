import { expect, it } from 'vitest';
import { advanceCastMold, confirmCastMold, initialCastMoldState, pauseCastMold, sampleCastMold, startCastMold, CAST_MOLD_DURATION_S } from './castMoldState';

it('keeps the same 8mL through finite floor feed, nozzle and delayed mold arrival', () => {
  const ready = initialCastMoldState('same-receipt', 4), running = startCastMold(ready, true);
  expect(sampleCastMold(ready).owned).toBe(false);
  for (let time = 0; time <= CAST_MOLD_DURATION_S; time += .025) {
    const frame = sampleCastMold(advanceCastMold(running, time));
    expect(Object.values(frame.volumes).reduce((sum, value) => sum + value, 0)).toBeCloseTo(8e-6, 14);
    expect(Object.values(frame.volumes).every(value => value >= 0)).toBe(true);
  }
  const partial = sampleCastMold(advanceCastMold(running, 11));
  expect(partial.volumes.tundish).toBeCloseTo(4e-6, 14);
  expect(partial.volumes.nozzle).toBeGreaterThan(0); expect(partial.volumes.air).toBeGreaterThan(0); expect(partial.volumes.mold).toBeGreaterThan(0);
  const lastDeparture = sampleCastMold(advanceCastMold(running, 15));
  expect(lastDeparture.volumes.tundish).toBe(0); expect(lastDeparture.volumes.mold).toBeLessThan(8e-6);
  const pending = advanceCastMold(running, 1000); expect(pending.status).toBe('verifying');
  expect(confirmCastMold(pending, { bindingKey: ready.bindingKey, epoch: 3, received: true })).toBe(pending);
  expect(confirmCastMold(pending, { bindingKey: ready.bindingKey, epoch: 4, received: false })).toBe(pending);
  const done = confirmCastMold(pending, { bindingKey: ready.bindingKey, epoch: 4, received: true });
  expect(done.status).toBe('finished'); expect(sampleCastMold(done).volumes).toEqual({ tundish: 0, nozzle: 0, air: 0, mold: 8e-6 });
});

it('freezes on pause, stops at phase boundaries and rejects stale clocks or unbound requests', () => {
  const ready = initialCastMoldState('same', 5), running = startCastMold(ready, true), paused = pauseCastMold(advanceCastMold(running, 10));
  expect(advanceCastMold(paused, 1)).toBe(paused);
  expect(advanceCastMold(running, 1, { bindingKey: 'old', epoch: 5 })).toBe(running);
  expect(advanceCastMold(running, 1, { bindingKey: 'same', epoch: 4 })).toBe(running);
  expect(advanceCastMold(startCastMold(ready, true, true), 100).status).toBe('paused');
  expect(startCastMold(ready, false)).toBe(ready);
  const empty = initialCastMoldState(); expect(startCastMold(empty, true)).toBe(empty);
});
