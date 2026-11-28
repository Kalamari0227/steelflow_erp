import { expect, it } from 'vitest';
import { Box3 } from 'three';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandScene } from './castStrandScene';
import { lfTundishMeshVolume } from './lfTundishGeometry';
import { castStrandBindingKey } from './castStrandBinding';
import { advanceCastStrand, confirmCastStrand, initialCastStrandState, pauseCastStrand, startCastStrand, startCastStrandPostFinish } from './castStrandState';

it('moves the actual received mesh through connected support onto the actual original roll face and keeps single custody', async () => {
  const f = await castStrandFixture();
  try {
    const layer = createCastStrandScene(f.mold, f.receivedMold, f.world); f.world.add(layer.group, layer.comparison);
    try {
      const running = startCastStrand(initialCastStrandState(castStrandBindingKey(layer.receipt), 10), true), observations: unknown[] = [];
      for (const time of [0, 2, 4, 5, 6, 8, 10, 12, 14, 15, 16, 20, 24, 25, 27, 29, 31]) {
        const actual = layer.apply(advanceCastStrand(running, time), true, 'section');
        expect(actual.material.mesh_uuid).toBe(f.mold.receiver.uuid);
        expect(actual.same_geometry).toBe(true);
        expect(actual.total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
        expect(actual.support.valid).toBe(true);
        expect(actual.originals_preserved).toBe(true);
        if (time >= 24) expect(actual.support.native_contact.valid).toBe(true);
        expect(actual.hardware_proof.attachment_contacts.every(row => row.valid)).toBe(true);
        expect(actual.preflight.continuous_sweep?.valid).toBe(true);
        observations.push({ time_s: time, stage: actual.stage, material: actual.material, form: actual.form, owner: actual.current_owner, volume_m3: actual.total_mesh_volume_m3, phase_allocation_m3: actual.phase_allocation_m3, support: actual.support, native_roll: actual.native_roll, originals_preserved: actual.originals_preserved, hardware_proof: actual.hardware_proof, collision_proof: actual.collision_proof });
        expect(f.mold.apply(f.receivedMold, true, 'section').total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
        expect(f.transfer.apply(f.receivedTundish, true).total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
        expect(f.mold.observe().volumes.mold).toBe(0);
        expect(f.mold.observe().measured_volumes_m3.mold).toBe(0);
      }
      const pending = advanceCastStrand(running, 1000), actual = layer.apply(pending, true, 'contact');
      expect(actual.receipt_verified).toBe(true);
      expect(layer.apply(confirmCastStrand(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, supported: actual.receipt_verified }), true, 'contact').physical_handoff).toBe('SUPPORTED_WITHDRAWN_LOCAL_DESIGN');
      layer.reset(); expect(f.mold.observe().receipt_verified).toBe(true);
      expect(f.mold.receiver.uuid).toBe(layer.receipt.source_receiver_uuid);
      const output = process.env.ASSET_LOADER_EVIDENCE_ROOT; if (output) writeFileSync(join(dirname(output), 'cast-strand-scene.json'), JSON.stringify({ receipt: layer.receipt, scenarios: observations, preflight: actual.preflight, final_actual_receipt_verified: actual.receipt_verified, independent_browser_qa: false }, null, 2));
    } finally { layer.dispose(); }
  } finally { f.cleanup(); }
}, 120000);

it('extends the same actual native roll and 8mL receiver by exactly .030rad with continuous sweep, physical grip and an immutable first receipt', async () => {
  const f = await castStrandFixture(), layer = createCastStrandScene(f.mold, f.receivedMold, f.world); f.world.add(layer.group, layer.comparison);
  try {
    const run = startCastStrand(initialCastStrandState(castStrandBindingKey(layer.receipt), 10), true), pending = advanceCastStrand(run, 31);
    expect(() => layer.apply({ ...pending, status: 'finished', stage: 'supported', post_finish: { ...pending.post_finish, status: 'running' } }, true, 'contact')).toThrow(/첫 완료/);
    const base = layer.apply(pending, true, 'contact'), finished = confirmCastStrand(pending, { bindingKey: run.bindingKey, epoch: 10, supported: base.receipt_verified, first_withdrawal_receipt: base.first_withdrawal_receipt });
    layer.apply(finished, true, 'contact');
    expect(() => layer.apply({ ...finished, post_finish: { ...finished.post_finish, elapsed_s: 3 } }, true, 'contact')).toThrow(/우회/);
    expect(base.material.position_m).toEqual([538.4525226695408, 4.209907772522506, 10]);
    expect(base.native_roll.nominal_surface_travel_m).toBe(.0076);
    const first = JSON.stringify(base.first_withdrawal_receipt), start = startCastStrandPostFinish(finished, true);
    expect(() => layer.apply(start, true, 'source')).toThrow(/활성/);
    const originalX = layer.material.position.x; layer.material.position.x += .001;
    expect(() => layer.apply(start, true, 'contact')).toThrow(/자세 변경/); layer.material.position.x = originalX; layer.material.updateMatrixWorld(true);
    const admitted = layer.apply(start, true, 'contact');
    expect(admitted.receipt_verified).toBe(true); expect(admitted.receipt_is_history).toBe(true);
    expect(admitted.post_finish.receipt_verified).toBe(false); expect(admitted.post_finish_preflight.valid).toBe(true); expect(admitted.post_finish_preflight.checked_poses).toBe(31);
    expect(admitted.post_finish_preflight.continuous_sweep?.valid).toBe(true);
    const partial = advanceCastStrand(start, 1), paused = pauseCastStrand(partial);
    expect(layer.apply(partial, true, 'contact').post_finish.receipt_verified).toBe(false);
    const held = layer.apply(paused, true, 'source'); expect(layer.apply(paused, true, 'contact').material.world_matrix).toEqual(held.material.world_matrix);
    const resumed = startCastStrandPostFinish(paused, true); layer.apply(resumed, true, 'contact');
    const end = advanceCastStrand(resumed, 1000), actual = layer.apply(end, true, 'contact');
    expect(actual.post_finish).toEqual({ status: 'verifying', elapsed_s: 3, duration_s: 3, additional_angle_rad: -.03, total_elapsed_s: 34, receipt_verified: true });
    expect(actual.elapsed_s).toBe(31); expect(actual.status).toBe('finished'); expect(actual.stage).toBe('supported');
    expect(actual.native_roll.local_angle_rad).toBe(-.07); expect(actual.material.position_m).toEqual([expect.closeTo(538.4539302765301, 12), expect.closeTo(4.204376438051707, 12), 10]);
    expect(actual.total_mesh_volume_m3).toBeCloseTo(8e-6, 12); expect(actual.material.mesh_uuid).toBe(base.material.mesh_uuid); expect(actual.same_geometry).toBe(true);
    expect(actual.support.valid && actual.support.native_contact.valid && actual.support.carrier_valid && actual.hardware_proof.valid && actual.collision_proof.valid).toBe(true);
    expect(actual.hardware_proof.attachment_contacts.every(row => row.valid)).toBe(true);
    expect(actual.receipt_verified).toBe(true); expect(actual.receipt_is_history).toBe(true); expect(JSON.stringify(actual.first_withdrawal_receipt)).toBe(first);
    const right = layer.hardware.plate.find(mesh => mesh.name.endsWith('slottedPlateRight')), rod = layer.hardware.rods[0];
    if (!right || !rod) throw new Error('Actual slot and rod required');
    const clearance = new Box3().setFromObject(right, true).min.x - new Box3().setFromObject(rod, true).max.x;
    expect(clearance).toBeCloseTo(.0001929270279, 11);
    const confirmed = confirmCastStrand(end, { bindingKey: run.bindingKey, epoch: 10, supported: false, post_finish_supported: actual.post_finish.receipt_verified });
    layer.apply(confirmed, true, 'contact'); expect(startCastStrandPostFinish(confirmed, true)).toBe(confirmed);
    const index = layer.material.geometry.index;
    if (!index) throw new Error('Actual indexed sample required');
    const indices = Array.from(index.array), a = index.array[0], b = index.array[1], c = index.array[2];
    if (a === undefined || b === undefined || c === undefined) throw new Error('Actual sample triangle required');
    try {
      index.array[0] = b; index.array[1] = c; index.array[2] = a;
      const changed = layer.observe();
      expect(changed.receipt_verified).toBe(true); expect(changed.receipt_is_history).toBe(true);
      expect(JSON.stringify(changed.first_withdrawal_receipt)).toBe(first); expect(changed.post_finish.receipt_verified).toBe(false);
      expect(() => layer.apply(confirmed, true, 'contact')).toThrow(/국소.*기하 변경/);
      expect(layer.material.matrixWorld.toArray()).toEqual(actual.material.world_matrix);
    } finally { index.array.set(indices); }
    expect(layer.observe().post_finish.receipt_verified).toBe(true);
    expect(() => layer.apply({ ...confirmed, post_finish: { ...confirmed.post_finish, elapsed_s: 3.5, additional_angle_rad: -.035, total_elapsed_s: 34.5 } }, true, 'contact')).toThrow(/0.030rad/);
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT; if (output) writeFileSync(join(dirname(output), 'cast-strand-post-finish-scene.json'), JSON.stringify({ base, admitted, final: layer.observe(), model_clearance_m: clearance, first_receipt_unchanged: JSON.stringify(layer.observe().first_withdrawal_receipt) === first }, null, 2));
    layer.reset(); expect(layer.observe().first_withdrawal_receipt).toBeNull(); expect(layer.observe().native_roll.local_angle_rad).toBe(0); expect(f.mold.observe().receipt_verified).toBe(true);
    expect(() => layer.apply(start, true, 'contact')).toThrow(/epoch/);
  } finally { layer.dispose(); f.cleanup(); }
}, 120000);

it.each([
  ['pool-position', 'admission'], ['pool-index', 'admission'], ['hardware-geometry', 'admission'], ['tray-index', 'admission'],
  ['pool-position', 'continuation'], ['pool-index', 'continuation'], ['hardware-geometry', 'continuation'], ['tray-index', 'continuation'],
] as const)('rejects local %s mutation before extra %s without advancing pose or accepting a current receipt', async (mutation, stage) => {
  const f = await castStrandFixture(), layer = createCastStrandScene(f.mold, f.receivedMold, f.world); f.world.add(layer.group, layer.comparison);
  try {
    const run = startCastStrand(initialCastStrandState(castStrandBindingKey(layer.receipt), 10), true), pending = advanceCastStrand(run, 31), base = layer.apply(pending, true, 'contact');
    const finished = confirmCastStrand(pending, { bindingKey: run.bindingKey, epoch: 10, supported: base.receipt_verified, first_withdrawal_receipt: base.first_withdrawal_receipt });
    layer.apply(finished, true, 'contact');
    const baseIdle = layer.observe();
    expect(baseIdle.post_finish.status).toBe('idle'); expect(baseIdle.receipt_verified).toBe(true); expect(baseIdle.receipt_is_history).toBe(false);
    const start = startCastStrandPostFinish(finished, true);
    if (stage === 'continuation') { layer.apply(start, true, 'contact'); layer.apply(advanceCastStrand(start, 1), true, 'contact'); }
    const before = layer.observe(), next = stage === 'admission' ? start : advanceCastStrand(start, 2);
    const mesh = mutation === 'hardware-geometry' ? layer.hardware.parts[0] : mutation === 'tray-index' ? f.mold.hardware.collectorFloor : layer.material;
    if (!mesh) throw new Error('Actual local mesh required');
    const geometry = mesh.geometry, position = geometry.getAttribute('position'), index = geometry.index;
    if (!index) throw new Error('Actual local indexed geometry required');
    const positions = Array.from(position.array), indices = Array.from(index.array), indexVersion = index.version;
    const volume = lfTundishMeshVolume(mesh), replacement = mutation === 'hardware-geometry' ? geometry.clone() : null;
    try {
      switch (mutation) {
        case 'pool-position': for (let i = 2; i < position.array.length; i += 3) position.array[i] = (position.array[i] ?? 0) + .001; break;
        case 'pool-index':
        case 'tray-index': {
          const a = index.array[0], b = index.array[1], c = index.array[2];
          if (a === undefined || b === undefined || c === undefined) throw new Error('Actual triangle required');
          index.array[0] = b; index.array[1] = c; index.array[2] = a; break;
        }
        case 'hardware-geometry': if (replacement) { replacement.uuid = geometry.uuid; mesh.geometry = replacement; } break;
      }
      expect(mesh.geometry.uuid).toBe(geometry.uuid); expect(index.version).toBe(indexVersion);
      expect(lfTundishMeshVolume(mesh)).toBeCloseTo(volume, 12);
      for (let retry = 0; retry < 2; retry++) {
        expect(() => layer.apply(next, true, 'contact')).toThrow(/국소.*기하 변경/);
        const rejected = layer.observe();
        expect(rejected.material.world_matrix).toEqual(before.material.world_matrix); expect(rejected.native_roll.world_matrix).toEqual(before.native_roll.world_matrix);
        expect(rejected.post_finish.elapsed_s).toBe(before.post_finish.elapsed_s); expect(rejected.post_finish.receipt_verified).toBe(false);
        expect(rejected.receipt_verified).toBe(true); expect(rejected.receipt_is_history).toBe(true);
        expect(rejected.first_withdrawal_receipt).toBe(before.first_withdrawal_receipt);
      }
    } finally { mesh.geometry = geometry; position.array.set(positions); index.array.set(indices); replacement?.dispose(); }
    expect(layer.apply(next, true, 'contact').post_finish.elapsed_s).toBe(next.post_finish.elapsed_s);
  } finally { layer.dispose(); f.cleanup(); }
}, 120000);
