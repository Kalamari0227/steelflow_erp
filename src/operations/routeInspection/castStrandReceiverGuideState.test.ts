import { expect, it } from 'vitest';
import { advanceCastStrand, confirmCastStrand, initialCastStrandState, pauseCastStrand, startCastStrand, startCastStrandPostFinish, startCastStrandReceiverGuide } from './castStrandState';
import type { CastStrandFirstReceipt } from './castStrandState';

const first: CastStrandFirstReceipt = { binding_key: 'actual', epoch: 7, elapsed_s: 31, roll_angle_rad: -.04,
  source_sample_uuid: 'same-sample', source_receiver_uuid: 'same-receiver', source_geometry_uuid: 'same-geometry', native_roll_uuid: 'actual-first-roll', material_world_matrix: [], native_roll_world_matrix: [] };
function finishedPost() {
  const pending = advanceCastStrand(startCastStrand(initialCastStrandState('actual', 7), true), 31);
  const finished = confirmCastStrand(pending, { bindingKey: 'actual', epoch: 7, supported: true, first_withdrawal_receipt: first });
  const extra = advanceCastStrand(startCastStrandPostFinish(finished, true), 3);
  return confirmCastStrand(extra, { bindingKey: 'actual', epoch: 7, supported: false, post_finish_supported: true });
}
it('admits the opt-in receiver guide only after the matching verified34 receipt', () => {
  const finished = finishedPost();
  const invalid = [initialCastStrandState('actual', 7), { ...finished, epoch: 8 }, { ...finished, first_withdrawal_receipt: null },
    { ...finished, post_finish: { ...finished.post_finish, receipt_verified: false } }, { ...finished, post_finish: { ...finished.post_finish, total_elapsed_s: 33.9 } }];
  for (const state of invalid) expect(startCastStrandReceiverGuide(state, true)).toBe(state);
  expect(startCastStrandReceiverGuide(finished, false)).toBe(finished);
  const running = startCastStrandReceiverGuide(finished, true);
  expect(running.receiver_guide.status).toBe('running'); expect(running.receiver_guide.phase).toBe('deploy');
  expect(startCastStrandReceiverGuide(running, true)).toBe(running);
});
it('freezes the31 and34 clocks and receipts through guide pause resume and stale tokens', () => {
  const finished = finishedPost(), running = startCastStrandReceiverGuide(finished, true);
  const paused = pauseCastStrand(advanceCastStrand(advanceCastStrand(running, 4), .5));
  expect(paused.receiver_guide).toMatchObject({ status: 'paused', elapsed_s: 4.5, total_elapsed_s: 38.5, phase: 'load-hold' });
  expect(paused.elapsed_s).toBe(31); expect(paused.post_finish).toBe(finished.post_finish); expect(paused.first_withdrawal_receipt).toBe(first);
  expect(advanceCastStrand(paused, 10)).toBe(paused);
  const resumed = startCastStrandReceiverGuide(paused, true);
  expect(advanceCastStrand(resumed, 1, { bindingKey: 'actual', epoch: 6 })).toBe(resumed);
  expect(advanceCastStrand(resumed, 1, { bindingKey: 'stale', epoch: 7 })).toBe(resumed);
  expect(advanceCastStrand(resumed, .5).receiver_guide.phase).toBe('release');
  expect(initialCastStrandState('new-binding', 8).receiver_guide).toMatchObject({ status: 'idle', elapsed_s: 0, receipt_verified: false });
});
it('requires current receiver support proof before final guide confirmation and never reruns it', () => {
  const end = advanceCastStrand(advanceCastStrand(startCastStrandReceiverGuide(finishedPost(), true), 4), 100);
  expect(end.receiver_guide).toMatchObject({ status: 'verifying', elapsed_s: 25, total_elapsed_s: 59, phase: 'terminal', receipt_verified: false });
  const proof = { bindingKey: 'actual', epoch: 7, supported: false, receiver_guide_supported: false };
  expect(confirmCastStrand(end, proof)).toBe(end);
  expect(confirmCastStrand(end, { ...proof, epoch: 8, receiver_guide_supported: true })).toBe(end);
  const finished = confirmCastStrand(end, { ...proof, receiver_guide_supported: true });
  expect(finished.receiver_guide.status).toBe('finished'); expect(finished.receiver_guide.receipt_verified).toBe(true);
  expect(startCastStrandReceiverGuide(finished, true)).toBe(finished); expect(advanceCastStrand(finished, 10)).toBe(finished);
});

it('visits full-load acceptance exactly under irregular frame times before release can occur', () => {
  let state = startCastStrandReceiverGuide(finishedPost(), true);
  for (let frame = 0; frame < 52; frame++) state = advanceCastStrand(state, .077);
  expect(state.receiver_guide.elapsed_s).toBe(4); expect(state.receiver_guide.phase).toBe('load-hold');
  for (let frame = 0; frame < 12; frame++) state = advanceCastStrand(state, .077);
  expect(state.receiver_guide.phase).toBe('load-hold');
  state = advanceCastStrand(state, .077); expect(state.receiver_guide.phase).toBe('release');
});
