import { Mesh, OrthographicCamera, Scene, Vector3 } from 'three';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { expect, it } from 'vitest';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandViewport } from './castStrandViewport';
import type { CastStrandReceipt } from './castStrandBinding';
import { castStrandBindingKey } from './castStrandBinding';
import { advanceCastStrand, confirmCastStrand, initialCastStrandState, pauseCastStrand, startCastStrand, startCastStrandPostFinish } from './castStrandState';
import type { CastStrandCompletionProof } from './castStrandState';
import { castMoldFixture } from './castMoldTestFixture';
import { createCastMoldViewport } from './castMoldViewport';
import type { CastMoldReceipt } from './castMoldBinding';
import { castMoldBindingKey } from './castMoldBinding';
import { advanceCastMold, confirmCastMold, initialCastMoldState, startCastMold } from './castMoldState';
import { castStrandTriangles } from './castStrandGeometry';

it('frames the actual original-scale material, displays a separate native oscillation and clears its normal dataset on reset', async () => {
  const f = await castStrandFixture(), scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas), receipts: CastStrandReceipt[] = [], errors: string[] = [], proofs: boolean[] = [];
  const viewport = createCastStrandViewport({ scene, camera, canvas, controls }, { onReceipt: (receipt, reason) => { if (receipt) receipts.push(receipt); if (reason) errors.push(reason); }, onComplete: proof => proofs.push(proof.supported) });
  const context = { mold: f.mold, moldState: f.receivedMold, active: true, width: 1037, height: 512 };
  try {
    viewport.apply({ ...context, snapshot: { state: initialCastStrandState(), view: 'follow', focused: false } }); const receipt = receipts[0]; if (!receipt) throw new Error(`Actual source receipt required: ${errors}`);
    const running = startCastStrand(initialCastStrandState(castStrandBindingKey(receipt), 10), true);
    const trace: unknown[] = [], contactCenters: Vector3[] = [];
    for (const time of [0, 6, 10, 14, 16, 20, 24, 27, 31]) {
      viewport.apply({ ...context, snapshot: { state: advanceCastStrand(running, time), view: 'contact', focused: true } });
      expect(errors).toEqual([]);
      const mesh = f.mold.receiver, point = mesh.getWorldPosition(new Vector3()).project(camera);
      expect(Math.abs(point.x)).toBeLessThan(1); expect(Math.abs(point.y)).toBeLessThan(1);
      const actual = JSON.parse(canvas.dataset.castStrandObservation ?? '{}'), section = actual.display_section;
      expect(section.plane_z_m).toBe(10); expect(section.display_only).toBe(true);
      expect(section.sample.source_mesh_uuid).toBe(mesh.uuid); expect(section.sample.source_geometry_uuid).toBe(mesh.geometry.uuid);
      expect(section.sample.area_m2).toBeCloseTo(.1 * .0008, 12);
      expect(section.roll.vertices_m.length).toBeGreaterThanOrEqual(40); expect(section.sample.vertices_m.length).toBeGreaterThanOrEqual(4);
      const source = scene.getObjectByProperty('uuid', section.roll.source_mesh_uuid); if (!(source instanceof Mesh)) throw new Error('Actual original section source required');
      const sources = (section.roll.source_mesh_uuids as string[]).map(uuid => scene.getObjectByProperty('uuid', uuid));
      expect(sources).toHaveLength(2);
      const faces = sources.flatMap(mesh => mesh instanceof Mesh ? castStrandTriangles(mesh) : []);
      for (const coordinates of section.roll.vertices_m as number[][]) {
        const vertex = new Vector3().fromArray(coordinates), projected = vertex.clone().project(camera);
        expect(Math.min(...faces.map(face => face.closestPointToPoint(vertex, new Vector3()).distanceTo(vertex)))).toBeLessThan(1e-8);
        expect(Math.abs(projected.x)).toBeLessThan(1); expect(Math.abs(projected.y)).toBeLessThan(1); expect(Math.abs(projected.z)).toBeLessThan(1);
      }
      if (time >= 24) {
        const pixels = (section.sample.vertices_m as number[][]).map(coordinates => new Vector3().fromArray(coordinates).project(camera).multiply(new Vector3(1037 / 2, 512 / 2, 1)));
        const lengths = pixels.map((vertex, i) => vertex.distanceTo(pixels[(i + 1) % pixels.length] ?? vertex));
        expect(Math.max(...lengths)).toBeGreaterThan(50);
        expect(512 / (camera.top - camera.bottom) * .1).toBeGreaterThan(100);
        expect(512 / (camera.top - camera.bottom) * .0008).toBeGreaterThan(.8);
        contactCenters.push(point.clone().multiply(new Vector3(1037 / 2, 512 / 2, 1)));
        expect(actual.support.native_contact.valid).toBe(true);
      }
      expect(canvas.getAttribute('aria-label')).toContain('원본 지지 롤');
      trace.push({ time_s: time, section, camera: actual.camera, sample_center_ndc: point.toArray() });
      if (time < 24) {
        const matrix = mesh.matrixWorld.toArray(), height = camera.top - camera.bottom;
        viewport.apply({ ...context, snapshot: { state: advanceCastStrand(running, time), view: 'section', focused: true } });
        const closeup = JSON.parse(canvas.dataset.castStrandObservation ?? '{}'), target = controls.target.clone();
        const expectedOffset = new Vector3(0, .08, 0).applyQuaternion(mesh.getWorldQuaternion(mesh.quaternion.clone())).add(new Vector3(0, 0, .12));
        expect(closeup.display_section).toBeNull(); expect(camera.near).toBe(.001); expect(camera.far).toBe(20);
        expect(camera.position.clone().sub(target).distanceTo(expectedOffset)).toBeLessThan(1e-10);
        expect(camera.top - camera.bottom).toBeLessThan(height); expect(mesh.matrixWorld.toArray()).toEqual(matrix);
        expect(canvas.getAttribute('aria-label')).toContain('liner'); expect(canvas.getAttribute('aria-label')).not.toContain('Z=10');
        expect(errors).toEqual([]); trace.push({ time_s: time, restored_section_closeup: closeup.camera, no_display_section: true });
      }
    }
    expect(proofs).toEqual([true]);
    expect(contactCenters[0]?.distanceTo(contactCenters[2] ?? new Vector3())).toBeGreaterThan(7);
    const frozen = JSON.parse(canvas.dataset.castStrandObservation ?? '{}'), matrix = f.mold.receiver.matrixWorld.toArray();
    viewport.apply({ ...context, snapshot: { state: pauseCastStrand(advanceCastStrand(running, 31)), view: 'source', focused: true, sourceTime_s: 1.5 } });
    const compared = JSON.parse(canvas.dataset.castStrandObservation ?? '{}');
    expect(f.mold.receiver.matrixWorld.toArray()).toEqual(matrix); expect(compared.total_mesh_volume_m3).toBe(frozen.total_mesh_volume_m3);
    expect(compared.original_mold.original_clip_comparison.mold_position_m[1]).toBeCloseTo(5.11000013, 6);
    expect(compared.original_mold.original_clip_comparison.display_root_uuid).not.toBe(f.caster.uuid);
    expect(compared.display_section).toBeNull(); expect(scene.getObjectByName('castStrandActualVertexSectionZ10')?.visible).toBe(false);
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT; if (output) writeFileSync(join(dirname(output), 'cast-strand-viewport-section.json'), JSON.stringify({ trace, original_source_comparison_preserved: true, independent_browser_qa: false }, null, 2));
    viewport.invalidate(); expect(canvas.dataset.castStrandObservation).toBeUndefined(); expect(f.mold.observe().receipt_verified).toBe(true);
  } finally { viewport.dispose(); controls.dispose(); f.cleanup(); }
}, 120000);

it('connects the normal nested mold viewport to strand custody and recreates its child from the same receiver after real parent replay', async () => {
  const f = await castMoldFixture(), scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas), molds: CastMoldReceipt[] = [], strands: CastStrandReceipt[] = [], errors: string[] = [], proofs: boolean[] = [];
  const completions: CastStrandCompletionProof[] = [];
  const viewport = createCastMoldViewport({ scene, camera, canvas, controls }, { onReceipt: (receipt, reason) => { if (receipt) molds.push(receipt); if (reason) errors.push(reason); }, onComplete: proof => proofs.push(proof.received), castStrand: { onReceipt: (receipt, reason) => { if (receipt) strands.push(receipt); if (reason) errors.push(reason); }, onComplete: proof => { proofs.push(proof.supported); completions.push(proof); } } });
  const context = { tundish: f.transfer, tundishState: f.receivedTundish, active: true, width: 1037, height: 512 };
  try {
    viewport.apply({ ...context, snapshot: { state: initialCastMoldState(), view: 'receiver', focused: false } }); const receipt = molds[0]; if (!receipt) throw new Error(`Actual mold receipt required: ${errors}`);
    const running = startCastMold(initialCastMoldState(castMoldBindingKey(receipt), 9), true), pending = advanceCastMold(running, 1000);
    viewport.apply({ ...context, snapshot: { state: pending, view: 'receiver', focused: true } }); expect(proofs).toEqual([true]);
    const received = confirmCastMold(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, received: true });
    viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castStrand: { state: initialCastStrandState(), view: 'follow', focused: false } } });
    const first = strands[0]; if (!first) throw new Error(`Actual strand receipt required: ${errors}`);
    const run = startCastStrand(initialCastStrandState(castStrandBindingKey(first), 10), true);
    for (const time of [0, 6, 14, 16, 24, 27, 31]) {
      f.transfer.apply(f.receivedTundish, true);
      viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castStrand: { state: advanceCastStrand(run, time), view: 'contact', focused: true } } }); expect(errors).toEqual([]);
      const mold = JSON.parse(canvas.dataset.castMoldObservation ?? '{}'), actual = JSON.parse(canvas.dataset.castStrandObservation ?? '{}');
      expect(actual.material.mesh_uuid).toBe(first.source_receiver_uuid); expect(mold.receipt_is_history).toBe(true); expect(mold.volumes.mold).toBe(0); expect(mold.measured_volumes_m3.mold).toBe(0);
      expect(mold.total_mesh_volume_m3).toBeCloseTo(8e-6, 12); expect(f.transfer.observe().total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
    }
    const firstProof = completions.at(-1); if (!firstProof) throw new Error('Actual nested first completion required');
    const finished = confirmCastStrand(advanceCastStrand(run, 31), firstProof);
    viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castStrand: { state: finished, view: 'contact', focused: true } } });
    const extra = startCastStrandPostFinish(finished, true), firstRecord = JSON.stringify(firstProof.first_withdrawal_receipt);
    viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castStrand: { state: extra, view: 'contact', focused: true } } });
    const extended = advanceCastStrand(extra, 3);
    viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castStrand: { state: extended, view: 'contact', focused: true } } });
    expect(errors).toEqual([]); expect(completions.at(-1)?.post_finish_supported).toBe(true);
    const extraActual = JSON.parse(canvas.dataset.castStrandObservation ?? '{}');
    expect(extraActual.elapsed_s).toBe(31); expect(extraActual.status).toBe('finished'); expect(extraActual.post_finish.total_elapsed_s).toBe(34); expect(extraActual.post_finish.receipt_verified).toBe(true);
    expect(extraActual.native_roll.local_angle_rad).toBe(-.07); expect(JSON.stringify(extraActual.first_withdrawal_receipt)).toBe(firstRecord);
    expect(f.transfer.apply(f.receivedTundish, true).total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
    viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castStrand: { state: initialCastStrandState(run.bindingKey, 11), view: 'mold', focused: true } } });
    expect(f.transfer.apply(f.receivedTundish, true).total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
    expect(JSON.parse(canvas.dataset.castStrandObservation ?? '{}').stage).toBe('ready'); expect(JSON.parse(canvas.dataset.castStrandObservation ?? '{}').first_withdrawal_receipt).toBeNull();
    expect(errors).toEqual([]);
    viewport.apply({ ...context, snapshot: { state: initialCastMoldState(received.bindingKey, 10), view: 'receiver', focused: true } });
    expect(canvas.dataset.castStrandObservation).toBeUndefined(); expect(f.transfer.receiver.visible).toBe(true);
    const replay = advanceCastMold(startCastMold(initialCastMoldState(received.bindingKey, 10), true), 1000); viewport.apply({ ...context, snapshot: { state: replay, view: 'receiver', focused: true } });
    expect(f.transfer.apply(f.receivedTundish, true).total_mesh_volume_m3).toBeCloseTo(8e-6, 12);
    const receivedAgain = confirmCastMold(replay, { bindingKey: replay.bindingKey, epoch: replay.epoch, received: true });
    viewport.apply({ ...context, snapshot: { state: receivedAgain, view: 'receiver', focused: false, castStrand: { state: initialCastStrandState(), view: 'follow', focused: false } } });
    expect(errors).toEqual([]); const fresh = strands.at(-1); expect(fresh?.source_receiver_uuid).toBe(first.source_receiver_uuid); expect(fresh?.mold_epoch).toBe(10); expect(fresh?.mold_epoch).not.toBe(first.mold_epoch);
  } finally { viewport.dispose(); controls.dispose(); f.cleanup(); }
}, 120000);
