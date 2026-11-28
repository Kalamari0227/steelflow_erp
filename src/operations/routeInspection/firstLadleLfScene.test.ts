import { Box3, Mesh, Raycaster, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { firstLadleLfTestFixture } from './firstLadleLfTestFixture';
import { createFirstLadleLfScene } from './firstLadleLfScene';
import { firstLadleLfAdmissionReady, firstLadleLfBindingKey } from './firstLadleLfBinding';
import { advanceFirstLadleLf, initialFirstLadleLfState, sampleFirstLadleLf, startFirstLadleLf } from './firstLadleLfState';
import { FIRST_LADLE_LF_DURATION_S } from './firstLadleLfState';
import { validateFirstLadleLfSelfSweeps } from './firstLadleLfGeometry';

it('moves the same five bowl meshes and pool, leaves the fixed stand behind, and hands over one inventory', async () => {
  const f = await firstLadleLfTestFixture(), layer = createFirstLadleLfScene(f.process, f.received, f.lf, f.world);
  f.world.add(layer.group);
  const bowl = [...f.process.hardware.bowlMeshes], pool = f.process.receiverPool, geometry = pool.geometry, parent = pool.parent, startMatrix = pool.matrixWorld.clone();
  const pins = bowl.map(mesh => ({ mesh, geometry: mesh.geometry, matrix: mesh.matrixWorld.clone() }));
  const fixed = f.process.hardware.group.children.filter(mesh => mesh.name.startsWith('bofProcessLeg:') || mesh.name.startsWith('bofProcessFoot:')).map(mesh => ({ mesh, matrix: mesh.matrixWorld.clone() }));
  const ready = initialFirstLadleLfState(firstLadleLfBindingKey(layer.receipt)), requested = startFirstLadleLf(ready, true);
  try {
    expect(firstLadleLfAdmissionReady({ ready: true, receipt: layer.receipt, bofReceipt: f.process.receipt, bofState: f.received })).toBe(true);
    for (let i = 0; i <= 160; i++) {
      const state = advanceFirstLadleLf(requested, i / 160 * FIRST_LADLE_LF_DURATION_S);
      f.process.apply(f.received, true);
      const o = layer.apply(state, true), current = f.process.observe();
      expect(o.material.volume_m3).toBeCloseTo(8e-6, 12);
      expect(o.material.mesh_uuid).toBe(pool.uuid); expect(pool.geometry).toBe(geometry);
      expect(o.bowl).toHaveLength(5); expect(o.pool_contained).toBe(true);
      expect(o.original_lf.preserved).toBe(true); expect(o.support.valid).toBe(true);
      expect(current.inventory_owner).toBe('first_ladle_lf');
      expect(current.material_volumes_m3.bof + current.material_volumes_m3.transit + current.material_volumes_m3.ladle + o.material.volume_m3).toBeCloseTo(8e-6, 12);
      for (const pin of pins) { expect(pin.mesh.geometry).toBe(pin.geometry); expect(pin.mesh.parent).toBe(layer.vessel); }
      for (const pin of fixed) expect(pin.mesh.matrixWorld.equals(pin.matrix)).toBe(true);
      const actual = pool.getWorldPosition(new Vector3()), pose = sampleFirstLadleLf(state, layer.hardware.dockTop);
      expect(actual.x).toBeCloseTo(pose.bowl_position_m[0], 9); expect(actual.y).toBeCloseTo(pose.bowl_position_m[1] + .0225, 9);
    }
    const end = layer.observe();
    expect(end.docking_verified).toBe(true); expect(end.fork_clearance_m).toBeCloseTo(.01, 9);
    const floor = f.process.hardware.receiverFloor, box = new Box3().setFromObject(floor);
    expect(box.min.y).toBeCloseTo(.90000000447035, 7);
    const before = pool.matrixWorld.clone(); f.process.apply(f.received, true); expect(pool.matrixWorld.equals(before)).toBe(true);
    layer.prepare(false); expect(pool.matrixWorld.equals(before)).toBe(true);
    layer.reset(); expect(pool.parent).toBe(parent); expect(pool.matrixWorld.equals(startMatrix)).toBe(true);
    for (const pin of pins) expect(pin.mesh.matrixWorld.equals(pin.matrix)).toBe(true);
  } finally { layer.dispose(); f.process.dispose(); }
});

it('binds actual cradle footprint triangles and rejects partial, stale and changed geometry', async () => {
  const f = await firstLadleLfTestFixture(), layer = createFirstLadleLfScene(f.process, f.received, f.lf, f.world); f.world.add(layer.group);
  try {
    expect(layer.receipt.dock_contacts).toHaveLength(4);
    for (const contact of layer.receipt.dock_contacts) {
      expect(contact.samples).toHaveLength(9);
      expect(contact.residual_m).toBeLessThanOrEqual(1e-6);
      for (const sample of contact.samples) {
        const target = f.lf.getObjectByProperty('uuid', contact.source_mesh_uuid);
        if (!(target instanceof Mesh)) throw new Error('Native cradle mesh required');
        const hit = new Raycaster(new Vector3(...sample.point_m).add(new Vector3(0, .02, 0)), new Vector3(0, -1, 0), 0, .03).intersectObject(target)[0];
        expect(hit?.faceIndex).toBe(sample.triangle); expect(hit?.point.y).toBeCloseTo(sample.point_m[1] ?? NaN, 8);
      }
    }
    for (const bad of [
      { ...f.received, epoch: f.received.epoch + 1 }, { ...f.received, stage: 'draining' as const }, { ...f.received, gateOpen: true },
    ]) expect(firstLadleLfAdmissionReady({ ready: true, receipt: layer.receipt, bofReceipt: f.process.receipt, bofState: bad })).toBe(false);
    const contact = layer.receipt.dock_contacts[0]; if (!contact) throw new Error('Actual contact required');
    const sample = contact.samples[0]; if (!sample) throw new Error('Actual contact sample required');
    for (const invalid of [
      { ...contact, residual_m: -1 }, { ...contact, samples: [{ ...sample, triangle: -1 }, ...contact.samples.slice(1)] },
      { ...contact, samples: [{ ...sample, point_m: [NaN, .8, 9] }, ...contact.samples.slice(1)] },
      { ...contact, samples: [{ ...sample, normal: [0, -1, 0] }, ...contact.samples.slice(1)] },
    ]) expect(firstLadleLfAdmissionReady({ ready: true, receipt: { ...layer.receipt, dock_contacts: [invalid, ...layer.receipt.dock_contacts.slice(1)] }, bofReceipt: f.process.receipt, bofState: f.received })).toBe(false);
    const state = startFirstLadleLf(initialFirstLadleLfState(firstLadleLfBindingKey(layer.receipt)), true);
    layer.apply(state, true);
    f.process.receiverPool.scale.y *= 2;
    expect(() => layer.apply(state, true)).toThrow('8mL');
  } finally { layer.dispose(); f.process.dispose(); }
});

it('rejects a carrier body that penetrates its own supporting mechanism during the continuous motion', async () => {
  const f = await firstLadleLfTestFixture(), layer = createFirstLadleLfScene(f.process, f.received, f.lf, f.world); f.world.add(layer.group);
  try {
    expect(validateFirstLadleLfSelfSweeps(layer.hardware, f.process.hardware.bowlMeshes).checked_pairs).toBeGreaterThan(100);
    const body = layer.hardware.cart.getObjectByName('firstLadleLf:body'); if (!(body instanceof Mesh)) throw new Error('Actual carrier body required');
    body.position.y = .29;
    expect(() => validateFirstLadleLfSelfSweeps(layer.hardware, f.process.hardware.bowlMeshes)).toThrow('자체');
  } finally { layer.dispose(); f.process.dispose(); }
});
