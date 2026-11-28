// @vitest-environment node
import { Box3, DoubleSide, Mesh, MeshStandardMaterial, Raycaster, Triangle, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { torpedoBofTestFixture } from './torpedoBofTestFixture';
import { advanceTorpedoBof, departTorpedoBof, setTorpedoBofGate } from './torpedoBofState';
import { createBofProcessScene } from './bofProcessScene';
import { advanceBofProcess, initialBofProcessState, pauseBofProcess, sampleBofProcess, setBofProcessGate, startBofProcess } from './bofProcessState';
import { bofProcessBindingKey } from './bofProcessBinding';

async function fixture() {
  const f = await torpedoBofTestFixture(), docked = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 100);
  const returned = advanceTorpedoBof(setTorpedoBofGate(docked, true, true), 100); f.apply(returned);
  const process = createBofProcessScene(f.transport, returned), state = initialBofProcessState(bofProcessBindingKey(process.receipt));
  f.world.add(process.group);
  return { ...f, returned, process, state };
}

it('shows the optical liquid backface while restoring and preserving original source materials', async () => {
  const f = await fixture(), pool = f.transport.bofPool, original = pool.material;
  let disposed = false, originalDisposed = false;
  for (const material of Array.isArray(original) ? original : [original]) material.addEventListener('dispose', () => { originalDisposed = true; });
  try {
    f.process.apply(f.state, true);
    const liquid = pool.material; if (!(liquid instanceof MeshStandardMaterial)) throw new Error('Local optical liquid required');
    liquid.addEventListener('dispose', () => { disposed = true; });
    expect(liquid).not.toBe(original); expect(liquid.side).toBe(DoubleSide);
    const hot = liquid.color.getHex();
    f.process.apply(advanceBofProcess(startBofProcess(f.state, true), 6), true);
    expect(liquid.color.getHex()).not.toBe(hot);
    const center = new Box3().setFromObject(pool).getCenter(new Vector3());
    expect(new Raycaster(center, new Vector3(0, 0, -1), 0, .05).intersectObject(pool, false).length).toBeGreaterThan(0);
    f.process.prepare(false); expect(pool.material).toBe(original); expect(f.process.observe().original_preserved).toBe(true);
    f.process.apply(f.state, true); expect(pool.material).toBe(liquid);
  } finally { f.process.dispose(); }
  expect(pool.material).toBe(original); expect(disposed).toBe(true); expect(originalDisposed).toBe(false);
});

it('cuts real shell and lining triangles, blocks the closed inlet and opens a finite vertical path', async () => {
  const f = await fixture();
  try {
    f.process.apply(f.state, true);
    const solids: Mesh[] = [];
    f.bof.traverseVisible(object => { if (object instanceof Mesh) solids.push(object); });
    f.process.group.traverseVisible(object => { if (object instanceof Mesh && !object.name.startsWith('sameTracer')) solids.push(object); });
    for (const dx of [-.0035, 0, .0035]) for (const dz of [-.0035, 0, .0035]) {
      const ray = new Raycaster(new Vector3(178.3 + dx, 1.16, 9.6 + dz), new Vector3(0, -1, 0), 0, .66);
      expect(ray.intersectObjects(solids, false)[0]?.object.name).toBe('bofProcessInletGate');
    }
    f.process.hardware.applyGate(1);
    for (const dx of [-.0035, 0, .0035]) for (const dz of [-.0035, 0, .0035]) {
      const ray = new Raycaster(new Vector3(178.3 + dx, 1.16, 9.6 + dz), new Vector3(0, -1, 0), 0, .659);
      expect(ray.intersectObjects(solids, false)).toEqual([]);
    }
    const o = f.process.observe();
    expect(o.derived.every(row => row.cut_source_triangle_ids.length > 0)).toBe(true);
    expect(o.original_preserved).toBe(true);
  } finally { f.process.dispose(); }
});

it('keeps the gate and constant drive shaft inside the finite slot throughout the full stroke', async () => {
  const f = await fixture();
  try {
    f.process.apply(f.state, true);
    const h = f.process.hardware;
    for (let index = 0; index <= 20; index++) {
      h.applyGate(index / 20); f.world.updateMatrixWorld(true);
      const gate = new Box3().setFromObject(h.gate), slot = h.slot;
      expect(slot.containsBox(gate)).toBe(true);
      expect(gate.max.y).toBeCloseTo(h.floorY, 10);
      for (const guide of h.guides) {
        const b = new Box3().setFromObject(guide), intersection = gate.clone().intersect(b);
        expect(intersection.isEmpty() || Math.min(...intersection.getSize(new Vector3()).toArray()) < 1e-9).toBe(true);
      }
    }
  } finally { f.process.dispose(); }
});

it('renders exactly eight milliliters across the same BOF mesh, partial bore slug and first ladle with no transport overwrite', async () => {
  const f = await fixture();
  try {
    const before = f.transport.observe().material.bof, pool = f.transport.bofPool;
    let state = setBofProcessGate(advanceBofProcess(startBofProcess(f.state, true), 6), true, true);
    for (let index = 0; index < 110; index++) {
      state = advanceBofProcess(state, .1); f.process.prepare(true); f.apply(f.returned); f.process.apply(state, true);
      const o = f.process.observe(), q = sampleBofProcess(state).quantities;
      expect(o.pool.mesh_uuid).toBe(before.mesh_uuid); expect(o.pool.geometry_uuid).toBe(before.geometry_uuid); expect(o.pool.parent_uuid).toBe(before.parent_uuid);
      expect(o.material_volumes_m3.bof).toBeCloseTo(q.bof * 8e-6, 13);
      expect(o.material_volumes_m3.transit).toBeCloseTo(q.transit * 8e-6, 13);
      expect(o.material_volumes_m3.ladle).toBeCloseTo(q.ladle * 8e-6, 13);
      expect(Object.values(o.material_volumes_m3).reduce((sum, volume) => sum + volume, 0)).toBeCloseTo(8e-6, 13);
      expect(o.flow.every(row => row.scale_m[0] < .008 && row.scale_m[2] < .008)).toBe(true);
    }
    expect(pool.visible).toBe(false); expect(f.process.observe().lf_physical_handoff).toBe('PENDING');
    f.process.apply(state, false);
    expect(f.process.observe().original_preserved).toBe(true);
    const shell = f.bof.getObjectByName('refractory_vessel'); expect(shell?.visible).toBe(true);
  } finally { f.process.dispose(); }
});

it('places every finite foot on actual upward foundation triangles and the received pool on its actual floor', async () => {
  const f = await fixture();
  try {
    const done = advanceBofProcess(setBofProcessGate(advanceBofProcess(startBofProcess(f.state, true), 6), true, true), 100);
    f.process.apply(done, true); const o = f.process.observe();
    expect(o.foot_contacts).toHaveLength(4);
    for (const foot of o.foot_contacts) {
      expect(foot.samples).toHaveLength(9);
      expect(foot.residual_m).toBeLessThan(1e-6);
      expect(foot.samples.every(sample => sample.normal[1] !== undefined && sample.normal[1] > .99)).toBe(true);
    }
    expect(o.receiver_pool.position_m[1] - o.receiver_pool.scale_m[1] / 2).toBeCloseTo(o.receiver_floor.point_m[1], 10);
    expect(o.receiver_pool.position_m[1] + o.receiver_pool.scale_m[1] / 2).toBeLessThan(.58);
  } finally { f.process.dispose(); }
});

it('refuses a replaced pool geometry or source shell after the receipt was bound', async () => {
  const f = await fixture();
  try {
    const pool = f.transport.bofPool, original = pool.geometry;
    pool.geometry = original.clone();
    expect(() => f.process.apply(f.state, true)).toThrow('바인딩 변경');
    pool.geometry.dispose(); pool.geometry = original;
    const shell = f.bof.getObjectByName('refractory_vessel'); if (!(shell instanceof Mesh)) throw new Error('Actual source shell required');
    const source = shell.geometry; shell.geometry = source.clone();
    expect(() => f.process.apply(f.state, true)).toThrow('바인딩 변경');
    shell.geometry.dispose(); shell.geometry = source;
  } finally { f.process.dispose(); }
});

it('waits for the finite inlet tail before physical close and freezes actual meshes during a pause', async () => {
  const f = await fixture();
  try {
    const opened = setBofProcessGate(advanceBofProcess(startBofProcess(f.state, true), 6), true, true);
    const flowing = advanceBofProcess(opened, .4), paused = pauseBofProcess(flowing);
    f.process.apply(paused, true); const before = f.process.observe();
    f.process.apply(setBofProcessGate(paused, false, true), true); const after = f.process.observe();
    expect(after.gate.world_matrix).toEqual(before.gate.world_matrix); expect(after.flow).toEqual(before.flow);
    const closed = setBofProcessGate(startBofProcess(paused, true), false, true);
    f.process.apply(closed, true); expect(f.process.observe().gate.closing_clearance).toBe(true);
    f.process.apply(advanceBofProcess(closed, .006), true); const o = f.process.observe(), gateBottom = new Box3().setFromObject(f.process.hardware.gate).min.y;
    expect(o.gate.actual_open).toBe(false);
    expect(o.flow.every(row => row.position_m[1] + row.scale_m[1] / 2 <= gateBottom + 1e-9)).toBe(true);
    expect(o.material_volumes_m3.transit).toBeCloseTo(.05 * 8e-6, 13);
  } finally { f.process.dispose(); }
});

it('supports the entire closed BOF pool at its original floor instead of leaking into the gate travel slot', async () => {
  const f = await fixture();
  try {
    f.process.apply(f.state, true); const solids: Mesh[] = [];
    f.bof.traverseVisible(object => { if (object instanceof Mesh) solids.push(object); });
    f.process.group.traverseVisible(object => { if (object instanceof Mesh && object.userData.origin === 'NEW_DESIGN') solids.push(object); });
    for (const dx of [-.019, -.015, -.005, 0, .005, .015, .019]) for (const dz of [-.019, -.0075, 0, .0075, .019]) {
      const hit = new Raycaster(new Vector3(178.3 + dx, 1.16, 9.6 + dz), new Vector3(0, -1, 0), 0, .02).intersectObjects(solids, false)[0];
      expect(hit?.point.y).toBeCloseTo(1.149999976158142, 7);
    }
  } finally { f.process.dispose(); }
});

it('connects actual finite fluid to the BOF pool through the three millimeter plate passage', async () => {
  const f = await fixture();
  try {
    const opened = setBofProcessGate(advanceBofProcess(startBofProcess(f.state, true), 6), true, true);
    for (const time of [.001, .010, .1, 1, 4, 7.999]) {
      f.process.apply(advanceBofProcess(opened, time), true); const o = f.process.observe();
      const top = Math.max(...o.flow.map(row => row.position_m[1] + row.scale_m[1] / 2));
      expect(top).toBeCloseTo(1.149999976158142, 10);
      expect(Object.values(o.material_volumes_m3).reduce((sum, value) => sum + value, 0)).toBeCloseTo(8e-6, 13);
    }
  } finally { f.process.dispose(); }
});

it('accounts for the plate passage and clears actual gate triangles before close, including pause reopen and reset', async () => {
  const f = await fixture();
  try {
    const opened = setBofProcessGate(advanceBofProcess(startBofProcess(f.state, true), 6), true, true), release = advanceBofProcess(opened, .4), closed = setBofProcessGate(release, false, true);
    const snapshots = [advanceBofProcess(opened, .001), advanceBofProcess(opened, .010), ...[0, .001, .003, .006, .010].map(delta => advanceBofProcess(closed, delta)), advanceBofProcess(opened, 8), advanceBofProcess(opened, 8.003), advanceBofProcess(opened, 8.006)];
    for (const state of snapshots) {
      f.process.apply(state, true); const o = f.process.observe(), gate = f.process.hardware.gate, position = gate.geometry.getAttribute('position'), index = gate.geometry.index;
      expect(o.transit_partition_m3.gate_passage + o.transit_partition_m3.below_plate).toBeCloseTo(o.material_volumes_m3.transit, 13);
      expect(o.transit_partition_m3.gate_passage).toBeCloseTo(o.gate.passage_quantity * 8e-6, 13);
      expect(o.gate.stroke_m).toBeCloseTo(o.gate.actual_open ? .030 : 0, 9);
      const collisions: string[] = [];
      for (const row of o.flow) {
        const mesh = f.world.getObjectByProperty('uuid', row.mesh_uuid); if (!mesh) throw new Error('Actual fluid mesh required');
        const interior = new Box3().setFromObject(mesh).expandByScalar(-1e-10);
        for (let offset = 0; offset < (index?.count ?? position.count); offset += 3) {
          const [a, b, c] = [0, 1, 2].map(delta => new Vector3().fromBufferAttribute(position, index ? index.getX(offset + delta) : offset + delta).applyMatrix4(gate.matrixWorld));
          if (a && b && c && interior.intersectsTriangle(new Triangle(a, b, c))) collisions.push(`${row.mesh_uuid}:${offset / 3}`);
        }
      }
      expect(collisions).toEqual([]);
      expect(Object.values(o.material_volumes_m3).reduce((sum, value) => sum + value, 0)).toBeCloseTo(8e-6, 13);
    }
    const tail = pauseBofProcess(advanceBofProcess(closed, .003));
    f.process.apply(tail, true); const before = f.process.observe();
    f.process.apply(advanceBofProcess(setBofProcessGate(tail, true, true), 10), true); const after = f.process.observe();
    expect(after.gate.world_matrix).toEqual(before.gate.world_matrix); expect(after.flow).toEqual(before.flow);
    const reopened = setBofProcessGate(startBofProcess(tail, true), true, true);
    f.process.apply(advanceBofProcess(reopened, .001), true); expect(f.process.observe().gate.requested_open).toBe(true);
    f.process.apply(initialBofProcessState(f.state.bindingKey, 1), true); const reset = f.process.observe();
    expect(reset.gate.actual_open).toBe(false); expect(reset.flow).toEqual([]); expect(reset.pool.mesh_uuid).toBe(before.pool.mesh_uuid);
  } finally { f.process.dispose(); }
});

it('lands on the rising receiver surface without positive liquid overlap or a gap at arrival', async () => {
  const f = await fixture();
  try {
    const opened = setBofProcessGate(advanceBofProcess(startBofProcess(f.state, true), 6), true, true);
    const closed = setBofProcessGate(advanceBofProcess(opened, 2), false, true), drained = advanceBofProcess(closed, 1.2), reopened = setBofProcessGate(drained, true, true);
    const cases = [
      ...[1.2, 1.200001, 2, 4, 7.999, 8, 8.001, 8.003, 8.006, 8.01, 8.5, 9.199999].map(time => ({ state: advanceBofProcess(opened, time), contact: true })),
      ...[0, .001, .003, .006, .010, .5, 1.199999].map(time => ({ state: advanceBofProcess(closed, time), contact: true })),
      { state: drained, contact: false }, { state: reopened, contact: false }, { state: advanceBofProcess(reopened, .001), contact: false },
      { state: advanceBofProcess(reopened, 1.2), contact: true }, { state: advanceBofProcess(reopened, 1.201), contact: true },
      { state: advanceBofProcess(opened, 9.2), contact: false },
    ];
    const identity = f.process.receipt;
    for (const { state, contact } of cases) {
      f.process.apply(state, true); const o = f.process.observe();
      const receiver = f.world.getObjectByName('sameTracerFirstLadlePool'); if (!(receiver instanceof Mesh)) throw new Error('Actual receiving pool required');
      const receivedBounds = new Box3().setFromObject(receiver), flowBounds = o.flow.map(row => {
        const mesh = f.world.getObjectByProperty('uuid', row.mesh_uuid); if (!(mesh instanceof Mesh)) throw new Error('Actual flow required');
        return new Box3().setFromObject(mesh);
      });
      const all = [new Box3().setFromObject(f.transport.bofPool), ...flowBounds, ...(receiver.visible ? [receivedBounds] : [])];
      let overlap = 0;
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j]; if (!a || !b) continue;
        const size = a.clone().intersect(b).getSize(new Vector3()); overlap += size.x * size.y * size.z;
      }
      expect(overlap).toBeLessThan(1e-16);
      if (contact) expect(Math.min(...flowBounds.map(box => box.min.y))).toBeCloseTo(receivedBounds.max.y, 10);
      expect(Object.values(o.material_volumes_m3).reduce((sum, value) => sum + value, 0)).toBeCloseTo(8e-6, 13);
      expect(o.pool.mesh_uuid).toBe(identity.pool_uuid); expect(o.pool.geometry_uuid).toBe(identity.pool_geometry_uuid); expect(o.pool.parent_uuid).toBe(identity.pool_parent_uuid);
      expect(o.gate.passage_s).toBeCloseTo(1.2 * .003 / (1.149999976158142 - .5), 14);
    }
  } finally { f.process.dispose(); }
});
