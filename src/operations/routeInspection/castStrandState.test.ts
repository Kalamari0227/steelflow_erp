import { expect, it } from 'vitest';
import { advanceCastStrand, confirmCastStrand, initialCastStrandState, pauseCastStrand, sampleCastStrand, startCastStrand, startCastStrandPostFinish } from './castStrandState';
import type { CastStrandFirstReceipt } from './castStrandState';

it('retains the received rigid 8mL sheet and transfers its single volume through solidification and supported withdrawal', () => {
  const running = startCastStrand(initialCastStrandState('actual-mold', 10), true);
  expect(sampleCastStrand(running).position_m).toEqual([538.4500000476837, 4.820400017285347, 10]);
  for (let time = 0; time <= 31; time += .025) {
    const frame = sampleCastStrand(advanceCastStrand(running, time));
    expect(Object.values(frame.volumes).reduce((sum, volume) => sum + volume, 0)).toBeCloseTo(8e-6, 14);
    expect(frame.size_m).toEqual([.1, .0008, .1]);
    if (frame.angle_rad !== 0) expect(frame.solid_fraction).toBe(1);
    if (frame.position_m[1] < 4.8204) expect(frame.carrier_engaged).toBe(true);
  }
  const contact = sampleCastStrand(advanceCastStrand(running, 25)), final = sampleCastStrand(advanceCastStrand(running, 31));
  expect(contact.position_m[0]).toBeCloseTo(538.450388995641, 10);
  expect(contact.position_m[1]).toBeCloseTo(4.217212480378, 10);
  expect(final.position_m[1]).toBeLessThan(contact.position_m[1] - .007);
  expect(final.roll_angle_rad).toBe(-.04);
  expect(final.volumes).toEqual({ mold_liquid: 0, solidifying: 0, carried_solid: 0, supported_strand: 8e-6 });
});

it('admits one bounded post-finish action only with the same first receipt and preserves the base clock through pause, resume and final verification', () => {
  const ready = initialCastStrandState('current', 4), running = startCastStrand(ready, true), pending = advanceCastStrand(running, 31);
  const first: CastStrandFirstReceipt = { binding_key: 'current', epoch: 4, elapsed_s: 31, roll_angle_rad: -.04, source_sample_uuid: 'sample', source_receiver_uuid: 'receiver', source_geometry_uuid: 'geometry', native_roll_uuid: 'roll', material_world_matrix: [], native_roll_world_matrix: [] };
  const proof = { bindingKey: 'current', epoch: 4, supported: true, first_withdrawal_receipt: first };
  for (const early of [ready, running, pending, confirmCastStrand(pending, { ...proof, first_withdrawal_receipt: null })]) expect(startCastStrandPostFinish(early, true)).toBe(early);
  const finished = confirmCastStrand(pending, proof);
  expect(startCastStrandPostFinish(finished, false)).toBe(finished);
  expect(startCastStrandPostFinish({ ...finished, epoch: 5 }, true).post_finish.status).toBe('idle');
  const extra = startCastStrandPostFinish(finished, true);
  expect(startCastStrandPostFinish(extra, true)).toBe(extra);
  for (const dt of [NaN, Infinity, -Infinity, 0, -1]) expect(advanceCastStrand(extra, dt)).toBe(extra);
  for (const token of [{ bindingKey: 'stale', epoch: 4 }, { bindingKey: 'current', epoch: 3 }]) expect(advanceCastStrand(extra, 1, token)).toBe(extra);
  const paused = pauseCastStrand(advanceCastStrand(extra, 1));
  expect(paused.post_finish.elapsed_s).toBe(1); expect(paused.status).toBe('finished'); expect(paused.stage).toBe('supported'); expect(paused.elapsed_s).toBe(31);
  expect(advanceCastStrand(paused, 100)).toBe(paused);
  const end = advanceCastStrand(startCastStrandPostFinish(paused, true), Number.MAX_VALUE);
  expect(end.post_finish).toEqual({ status: 'verifying', elapsed_s: 3, duration_s: 3, additional_angle_rad: -.03, total_elapsed_s: 34, receipt_verified: false });
  expect(sampleCastStrand(end).roll_angle_rad).toBe(-.07);
  expect(confirmCastStrand(end, { ...proof, post_finish_supported: false })).toBe(end);
  expect(confirmCastStrand(end, { ...proof, epoch: 3, post_finish_supported: true })).toBe(end);
  const verified = confirmCastStrand(end, { ...proof, post_finish_supported: true });
  expect(verified.post_finish.receipt_verified).toBe(true); expect(verified.first_withdrawal_receipt).toBe(first);
  expect(startCastStrandPostFinish(verified, true)).toBe(verified); expect(advanceCastStrand(verified, 1000)).toBe(verified);
  const reset = initialCastStrandState('current', 5);
  expect(reset.post_finish.status).toBe('idle'); expect(reset.first_withdrawal_receipt).toBeNull(); expect(startCastStrandPostFinish(reset, true)).toBe(reset);
});

it('requires current physical proof and normal controller start, pause, step and epoch boundaries', () => {
  const ready = initialCastStrandState('current', 4), running = startCastStrand(ready, true);
  expect(startCastStrand(ready, false)).toBe(ready);
  expect(startCastStrand(initialCastStrandState(), true).stage).toBe('waiting-receipt');
  const paused = pauseCastStrand(advanceCastStrand(running, 13));
  expect(advanceCastStrand(paused, 1)).toBe(paused);
  expect(advanceCastStrand(running, 1, { bindingKey: 'current', epoch: 3 })).toBe(running);
  expect(advanceCastStrand(startCastStrand(ready, true, true), 100).elapsed_s).toBe(4);
  const pending = advanceCastStrand(running, 1000);
  expect(pending.status).toBe('verifying');
  expect(confirmCastStrand(pending, { bindingKey: 'current', epoch: 4, supported: false })).toBe(pending);
  expect(confirmCastStrand(pending, { bindingKey: 'current', epoch: 3, supported: true })).toBe(pending);
  expect(confirmCastStrand(pending, { bindingKey: 'current', epoch: 4, supported: true }).stage).toBe('supported');
});
