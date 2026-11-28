// @vitest-environment node
import { Box3, Group, Mesh, Raycaster, Triangle, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { advanceTorpedoBof, departTorpedoBof, sampleTorpedoBof, setTorpedoBofGate } from './torpedoBofState';
import { TORPEDO_BOF_ROUTE } from './torpedoBofMotion';
import { torpedoBofTestFixture as fixture } from './torpedoBofTestFixture';

function bounds(world: Group, name: string) {
  const object = world.getObjectByName(name);
  if (!object) throw new RangeError(`Missing actual solid ${name}`);
  return new Box3().setFromObject(object);
}
function overlaps(a: Box3, b: Box3) {
  return a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y && a.min.z < b.max.z && b.min.z < a.max.z;
}
function triangles(root: Group) {
  const result: { name: string; triangle: Triangle }[] = [];
  root.traverse(object => {
    if (!(object instanceof Mesh)) return;
    const positions = object.geometry.getAttribute('position'), indices = object.geometry.index;
    for (let i = 0; i < (indices?.count ?? positions.count); i += 3) {
      const vertices = [0, 1, 2].map(offset => new Vector3().fromBufferAttribute(positions, indices ? indices.getX(i + offset) : i + offset).applyMatrix4(object.matrixWorld));
      const [a, b, c] = vertices;
      if (a && b && c) result.push({ name: object.name, triangle: new Triangle(a, b, c) });
    }
  });
  return result;
}
function phaseTime(id: typeof TORPEDO_BOF_ROUTE[number]['id'], fraction: number) {
  let time = 0;
  for (const row of TORPEDO_BOF_ROUTE) { if (row.id === id) return time + row.duration_s * fraction; time += row.duration_s; }
  throw new RangeError(`Missing phase ${id}`);
}

it('keeps finite apertures through floor and chassis, blocks a closed gate and clears the actual original BOF path when open', async () => {
  const f = await fixture(), dock = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 100);
  f.apply(dock);
  const solids: Mesh[] = [];
  for (const root of [f.tapping.car, f.transport.group]) root.traverse(object => { if (object instanceof Mesh && !object.name.startsWith('sameTracer')) solids.push(object); });
  for (const dx of [-.003, 0, .003]) for (const dz of [-.003, 0, .003]) {
    const ray = new Raycaster(new Vector3(178.3 + dx, 5.21, 9.6 + dz), new Vector3(0, -1, 0), 0, 4.2);
    expect(ray.intersectObjects(solids, false)[0]?.object.name).toBe('bottomDischargeSlideGate');
  }
  f.apply(setTorpedoBofGate(dock, true, true));
  for (const dx of [-.003, 0, .003]) for (const dz of [-.003, 0, .003]) {
    const ray = new Raycaster(new Vector3(178.3 + dx, 5.21, 9.6 + dz), new Vector3(0, -1, 0), 0, 4.2);
    expect(ray.intersectObjects(solids, false)).toEqual([]);
    const hit = ray.intersectObject(f.bof, true)[0];
    expect(['refractory_vessel', 'refractory_lining']).toContain(hit?.object.name); expect(hit?.point.y).toBeCloseTo(1.149999976, 7);
  }
});

it('carries the same receiver and actual pool together, keeps BF runner fixed and conserves all mesh volumes through discharge and empty return', async () => {
  const f = await fixture(), carId = f.tapping.car.uuid, poolId = f.tapping.received.uuid, runner = f.tapping.group.getObjectByName('descendingRunnerFloor2');
  if (!runner) throw new RangeError('Actual BF runner required');
  const runnerMatrix = runner.matrixWorld.toArray();
  let state = departTorpedoBof(f.ready, f.admission);
  for (let index = 0; index < 100; index++) {
    state = advanceTorpedoBof(state, .5);
    if (state.stage === 'docked') state = setTorpedoBofGate(state, true, true);
    const actual = f.apply(state), expected = sampleTorpedoBof(state, 1);
    expect(actual.car_uuid).toBe(carId); expect(actual.same_received_mesh_uuid).toBe(poolId);
    expect(f.tapping.received.parent).toBe(f.tapping.car); expect(runner.matrixWorld.toArray()).toEqual(runnerMatrix);
    expect(actual.car_quaternion_xyzw).toEqual([0, 0, 0, 1]);
    for (const key of ['car', 'transfer', 'bof'] as const) expect(actual.material_volumes_m3[key]).toBeCloseTo(expected.quantities[key] * .02 ** 3, 13);
    expect(Object.values(actual.material_volumes_m3).reduce((sum, volume) => sum + volume, 0)).toBeCloseTo(.02 ** 3, 13);
    if (expected.quantities.car > 0 && actual.material.car_pool.visible) expect(actual.material.car_pool.position_m[0]).toBeCloseTo(expected.position.x - .25, 8);
  }
  state = advanceTorpedoBof(state, 1000);
  const returned = f.apply(state);
  expect(state.stage).toBe('returned'); expect(returned.quantities).toEqual({ car: 0, transfer: 0, bof: 1 });
  expect(returned.car_position_m[0]).toBe(118.25); expect(returned.car_position_m[2]).toBe(10.11);
  expect(returned.original_bof.preserved).toBe(true); expect(returned.original_bof.tilt_quaternion).toEqual([0, 0, 0, 1]);
});

it('places new low supports outside original foundations and upper feet on real upward foundation triangles', async () => {
  const f = await fixture(); f.apply(f.ready);
  const bfFoundation = new Box3().setFromObject(f.tapping.foundation), bof = f.bof.getObjectByName('foundation');
  if (!bof) throw new RangeError('Actual BOF foundation required');
  const bofFoundation = new Box3().setFromObject(bof);
  for (const name of ['sameMovableRailPlatform', 'lowCrossSlideBase', 'liftMastFoot:-1', 'liftMastFoot:1']) {
    const object = f.transport.group.getObjectByName(name);
    if (!object) throw new RangeError(`Missing support ${name}`);
    expect(new Box3().setFromObject(object).max.x).toBeLessThan(bofFoundation.min.x);
  }
  for (const object of f.transport.group.children.filter(child => child.name.startsWith('lowTravelRailGirder'))) {
    expect(new Box3().setFromObject(object).min.x).toBeGreaterThanOrEqual(bfFoundation.max.x - 1e-6);
  }
  const foot = f.transport.group.getObjectByName('upperColumnFoot:179.15');
  if (!foot) throw new RangeError('Upper supported foot required');
  const bounds = new Box3().setFromObject(foot);
  for (const dx of [-.19, .19]) for (const dz of [-.19, .19]) {
    const hit = new Raycaster(new Vector3(179.15 + dx, 1, 8 + dz), new Vector3(0, -1, 0), 0, 2).intersectObject(bof, true)[0];
    expect(bounds.min.y).toBeCloseTo(hit?.point.y ?? NaN, 7);
  }
});

it('slides the finite gate below the sleeve walls without solid intersection throughout its full stroke', async () => {
  const f = await fixture(), dock = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 100);
  f.apply(dock);
  const gate = f.transport.hardware.gate, start = gate.position.z;
  f.apply(setTorpedoBofGate(dock, true, true)); const end = gate.position.z;
  f.apply(dock);
  const sleeves = f.transport.hardware.modification.children.filter(object => object.name.startsWith('drainSleeve'));
  expect(sleeves).toHaveLength(4);
  for (let step = 0; step <= 20; step++) {
    gate.position.z = start + (end - start) * step / 20; gate.updateWorldMatrix(true, false);
    const gateBounds = new Box3().setFromObject(gate);
    for (const sleeve of sleeves) {
      const intersection = new Box3().setFromObject(sleeve).intersect(gateBounds).getSize(new Vector3());
      expect(intersection.x * intersection.y * intersection.z, `${sleeve.name} at stroke ${step}/20`).toBeLessThanOrEqual(1e-18);
    }
  }
});

it('clears the actual original lance triangles with the finite upper arms and newly carried lock supports', async () => {
  const f = await fixture(), native = triangles(f.bof), departure = departTorpedoBof(f.ready, f.admission);
  const moving: Mesh[] = [], carriage = f.transport.group.getObjectByName('supportedUpperBeamCarriage');
  if (!carriage) throw new RangeError('Actual upper carriage required');
  for (const root of [f.transport.hardware.platform, carriage, f.transport.hardware.modification]) root.traverse(object => { if (object instanceof Mesh) moving.push(object); });
  const fractions = [...Array.from({ length: 81 }, (_, i) => i / 80), .0128, .4210493728001893, .5874493728001926];
  for (const fraction of fractions) {
    f.apply(advanceTorpedoBof(departure, phaseTime('upper-travel', fraction)));
    for (const object of moving) {
      const box = new Box3().setFromObject(object);
      const hit = native.find(face => box.intersectsTriangle(face.triangle));
      expect(hit?.name, `${object.name} at upper ${fraction}`).toBeUndefined();
    }
  }
  for (const side of [-1, 1]) {
    expect(bounds(f.world, `upperCantilever:${side}`).max.z).toBeCloseTo(9.645, 12);
  }
});

it('keeps both low slide shoes and their connectors clear of the girders without a rail gap', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission);
  for (let i = 0; i <= 40; i++) {
    f.apply(advanceTorpedoBof(departure, phaseTime('side-slide', i / 40)));
    for (const side of [-1, 1]) for (const shoe of ['liftGuideShoe', 'liftShoeConnector']) for (const z of [9.97, 10.25]) {
      expect(overlaps(bounds(f.world, `${shoe}:${side}`), bounds(f.world, `lowTravelRailGirder:${z}`))).toBe(false);
    }
  }
  for (const z of [9.97, 10.25]) {
    expect(bounds(f.world, `lowTravelRail:${z}`).max.x).toBe(171.7);
    expect(bounds(f.world, `lowTravelRailGirder:${z}`).max.x).toBeCloseTo(171.6, 12);
    const pier = bounds(f.world, `railEndBearingPier:${z}`), girder = bounds(f.world, `lowTravelRailGirder:${z}`);
    expect(pier.max.y).toBeCloseTo(girder.min.y, 12); expect(pier.max.x).toBeLessThanOrEqual(girder.max.x);
  }
});

it('moves wheel locks horizontally on finite bearing tables without crossing a rail or stringer', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission);
  for (let i = 0; i <= 40; i++) {
    f.apply(advanceTorpedoBof(departure, 20.5 + .5 * i / 40));
    for (const side of [-1, 1]) {
      const lock = bounds(f.world, `platformWheelLock:${side}`), table = bounds(f.world, `wheelLockBearingTable:${side}`);
      expect(lock.min.y).toBeCloseTo(table.max.y, 12);
      expect(Math.min(lock.max.z, table.max.z) - Math.max(lock.min.z, table.min.z)).toBeGreaterThan(.0099);
      expect((lock.min.z + lock.max.z) / 2).toBeCloseTo(10.11 - .4 + .4 * i / 40, 12);
      for (const otherSide of [-1, 1]) for (const solid of ['platformRail', 'platformStringer']) {
        expect(overlaps(lock, bounds(f.world, `${solid}:${otherSide}`))).toBe(false);
      }
    }
  }
});

it('hands lift support to fully deployed arms before retracting guides and clears every fixed lift solid on departure', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission);
  for (let i = 0; i <= 40; i++) {
    f.apply(advanceTorpedoBof(departure, 31.5 + .5 * i / 40));
    for (const side of [-1, 1]) {
      const arm = bounds(f.world, `upperCantilever:${side}`), shoe = bounds(f.world, `lowerCrossSlideShoe:${side}`);
      expect(arm.max.y).toBeCloseTo(shoe.min.y, 12);
      expect(arm.min.z).toBeLessThan(shoe.min.z); expect(arm.max.z).toBeGreaterThan(shoe.max.z);
    }
  }
  const fixed = f.transport.group.children.filter(object => /^(liftMast|liftGuideFace|liftRam)/.test(object.name));
  for (let i = 1; i <= 80; i++) {
    f.apply(advanceTorpedoBof(departure, phaseTime('upper-travel', i / 80)));
    for (const part of f.transport.hardware.platform.children) for (const obstacle of fixed) {
      expect(overlaps(new Box3().setFromObject(part), new Box3().setFromObject(obstacle)), `${part.name}/${obstacle.name}`).toBe(false);
    }
  }
});

it('deploys arms past a separated bridge and carries the slide shoes around the actual drive passage', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission);
  for (let i = 0; i <= 40; i++) {
    f.apply(advanceTorpedoBof(departure, phaseTime('upper-engage', i / 40)));
    for (const side of [-1, 1]) expect(overlaps(bounds(f.world, `upperCantilever:${side}`), bounds(f.world, 'upperCrossSlideBridge'))).toBe(false);
    f.apply(advanceTorpedoBof(departure, phaseTime('upper-travel', i / 40)));
    for (const side of [-1, 1]) expect(overlaps(bounds(f.world, `upperSlideShoe:8.8:${side}`), bounds(f.world, 'upperLongitudinalDrive'))).toBe(false);
  }
});
