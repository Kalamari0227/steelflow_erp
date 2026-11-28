import { expect, it } from 'vitest';
import { Vector3 } from 'three';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandScene } from './castStrandScene';
import { castStrandBindingKey } from './castStrandBinding';
import { advanceCastStrand, confirmCastStrand, initialCastStrandState, pauseCastStrand, startCastStrand, startCastStrandPostFinish, startCastStrandReceiverGuide } from './castStrandState';

it('seats a real connected receiver, proves full load before release, separates pads and carries the same specimen to original target contact', async () => {
  const f = await castStrandFixture(), layer = createCastStrandScene(f.mold, f.receivedMold, f.world); f.world.add(layer.group, layer.comparison);
  try {
    const key = castStrandBindingKey(layer.receipt), pending = advanceCastStrand(startCastStrand(initialCastStrandState(key, 10), true), 31), base = layer.apply(pending, true, 'guide');
    const first = confirmCastStrand(pending, { bindingKey: key, epoch: 10, supported: base.receipt_verified, first_withdrawal_receipt: base.first_withdrawal_receipt }); layer.apply(first, true, 'guide');
    const extra = startCastStrandPostFinish(first, true); layer.apply(extra, true, 'guide');
    const end = advanceCastStrand(extra, 3), actual34 = layer.apply(end, true, 'guide');
    const finished = confirmCastStrand(end, { bindingKey: key, epoch: 10, supported: false, post_finish_supported: actual34.post_finish.receipt_verified });
    const parked = layer.apply(finished, true, 'guide'), firstHistory = JSON.stringify(parked.first_withdrawal_receipt), postHistory = JSON.stringify(parked.post_finish_receipt);
    expect(parked.receiver_guide.parked).toBe(true); expect(parked.receiver_guide.guide_meshes.every(mesh => mesh.visible)).toBe(true); expect(parked.receiver_guide.collision_proof?.valid).toBe(true);
    const rods = layer.hardware.rods.map(mesh => mesh.matrixWorld.toArray()), padStart = layer.hardware.pads.map(mesh => mesh.getWorldPosition(new Vector3()));
    const start = startCastStrandReceiverGuide(finished, true), admitted = layer.apply(start, true, 'guide');
    expect(admitted.receiver_guide.preflight.valid).toBe(true); expect(admitted.receiver_guide.load_transfer.accepted_receipt).toBeNull();
    expect(() => layer.apply({ ...start, receiver_guide: { ...start.receiver_guide, elapsed_s: 5, total_elapsed_s: 39, phase: 'release' } }, true, 'guide')).toThrow(/순차/);
    expect(layer.observe().receiver_guide.elapsed_s).toBe(0);
    const trace: unknown[] = [parked, admitted];
    let state = start;
    for (let step = 1; step <= 250; step++) {
      state = advanceCastStrand(state, step / 10 - state.receiver_guide.elapsed_s); const actual = layer.apply(state, true, 'guide');
      expect(actual.material.mesh_uuid).toBe(f.mold.receiver.uuid); expect(actual.same_geometry).toBe(true); expect(actual.total_mesh_volume_m3).toBeCloseTo(8e-6, 12); expect(actual.support.valid).toBe(true);
      expect(actual.originals_preserved).toBe(true); expect(actual.elapsed_s).toBe(31); expect(actual.post_finish.total_elapsed_s).toBe(34);
      if (step === 30) {
        expect(actual.receiver_guide.load_transfer.guide_load_fraction).toBe(.5); expect(actual.receiver_guide.load_transfer.prior_support_residual).toBe(.5);
        const allocatedY = actual.receiver_guide.load_transfer.current_allocated_reactions.reduce((sum, row) => sum + (row.force_per_unit_weight[1] ?? 0), 0);
        expect(allocatedY).toBeCloseTo(.5, 12); expect(actual.receiver_guide.load_transfer.verified).toBe(false); expect(actual.receiver_guide.gripReleased).toBe(false);
      }
      if (step === 40) { expect(actual.receiver_guide.load_transfer.verified).toBe(true); expect(actual.receiver_guide.load_transfer.accepted_receipt?.accepted_at_s).toBe(4); expect(actual.receiver_guide.gripReleased).toBe(false); }
      if (step === 45) {
        const paused = pauseCastStrand(state), before = layer.apply(paused, true, 'source');
        expect(layer.apply(paused, true, 'guide').material.world_matrix).toEqual(before.material.world_matrix);
        layer.apply(startCastStrandReceiverGuide(paused, true), true, 'guide');
      }
      if (step === 50) { expect(actual.receiver_guide.load_transfer.held_s).toBe(1); expect(actual.receiver_guide.gripReleased).toBe(true); expect(actual.receiver_guide.pad_retraction_m).toBe(0); }
      if (step === 80) {
        expect(actual.receiver_guide.actual_pad_separation.every(row => Math.abs(row.distance_m - .0003) < 1e-7)).toBe(true);
        layer.hardware.pads.forEach((mesh, index) => expect(mesh.getWorldPosition(new Vector3()).distanceTo(padStart[index] ?? new Vector3())).toBeCloseTo(.0003, 10));
        const front = layer.receiverGuide.hardware.pockets[0]?.front;
        if (!front) throw new Error('Actual guide front brace required');
        const position = front.position.clone(); front.position.x += .001;
        expect(layer.observe().receiver_guide.load_transfer.gravity_support_proof.valid).toBe(false);
        expect(layer.observe().support.valid).toBe(false);
        expect(() => layer.apply(state, true, 'guide')).toThrow(/자세 변경/); front.position.copy(position); front.updateMatrixWorld(true);
      }
      if ([20, 40, 45, 50, 60, 80, 120, 150, 210, 240, 250].includes(step)) trace.push(actual);
    }
    const actual = layer.observe();
    const debugOutput = process.env.ASSET_LOADER_EVIDENCE_ROOT; if (debugOutput) writeFileSync(join(dirname(debugOutput), 'guide-terminal-debug.json'), JSON.stringify(actual, null, 2));
    expect(actual.receiver_guide.receipt_verified, JSON.stringify(actual.receiver_guide.target_contact)).toBe(true); expect(actual.receiver_guide.target_contact?.valid).toBe(true); expect(actual.current_owner).toBe('local_receiver_guide');
    expect(actual.receiver_guide.target_load_transfer_claimed).toBe(false); expect(actual.material.position_m).toEqual([expect.closeTo(538.71300099013, 10), expect.closeTo(3.442143249358071, 10), 10]);
    expect(layer.hardware.rods.map(mesh => mesh.matrixWorld.toArray())).toEqual(rods);
    expect(JSON.stringify(actual.first_withdrawal_receipt)).toBe(firstHistory); expect(JSON.stringify(actual.post_finish_receipt)).toBe(postHistory); expect(actual.post_finish.receipt_is_history).toBe(true);
    const rail = layer.receiverGuide.hardware.actuators[0]?.rail;
    if (!rail) throw new Error('Actual guide rail required');
    const index = rail.geometry.index; if (!index) throw new Error('Actual guide indexed triangles required');
    const values = Array.from(index.array), a = index.array[0], b = index.array[1], c = index.array[2];
    if (a === undefined || b === undefined || c === undefined) throw new Error('Actual rail triangle required');
    try {
      index.array[0] = b; index.array[1] = c; index.array[2] = a;
      expect(layer.observe().receiver_guide.receipt_verified).toBe(false); expect(layer.observe().support.valid).toBe(false);
      expect(layer.observe().post_finish.receipt_is_history).toBe(true); expect(JSON.stringify(layer.observe().post_finish_receipt)).toBe(postHistory);
      expect(() => layer.apply(state, true, 'guide')).toThrow(/국소.*기하 변경/);
    } finally { index.array.set(values); }
    const confirmed = confirmCastStrand(state, { bindingKey: key, epoch: 10, supported: false, receiver_guide_supported: actual.receiver_guide.receipt_verified });
    expect(layer.apply(confirmed, true, 'guide').physical_handoff).toBe('LOCAL_RECEIVER_GUIDE_RETAINED_TARGET_CONTACT');
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT; if (output) writeFileSync(join(dirname(output), 'cast-strand-receiver-guide-scene.json'), JSON.stringify({ trace, final: layer.observe(), independent_browser_qa: false }, null, 2));
    layer.reset(); expect(layer.observe().receiver_guide.load_transfer.accepted_receipt).toBeNull(); expect(layer.observe().post_finish_receipt).toBeNull(); expect(layer.observe().receiver_guide.status).toBe('idle');
    expect(() => layer.apply(start, true, 'guide')).toThrow(/epoch/);
  } finally { layer.dispose(); f.cleanup(); }
}, 120000);
