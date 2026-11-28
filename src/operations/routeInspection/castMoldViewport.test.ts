import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Box3, DoubleSide, Mesh, OrthographicCamera, Raycaster, Scene, Vector2, Vector3 } from 'three';
import type { Intersection, Material } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { expect, it } from 'vitest';
import { lfTundishTestFixture } from './lfTundishTestFixture';
import { createLfTundishViewport } from './lfTundishViewport';
import { lfTundishBindingKey } from './lfTundishBinding';
import type { LfTundishReceipt } from './lfTundishBinding';
import { advanceLfTundish, confirmLfTundish, initialLfTundishState, startLfTundish } from './lfTundishState';
import { initialLfRefiningState } from './lfRefiningState';
import type { CastMoldReceipt } from './castMoldBinding';
import { castMoldBindingKey } from './castMoldBinding';
import { advanceCastMold, confirmCastMold, initialCastMoldState, pauseCastMold, startCastMold } from './castMoldState';
import { castMoldFixture } from './castMoldTestFixture';
import { createCastMoldViewport } from './castMoldViewport';

it('exposes a positive area of original-scale finite nozzle liquid through the bore in the full upstream scene', async () => {
  const f = await castMoldFixture(), scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas);
  let receipt: CastMoldReceipt | null = null;
  const errors: string[] = [];
  const viewport = createCastMoldViewport({ scene, camera, canvas, controls }, { onReceipt: (next, reason) => { receipt = next; if (reason) errors.push(reason); }, onComplete: () => {} });
  const context = { tundish: f.transfer, tundishState: f.receivedTundish, active: true, width: 1037, height: 512 };
  const nativePins: { mesh: Mesh; geometry: Mesh['geometry']; material: Mesh['material']; matrix: number[]; visible: boolean }[] = [];
  for (const root of [f.bf, f.bof, f.lf, f.caster]) root.traverse(object => { if (object instanceof Mesh) nativePins.push({ mesh: object, geometry: object.geometry, material: object.material, matrix: object.matrixWorld.toArray(), visible: object.visible }); });
  const opaqueHit = (hit: Intersection) => {
    if (!(hit.object instanceof Mesh)) return false;
    const material: Material | undefined = Array.isArray(hit.object.material) ? hit.object.material[hit.face?.materialIndex ?? 0] : hit.object.material;
    return material?.visible && material.depthTest && material.opacity === 1 && !material.clippingPlanes?.some(plane => plane.distanceToPoint(hit.point) < 0);
  };
  try {
    viewport.apply({ ...context, snapshot: { state: initialCastMoldState(), view: 'nozzle', focused: true } });
    if (!receipt) throw new Error(`Actual mold receipt required: ${errors}`);
    const running = startCastMold(initialCastMoldState(castMoldBindingKey(receipt), 10), true);
    viewport.apply({ ...context, snapshot: { state: advanceCastMold(running, 12.268), view: 'nozzle', focused: true } });
    expect(errors).toEqual([]); scene.updateMatrixWorld(true);
    const physical: Mesh[] = [];
    scene.traverseVisible(object => { if (object instanceof Mesh) physical.push(object); });
    const conservative = physical.map(original => {
      const mesh = original.clone(false), materials = (Array.isArray(original.material) ? original.material : [original.material]).map(material => { const copy = material.clone(); copy.side = DoubleSide; return copy; });
      mesh.material = Array.isArray(original.material) ? materials : materials[0]!;
      mesh.matrixAutoUpdate = false; mesh.matrix.copy(original.matrixWorld); mesh.updateMatrixWorld(true); return mesh;
    });
    const oldTarget = new Vector3(538.4500000476837, 5.952500019, 10), oldOffset = new Vector3(.003, .40, .007);
    const oldCamera = new OrthographicCamera(-1, 1, 1, -1, .001, 10); oldCamera.position.copy(oldTarget).add(oldOffset); oldCamera.lookAt(oldTarget); oldCamera.updateMatrixWorld(true);
    let oldHalf = 0;
    for (const x of [-.055, .055]) for (const y of [-.0325, .0325]) for (const z of [-.055, .055]) {
      const point = oldTarget.clone().add(new Vector3(x, y, z)).applyMatrix4(oldCamera.matrixWorldInverse);
      oldHalf = Math.max(oldHalf, Math.abs(point.y), Math.abs(point.x) * context.height / context.width);
    }
    oldCamera.top = Math.max(.035, oldHalf) * 1.12; oldCamera.bottom = -oldCamera.top; oldCamera.right = oldCamera.top * context.width / context.height; oldCamera.left = -oldCamera.right; oldCamera.updateProjectionMatrix();
    const oldBlockers: Record<string, number> = {};
    for (let x = -10; x <= 10; x++) for (let y = -10; y <= 10; y++) {
      const ray = new Raycaster(); ray.setFromCamera(new Vector2(x / 11, y / 11), oldCamera);
      const hit = ray.intersectObjects(physical, false).find(opaqueHit);
      if (hit) oldBlockers[hit.object.name] = (oldBlockers[hit.object.name] ?? 0) + 1;
    }
    const fluid = scene.getObjectByName('castMold:nozzleFiniteLiquid:16');
    if (!(fluid instanceof Mesh)) throw new Error('Actual middle finite parcel required');
    const box = new Box3().setFromObject(fluid, true);
    const rayHits = [];
    for (const u of [.2, .5, .8]) for (const v of [.2, .5, .8]) {
      const point = new Vector3(box.max.x, box.min.y + (box.max.y - box.min.y) * u, box.min.z + (box.max.z - box.min.z) * v).project(camera);
      const ray = new Raycaster(); ray.setFromCamera(new Vector2(point.x, point.y), camera); ray.near = camera.near; ray.far = camera.far;
      const hits = ray.intersectObjects(physical, false).filter(opaqueHit);
      expect(Math.abs(point.x), 'middle parcel in horizontal frustum').toBeLessThan(1);
      expect(Math.abs(point.y), 'middle parcel in vertical frustum').toBeLessThan(1);
      expect(hits[0]?.object.name, JSON.stringify(hits.slice(0, 6).map(hit => ({ name: hit.object.name, point: hit.point.toArray(), distance: hit.distance })))).toBe(fluid.name);
      const doubleSided = ray.intersectObjects(conservative, false).filter(opaqueHit);
      expect(doubleSided[0]?.object.name, 'conservative full scene including actual design instances').toBe(fluid.name);
      rayHits.push({ point_m: new Vector3(point.x, point.y, point.z).unproject(camera).toArray(), first: hits[0]?.object.name, distance_m: hits[0]?.distance });
    }
    const projected = [box.min.y, box.max.y].flatMap(y => [box.min.z, box.max.z].map(z => new Vector3(box.max.x, y, z).project(camera)));
    const xs = projected.map(p => (p.x + 1) * context.width / 2), ys = projected.map(p => (1 - p.y) * context.height / 2);
    let pixelCenters = 0;
    for (let x = Math.floor(Math.min(...xs)); x <= Math.ceil(Math.max(...xs)); x++) for (let y = Math.floor(Math.min(...ys)); y <= Math.ceil(Math.max(...ys)); y++) {
      const ray = new Raycaster(); ray.setFromCamera(new Vector2((x + .5) * 2 / context.width - 1, 1 - (y + .5) * 2 / context.height), camera); ray.near = camera.near; ray.far = camera.far;
      if (ray.intersectObjects(physical, false).find(opaqueHit)?.object === fluid) pixelCenters++;
    }
    expect(pixelCenters, 'positive original-scale middle sheet area at actual 1037×512 viewport').toBeGreaterThan(8);
    const observation = JSON.parse(canvas.dataset.castMoldObservation ?? '{}');
    expect(observation.total_mesh_volume_m3).toBeCloseTo(8e-6, 12); expect(observation.originals_preserved).toBe(true); expect(observation.presentation.section).toBe(true);
    expect(box.max.x - box.min.x).toBeLessThan(.0001); expect(box.max.z - box.min.z).toBeCloseTo(.04, 12);
    const upstream = f.transfer.observe();
    expect(upstream.vessel.world_matrix.slice(12, 15), 'actual6a2 upstream received pose').toEqual([538.55, 6.9, 10]);
    expect(upstream.hardware.cradle_world_matrix).toEqual(upstream.vessel.world_matrix);
    const output = process.env.ASSET_LOADER_EVIDENCE_ROOT;
    if (output) writeFileSync(join(dirname(output), 'nozzle-world-ray.json'), JSON.stringify({ view: observation.view, elapsed_s: observation.elapsed_s, camera: observation.camera, width: context.width, height: context.height, full_scene_meshes: physical.length, old_blockers_441_rays: oldBlockers, upstream_vessel: f.transfer.observe().vessel, upstream_carrier: f.transfer.observe().hardware.cradle_world_matrix, source_root_matrices: [f.bf, f.bof, f.lf, f.caster].map(root => ({ sha256: root.userData.sourceSha256, world_matrix: root.matrixWorld.toArray() })), middle_bounds_m: { min: box.min.toArray(), max: box.max.toArray() }, projected_width_px: Math.max(...xs) - Math.min(...xs), projected_height_px: Math.max(...ys) - Math.min(...ys), geometric_visible_pixel_centers: pixelCenters, ray_hits: rayHits, gpu_validation: 'not run; independent whole UI capture required' }, null, 2));
    conservative.forEach(mesh => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).forEach(material => material.dispose()));
    viewport.apply({ ...context, snapshot: { state: pauseCastMold(advanceCastMold(running, 12.268)), view: 'source', focused: true } });
    expect(errors).toEqual([]);
    for (const pin of nativePins) {
      expect(pin.mesh.geometry).toBe(pin.geometry); expect(pin.mesh.material).toBe(pin.material); expect(pin.mesh.matrixWorld.toArray()).toEqual(pin.matrix); expect(pin.mesh.visible).toBe(pin.visible);
    }
    expect(JSON.parse(canvas.dataset.castMoldObservation ?? '{}').volumes).toEqual(observation.volumes);
  } finally { viewport.dispose(); controls.dispose(); f.cleanup(); }
}, 30000);

it('connects the normal nested viewport after real LF receipt, frames visible actual mold liquid, preserves source mode and clears on upstream reset', async () => {
  const f = await lfTundishTestFixture(true); f.transfer.dispose();
  const scene = new Scene(); scene.add(f.world); const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas);
  const receipts: LfTundishReceipt[] = [], moldReceipts: CastMoldReceipt[] = [], errors: string[] = [], proofs: boolean[] = [];
  const viewport = createLfTundishViewport({ scene, camera, canvas, controls }, { onReceipt: (receipt, reason) => { if (receipt) receipts.push(receipt); if (reason) errors.push(reason); }, onComplete: proof => { proofs.push(proof.received); }, castMold: { onReceipt: (receipt, reason) => { if (receipt) moldReceipts.push(receipt); if (reason) errors.push(reason); }, onComplete: proof => { proofs.push(proof.received); } } });
  const context = { dock: f.dock, refining: f.layer, refiningState: f.refined, active: true, width: 960, height: 600 };
  try {
    viewport.apply({ ...context, snapshot: { state: initialLfTundishState(), view: 'follow', focused: false } }); const receipt = receipts[0]; if (!receipt) throw new Error('LF geometry receipt required');
    const pendingLf = advanceLfTundish(startLfTundish(initialLfTundishState(lfTundishBindingKey(receipt), 9), true), 1000);
    viewport.apply({ ...context, snapshot: { state: pendingLf, view: 'receiver', focused: true } }); expect(proofs).toEqual([true]);
    const received = confirmLfTundish(pendingLf, { bindingKey: pendingLf.bindingKey, epoch: pendingLf.epoch, received: true });
    viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castMold: { state: initialCastMoldState(), view: 'section', focused: false } } });
    const moldReceipt = moldReceipts[0]; if (!moldReceipt) throw new Error(`Actual mold receipt required: ${errors}`);
    const running = startCastMold(initialCastMoldState(castMoldBindingKey(moldReceipt), 10), true);
    for (const time of [0, 2, 5, 7, 7.1, 11, 15, 15.5, 18]) {
      viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castMold: { state: advanceCastMold(running, time), view: 'section', focused: true } } });
      expect(errors).toEqual([]); const actual = JSON.parse(canvas.dataset.castMoldObservation ?? '{}'); expect(actual.total_mesh_volume_m3).toBeCloseTo(8e-6, 11); expect(actual.source.mesh_uuid).toBe(moldReceipt.source_pool_uuid); expect(actual.presentation.original_sen_shown).toBe(false);
    }
    const final = confirmCastMold(advanceCastMold(running, 1000), { bindingKey: running.bindingKey, epoch: running.epoch, received: true });
    viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castMold: { state: final, view: 'receiver', focused: true } } });
    const actual = JSON.parse(canvas.dataset.castMoldObservation ?? '{}'), fluid = scene.getObjectByProperty('uuid', actual.receiver.pool.mesh_uuid), physical: Mesh[] = [];
    scene.traverseVisible(object => { if (object instanceof Mesh && !object.userData.annotation) physical.push(object); });
    for (const x of [-.025, 0, .025]) for (const z of [-.025, 0, .025]) {
      const point = new Vector3(538.450000048 + x, 4.820800017, 10 + z).project(camera), ray = new Raycaster(); ray.setFromCamera(new Vector2(point.x, point.y), camera); ray.near = camera.near; ray.far = camera.far;
      expect(Math.abs(point.x)).toBeLessThan(1); expect(Math.abs(point.y)).toBeLessThan(1); expect(ray.intersectObjects(physical, false)[0]?.object.uuid).toBe(fluid?.uuid);
    }
    viewport.apply({ ...context, snapshot: { state: received, view: 'receiver', focused: false, castMold: { state: pauseCastMold(final), view: 'source', focused: true } } }); expect(errors).toEqual([]);
    const sourceView = JSON.parse(canvas.dataset.castMoldObservation ?? '{}'); expect(sourceView.original_cast.sen.visible).toBe(true); expect(sourceView.source.visible).toBe(false); expect(sourceView.volumes.mold).toBe(8e-6);
    viewport.apply({ ...context, refiningState: initialLfRefiningState('', f.refined.epoch + 1), snapshot: { state: received, view: 'receiver', focused: false } });
    expect(canvas.dataset.castMoldObservation).toBeUndefined(); expect(scene.getObjectByName('castMoldSameLiquidTransfer')).toBeUndefined(); expect(f.dock.observe().docking_verified).toBe(true);
  } finally { viewport.dispose(); controls.dispose(); f.cleanup(); }
}, 30000);
