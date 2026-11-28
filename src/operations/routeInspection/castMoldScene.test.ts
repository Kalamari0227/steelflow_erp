import { Box3, BoxGeometry, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { castMoldFixture } from './castMoldTestFixture';
import { createCastMoldScene } from './castMoldScene';
import { castMoldBindingKey } from './castMoldBinding';
import { advanceCastMold, confirmCastMold, initialCastMoldState, startCastMold } from './castMoldState';
import { advanceLfTundish, initialLfTundishState, startLfTundish } from './lfTundishState';

it('feeds the original same UUID patch over supported floor and through an actual open bore into a native-backed mold collector', async () => {
  const f = await castMoldFixture(), layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(layer.group, layer.comparison);
  try {
    const uuid = f.transfer.receiver.uuid, geometry = f.transfer.receiver.geometry.uuid, running = startCastMold(initialCastMoldState(castMoldBindingKey(layer.receipt), 9), true);
    const rods = [layer.hardware.drive, ...layer.hardware.jawRods], moving = new Set([...rods, layer.hardware.piston, ...layer.hardware.jaws]), fixed = layer.hardware.parts.filter(mesh => !moving.has(mesh));
    const previousRodBounds = new Map<Mesh, Box3>(), fixedMatrices = new Map(fixed.map(mesh => [mesh, mesh.matrixWorld.clone()]));
    for (const time of [0, 1, 2, 3, 5, 6.9, 7, 7.01, 7.1, 8, 11, 14.99, 15, 15.1, 15.5, 16, 18]) {
      const state = advanceCastMold(running, time), actual = layer.apply(state, true, 'section');
      expect(actual.total_mesh_volume_m3, `mesh total at ${time}`).toBeCloseTo(8e-6, 11);
      expect(actual.originals_preserved).toBe(true); expect(actual.collision_proof.valid).toBe(true);
      expect(actual.feed.support_valid).toBe(true); expect(actual.receiver.contact_valid).toBe(true);
      expect(actual.source.mesh_uuid).toBe(uuid); expect(actual.source.geometry_uuid).toBe(geometry);
      expect(actual.source_sample_uuid).toBe(f.transfer.observe().source_sample_uuid);
      const topFlow = actual.flow.nozzle.at(-1);
      if (actual.volumes.tundish > 0 && topFlow) {
        expect(Math.abs(actual.source.bounds_m.min.x - topFlow.bounds_m.max.x)).toBeLessThan(1e-7);
        expect(Math.min(actual.source.bounds_m.max.y, topFlow.bounds_m.max.y) - Math.max(actual.source.bounds_m.min.y, topFlow.bounds_m.min.y)).toBeGreaterThan(0);
      }
      for (const rod of rods) {
        const bounds = new Box3().setFromObject(rod, true), sweep = bounds.clone().union(previousRodBounds.get(rod) ?? bounds).expandByScalar(-1e-7);
        for (const part of fixed) expect(sweep.intersectsBox(new Box3().setFromObject(part, true)), `${rod.name} full stroke clears ${part.name} through ${time}`).toBe(false);
        previousRodBounds.set(rod, bounds);
      }
      for (const part of fixed) expect(part.matrixWorld.equals(fixedMatrices.get(part) ?? part.matrixWorld)).toBe(true);
      for (const anchor of fixed.filter(mesh => mesh.name.includes('HousingBottom') || mesh.name.includes('feederRailFoot'))) {
        const bounds = new Box3().setFromObject(anchor, true);
        if (anchor.name.includes('feederRailFoot')) {
          const point = bounds.getCenter(new Vector3()); point.y = bounds.max.y - .001;
          const railContact = new Raycaster(point, new Vector3(0, 1, 0), 0, .002).intersectObjects(fixed.filter(mesh => mesh !== anchor), false)[0];
          expect(Math.abs((railContact?.point.y ?? Infinity) - bounds.max.y), `${anchor.name} actual upper rail contact`).toBeLessThan(1e-7);
        }
        for (const u of [.05, .5, .95]) for (const v of [.05, .5, .95]) {
          const point = new Vector3(bounds.min.x + u * (bounds.max.x - bounds.min.x), bounds.min.y + .001, bounds.min.z + v * (bounds.max.z - bounds.min.z));
          const hit = new Raycaster(point, new Vector3(0, -1, 0), 0, .002).intersectObject(layer.source.floor)[0];
          expect(Math.abs((hit?.point.y ?? Infinity) - bounds.min.y), `${anchor.name} actual native floor anchor`).toBeLessThan(1e-7);
        }
      }
      expect(f.transfer.apply(f.receivedTundish, true).total_mesh_volume_m3).toBeCloseTo(8e-6, 11);
      expect(f.transfer.observe().volumes.tundish).toBeCloseTo(actual.volumes.tundish, 14);
      const custody = f.dock.observe().downstream_custody;
      expect(custody?.volumes_m3.mold).toBeCloseTo(actual.volumes.mold, 14);
      expect(Object.values(custody?.volumes_m3 ?? {}).reduce((sum, volume) => sum + volume, 0)).toBeCloseTo(8e-6, 14);
      expect(Object.values(f.layer.observe().quantities).reduce((sum, volume) => sum + volume, 0)).toBeCloseTo(1, 10);
    }
    const pending = advanceCastMold(running, 1000), observation = layer.apply(pending, true, 'receiver');
    expect(observation.receipt_verified).toBe(true); expect(observation.measured_volumes_m3).toEqual({ tundish: 0, nozzle: 0, air: 0, mold: expect.closeTo(8e-6, 12) });
    expect(layer.apply(confirmCastMold(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, received: true }), true, 'receiver').physical_handoff).toBe('RECEIVED_LOCAL_DESIGN');
    const origin = new Vector3(538.450000048, 6.1, 10), down = new Vector3(0, -1, 0);
    expect(new Raycaster(origin, down).intersectObject(layer.hardware.nozzle)).toHaveLength(0);
    layer.apply(pending, true, 'source'); expect(layer.source.sen.visible).toBe(true); expect(layer.group.visible).toBe(false); expect(layer.comparison.visible).toBe(true);
    expect(new Raycaster(origin, down).intersectObject(layer.source.sen)[0]?.point.y).toBeCloseTo(6.069999933, 7);
    layer.reset(); expect(f.transfer.receiver.uuid).toBe(uuid); expect(f.transfer.receiver.geometry.uuid).toBe(geometry); expect(f.transfer.observe().measured_volumes_m3.tundish).toBeCloseTo(8e-6, 12);
    expect(() => layer.apply(pending, true, 'follow')).toThrow(/오래된 epoch/);
  } finally { layer.dispose(); f.cleanup(); }
});

it('rejects a genuine thin obstacle on the actual fluid path and a changed original solid', async () => {
  const f = await castMoldFixture(), obstacle = new Mesh(new BoxGeometry(.006, .00008, .01), new MeshBasicMaterial()); obstacle.name = 'real-nozzle-path-obstacle'; obstacle.position.set(538.4695, 5.5, 10); f.world.add(obstacle); f.world.updateMatrixWorld(true);
  try {
    expect(() => createCastMoldScene(f.transfer, f.receivedTundish, f.world)).toThrow(/고정 간섭.*real-nozzle-path-obstacle/);
    obstacle.removeFromParent(); const layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(layer.group, layer.comparison);
    try { layer.source.walls[0]?.position.setX(-.001); expect(() => layer.apply(startCastMold(initialCastMoldState(castMoldBindingKey(layer.receipt), 9), true), true, 'follow')).toThrow(/원본|고정 형상/); }
    finally { layer.dispose(); }
  } finally { obstacle.geometry.dispose(); obstacle.material.dispose(); f.cleanup(); }
});

it.each([11, 18])('does not revive the old receiver when upstream reset precedes downstream disposal at %ss', async time => {
  const f = await castMoldFixture(), layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(layer.group, layer.comparison);
  try {
    layer.apply(advanceCastMold(startCastMold(initialCastMoldState(castMoldBindingKey(layer.receipt), 9), true), time), true, 'section');
    f.transfer.reset(); expect(f.transfer.receiver.visible).toBe(false);
    layer.dispose();
    expect(f.transfer.receiver.parent).toBe(f.transfer.group); expect(f.transfer.receiver.visible).toBe(false);
    expect(f.transfer.observe().measured_volumes_m3.tundish).toBe(0); expect(f.transfer.observe().total_mesh_volume_m3).toBeCloseTo(8e-6, 11);
    expect(Object.values(layer.observe().volumes).reduce((sum, value) => sum + value, 0)).toBe(0);
  } finally { layer.dispose(); f.cleanup(); }
});

it('preserves a new upstream receiver rendering when old downstream cleanup arrives late', async () => {
  const f = await castMoldFixture(), layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(layer.group, layer.comparison);
  try {
    const running = startCastMold(initialCastMoldState(castMoldBindingKey(layer.receipt), 9), true); layer.apply(advanceCastMold(running, 11), true, 'follow');
    f.transfer.reset();
    const replay = advanceLfTundish(startLfTundish(initialLfTundishState(f.receivedTundish.bindingKey, f.receivedTundish.epoch + 1), true), 48);
    f.transfer.apply(replay, true); const before = f.transfer.observe().receiver.pool;
    layer.dispose(); const after = f.transfer.observe().receiver.pool;
    expect(after.visible).toBe(true); expect(after.world_matrix).toEqual(before.world_matrix); expect(after.volume_m3).toBe(before.volume_m3);
    expect(f.transfer.receiver.parent).toBe(f.transfer.group); expect(() => layer.apply(advanceCastMold(running, 12), true, 'follow')).toThrow(/binding|소유권|epoch/);
  } finally { layer.dispose(); f.cleanup(); }
});

it('fits all forty nozzle outer top vertices to the actual exported native hole loop', async () => {
  const f = await castMoldFixture(), layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(layer.group, layer.comparison);
  try {
    const points = (mesh: Mesh) => { mesh.updateWorldMatrix(true, false); const attribute = mesh.geometry.getAttribute('position'), result: Vector3[] = [];
      for (let i = 0; i < attribute.count; i++) { const p = new Vector3().fromBufferAttribute(attribute, i).applyMatrix4(mesh.matrixWorld), radius = Math.hypot(p.x - 538.450000048, p.z - 10);
        if (Math.abs(p.y - 5.980000019) < 1e-7 && radius > .04 && radius < .06 && !result.some(v => v.distanceTo(p) < 1e-10)) result.push(p); }
      return result;
    };
    const native = points(layer.source.floor), local = points(layer.hardware.nozzle); expect(native).toHaveLength(40); expect(local).toHaveLength(40);
    expect(Math.max(...native.map(p => Math.min(...local.map(q => p.distanceTo(q)))))).toBeLessThanOrEqual(1e-7);
    expect(new Raycaster(new Vector3(538.450000048, 6.1, 10), new Vector3(0, -1, 0)).intersectObject(layer.hardware.nozzle)).toHaveLength(0);
  } finally { layer.dispose(); f.cleanup(); }
});
