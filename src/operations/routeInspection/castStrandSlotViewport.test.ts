import { Box3, Mesh, OrthographicCamera, Scene, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { castStrandFixture } from './castStrandTestFixture';
import { createCastStrandViewport } from './castStrandViewport';
import type { CastStrandReceipt } from './castStrandBinding';
import { castStrandBindingKey } from './castStrandBinding';
import { advanceCastStrand, initialCastStrandState, pauseCastStrand, startCastStrand } from './castStrandState';
import { castStrandTriangles } from './castStrandGeometry';
import { lfTundishMeshVolume } from './lfTundishGeometry';
import * as planeSection from './castStrandPlaneSection';

it('shows the actual closed slot, same sample and contacting pad under the caption continuously, including moving collector face transitions', async () => {
  const f = await castStrandFixture(), scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), host = document.createElement('div'); host.append(canvas); document.body.append(host);
  const controls = new OrbitControls(camera, canvas), receipts: CastStrandReceipt[] = [], errors: string[] = [];
  const viewport = createCastStrandViewport({ scene, camera, canvas, controls }, { onReceipt: (receipt, reason) => { if (receipt) receipts.push(receipt); if (reason) errors.push(reason); }, onComplete: () => undefined });
  const context = { mold: f.mold, moldState: f.receivedMold, active: true, width: 1037, height: 512 }, trace: unknown[] = [];
  const observation = () => JSON.parse(canvas.dataset.castStrandObservation ?? '{}');
  try {
    viewport.apply({ ...context, snapshot: { state: initialCastStrandState(), view: 'follow', focused: false } }); const receipt = receipts[0]; if (!receipt) throw new Error(`Actual source receipt required: ${errors}`);
    const ready = initialCastStrandState(castStrandBindingKey(receipt), 10), running = startCastStrand(ready, true);
    viewport.apply({ ...context, snapshot: { state: ready, view: 'slot', focused: true } });
    expect(observation().display_slot_section.active).toBe(false); expect(scene.getObjectByName('castStrandSlotSection')?.visible).toBe(false); expect(f.mold.source.support.visible).toBe(true);
    const back = f.mold.hardware.collectorWalls.find(mesh => mesh.name.includes('collectorWallZ:-')); if (!back) throw new Error('Actual moving collector back wall required');
    const floorBounds = new Box3().setFromObject(f.mold.hardware.collectorFloor, true), backBounds = new Box3().setFromObject(back, true), enter = 14 + (10.035 - backBounds.max.z) / .12, leave = 14 + (10.035 - floorBounds.min.z) / .12;
    const times = [13, 14, enter - 1e-5, enter, enter + 1e-5, leave - 1e-5, leave, leave + 1e-5, 16, 17.806655367355, 18.2, 18.518975936482, 19.627973953203, 19.7, 20];
    let fixedCamera: number[] | null = null;
    for (const time of times) {
      const state = advanceCastStrand(running, time); f.transfer.apply(f.receivedTundish, true); f.mold.apply(f.receivedMold, true, 'receiver');
      viewport.apply({ ...context, snapshot: { state, view: 'slot', focused: true } }); expect(errors).toEqual([]);
      const actual = observation(), cut = actual.display_slot_section;
      expect(cut.active).toBe(true); expect(cut.valid).toBe(true); expect(cut.sections).toHaveLength(13); expect(cut.plane_z_m).toBe(10.035); expect(cut.caption_reserved_px).toBeGreaterThanOrEqual(90);
      const currentCamera = [...camera.position.toArray(), camera.top, camera.bottom, camera.left, camera.right];
      if (fixedCamera) currentCamera.forEach((value, i) => expect(value).toBeCloseTo(fixedCamera?.[i] ?? 0, 10)); else fixedCamera = currentCamera;
      expect(actual.total_mesh_volume_m3).toBeCloseTo(8e-6, 12); expect(actual.material.mesh_uuid).toBe(receipt.source_receiver_uuid);
      for (const row of cut.sections) {
        const source = scene.getObjectByProperty('uuid', row.source_mesh_uuid), display = scene.getObjectByProperty('uuid', row.display_mesh_uuid);
        if (!(source instanceof Mesh) || !(display instanceof Mesh)) throw new Error('Actual source and display meshes required');
        expect(source.geometry.uuid).toBe(row.source_geometry_uuid); expect(display.userData.annotation).toBe(true); expect(display.userData.display_only).toBe(true);
        const bounds = new Box3().setFromObject(source, true), outside = bounds.min.z > 10.035 + 1e-8 || bounds.max.z < 10.035 - 1e-8;
        if (outside) { expect(row.intersection_kind).toBe('empty'); expect(row.area_m2).toBe(0); expect(display.visible).toBe(false); continue; }
        expect(row.area_m2).toBeCloseTo(lfTundishMeshVolume(source) / (bounds.max.z - bounds.min.z), 9);
        const faces = castStrandTriangles(source), p = display.geometry.getAttribute('position'); expect(p.count).toBe(row.vertices_m.length);
        for (let i = 0; i < row.vertices_m.length; i++) {
          const point = new Vector3().fromArray(row.vertices_m[i]), projected = point.clone().project(camera), pixels = (1 - projected.y) * 512 / 2;
          expect(Math.min(...faces.map(face => face.closestPointToPoint(point, new Vector3()).distanceTo(point)))).toBeLessThan(1e-7);
          if (row.role === 'sample' || row.role === 'front_pad' || row.role === 'slot_plate') { expect(pixels).toBeGreaterThan(cut.caption_reserved_px); expect(pixels).toBeLessThan(512); expect(Math.abs(projected.x)).toBeLessThan(1); }
          const origin = new Vector3().fromArray(cut.local_origin_m), expected = point.clone().sub(origin);
          expect([p.getX(i), p.getY(i), p.getZ(i)]).toEqual([Math.fround(expected.x), Math.fround(expected.y), Math.fround(expected.z)]);
        }
      }
      const collector = cut.sections.filter((row: { readonly role: string }) => row.role === 'collector'); expect(collector).toHaveLength(5);
      const floor = collector.find((row: { readonly name: string }) => row.name.endsWith('collectorFloor'));
      if (time === leave) expect(floor.intersection_kind).toBe('coplanar'); if (time > leave + 1e-7) expect(floor.intersection_kind).toBe('empty');
      const pad = cut.sections.find((row: { readonly role: string }) => row.role === 'front_pad'), padMesh = scene.getObjectByProperty('uuid', pad.source_mesh_uuid);
      if (!(padMesh instanceof Mesh)) throw new Error('Actual positive pad required'); padMesh.geometry.computeBoundingBox(); const padBox = padMesh.geometry.boundingBox; if (!padBox) throw new Error('Actual pad bounds required');
      const touching = new Vector3(0, padBox.min.y, 0).applyMatrix4(padMesh.matrixWorld), sampleFaces = castStrandTriangles(f.mold.receiver);
      expect(Math.min(...sampleFaces.map(face => face.closestPointToPoint(touching, new Vector3()).distanceTo(touching)))).toBeLessThan(1e-8);
      expect(host.querySelector('[data-testid="cast-strand-slot-labels"]')).not.toHaveAttribute('hidden');
      for (const id of ['upper', 'lower', 'left', 'right', 'sample', 'pad']) expect(host.querySelector(`[data-testid="cast-strand-slot-label-${id}"]`)).not.toHaveAttribute('hidden');
      const physical = [f.mold.receiver, ...f.mold.hardware.collectorWalls, f.mold.hardware.collectorFloor, padMesh], matrices = physical.map(mesh => mesh.matrixWorld.toArray());
      viewport.apply({ ...context, snapshot: { state, view: 'follow', focused: true } }); expect(observation().display_slot_section).toBeNull();
      expect(physical.map(mesh => mesh.matrixWorld.toArray())).toEqual(matrices); expect(scene.getObjectByName('castStrandSlotSection')?.visible).toBe(false);
      trace.push({ time_s: time, camera: actual.camera, cut, actual_pad_contact_error_m: Math.min(...sampleFaces.map(face => face.closestPointToPoint(touching, new Vector3()).distanceTo(touching))) });
    }
    const frozen = f.mold.receiver.matrixWorld.toArray(), state = pauseCastStrand(advanceCastStrand(running, 20));
    const failure = vi.spyOn(planeSection, 'sliceCastStrandMesh').mockImplementationOnce(() => { throw new Error('injected display-only intersection failure'); });
    try {
      viewport.apply({ ...context, snapshot: { state, view: 'slot', focused: true } });
      expect(errors).toEqual([]); expect(observation().display_slot_section.valid).toBe(false); expect(observation().display_slot_section.sections[0].intersection_kind).toBe('unsupported');
      expect(observation().total_mesh_volume_m3).toBeCloseTo(8e-6, 12); expect(f.mold.receiver.matrixWorld.toArray()).toEqual(frozen);
      expect(host.querySelector('[data-testid="cast-strand-slot-display-error"]')).not.toHaveAttribute('hidden');
    } finally { failure.mockRestore(); }
    viewport.apply({ ...context, snapshot: { state, view: 'slot', focused: true } }); expect(observation().display_slot_section.valid).toBe(true);
    viewport.apply({ ...context, snapshot: { state, view: 'source', focused: true, sourceTime_s: 1.5 } }); expect(observation().display_slot_section).toBeNull(); expect(f.mold.receiver.matrixWorld.toArray()).toEqual(frozen);
    viewport.apply({ ...context, snapshot: { state: initialCastStrandState(ready.bindingKey, 11), view: 'slot', focused: true } }); expect(observation().display_slot_section.active).toBe(false); expect(f.mold.observe().receipt_verified).toBe(true);
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT; if (output) writeFileSync(join(dirname(output), 'cast-strand-slot-viewport.json'), JSON.stringify({ trace, source_comparison_preserved: true, reset_fallback: true, independent_browser_qa: false }, null, 2));
  } finally { viewport.dispose(); controls.dispose(); host.remove(); f.cleanup(); }
}, 120000);
