// @vitest-environment node
import { Box3, BoxGeometry, Group, Mesh, Raycaster, Triangle, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { advanceTorpedoBof, departTorpedoBof, sampleTorpedoBof } from './torpedoBofState';
import { torpedoBofTestFixture as fixture } from './torpedoBofTestFixture';

function object(world: Group, name: string) {
  const result = world.getObjectByName(name);
  if (!result) throw new RangeError(`Missing actual part ${name}`);
  return result;
}
function bounds(world: Group, name: string) { return new Box3().setFromObject(object(world, name)); }
function triangles(mesh: Mesh) {
  const rows: Triangle[] = [], positions = mesh.geometry.getAttribute('position'), index = mesh.geometry.index;
  for (let i = 0; i < (index?.count ?? positions.count); i += 3) {
    const [a, b, c] = [0, 1, 2].map(offset => new Vector3().fromBufferAttribute(positions, index ? index.getX(i + offset) : i + offset).applyMatrix4(mesh.matrixWorld));
    if (a && b && c) rows.push(new Triangle(a, b, c));
  }
  return rows;
}
function overlap(a: Box3, b: Box3, axis: 'x' | 'y' | 'z') { return Math.min(a.max[axis], b.max[axis]) - Math.max(a.min[axis], b.min[axis]); }
function sweptOverlap(a: { start: Box3; end: Box3 }, b: { start: Box3; end: Box3 }) {
  let lo = 0, hi = 1;
  for (const axis of ['x', 'y', 'z'] as const) {
    for (const [start, end] of [[b.start.max[axis] - a.start.min[axis], b.end.max[axis] - a.end.min[axis]], [a.start.max[axis] - b.start.min[axis], a.end.max[axis] - b.end.min[axis]]] as const) {
      if (start <= 0 && end <= 0) return false;
      if (start <= 0) lo = Math.max(lo, -start / (end - start));
      if (end <= 0) hi = Math.min(hi, start / (start - end));
    }
  }
  return lo < hi;
}

it('retracts the upper rod behind actual car shell and floor triangles before lift and descent', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission), carSolids: Mesh[] = [];
  f.tapping.car.traverse(part => { if (part instanceof Mesh && !part.name.startsWith('sameTracer')) carSolids.push(part); });
  const times = [23 + 8 * .95111110382085, 23 + 8 * .9588477366255145, ...Array.from({ length: 65 }, (_, i) => 23 + 8 * i / 64), 31.25, 31.5, 34.5, 37.75, 38.5];
  for (const time of [...times, ...[...times].reverse()]) {
    f.apply(advanceTorpedoBof(departure, time));
    const rod = bounds(f.world, 'upperCrossSlideStem'), upperParts: Mesh[] = [];
    for (const root of [object(f.world, 'upperCrossSlideStem'), object(f.world, 'upperCrossSlideActuator')]) root.traverse(part => { if (part instanceof Mesh) upperParts.push(part); });
    for (const part of upperParts) {
      const box = new Box3().setFromObject(part), hit = carSolids.find(mesh => triangles(mesh).some(triangle => box.intersectsTriangle(triangle)));
      expect(hit?.name, `actual car/${part.name} at ${time}s`).toBeUndefined();
    }
    if (time <= 31) expect(rod.max.z).toBeLessThanOrEqual(9.20);
  }
});

it('keeps the constant upper rod guided in an open supported housing and connects its tip after engagement', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission);
  for (const time of [23, 30.99, 31, 31.125, 31.25, 31.375, 31.5, 32, 37, 37.375, 37.75, 38.125, 38.5]) {
    f.apply(advanceTorpedoBof(departure, time));
    const rod = bounds(f.world, 'upperCrossSlideStem');
    expect(rod.getSize(new Vector3()).z).toBeCloseTo(.34, 12);
    const body = object(f.world, 'upperCrossSlideActuator'), housing = new Box3().setFromObject(body), cap = bounds(f.world, 'upperCrossSlideActuatorBackCap');
    expect(rod.min.z - cap.max.z).toBeGreaterThan(.00499);
    expect(overlap(rod, housing, 'z')).toBeGreaterThan(.09999);
    expect(housing.min.y).toBeCloseTo(bounds(f.world, 'upperCrossSlideActuatorMount').max.y, 12);
    expect(housing.min.z - bounds(f.world, 'upperLongitudinalMotor').max.z).toBeGreaterThan(.02099);
    for (const dx of [-.0059, 0, .0059]) for (const dy of [-.0059, 0, .0059]) {
      const center = rod.getCenter(new Vector3());
      expect(new Raycaster(new Vector3(center.x + dx, center.y + dy, 9.201), new Vector3(0, 0, -1), 0, .341).intersectObject(body, true)).toHaveLength(0);
    }
    if (time >= 31.5) {
      const crossmember = bounds(f.world, 'platformCentralCrossmember');
      expect(rod.max.z).toBeCloseTo(crossmember.min.z, 12);
      expect(overlap(rod, crossmember, 'x')).toBeGreaterThan(.01199); expect(overlap(rod, crossmember, 'y')).toBeGreaterThan(.01199);
    }
  }
});

it('clears actual curved wheels while retaining motor and chassis bearing faces', async () => {
  const f = await fixture(); f.apply(f.ready);
  const mount = bounds(f.world, 'newAxleMotorMount'), wheels: Mesh[] = [];
  f.tapping.car.traverse(part => { if (part instanceof Mesh && part.name.startsWith('wheel:')) wheels.push(part); });
  for (const wheel of wheels) expect(triangles(wheel).some(triangle => mount.intersectsTriangle(triangle)), wheel.name).toBe(false);
  const outerWheelZ = Math.max(...wheels.map(wheel => new Box3().setFromObject(wheel).max.z));
  expect(mount.min.z - outerWheelZ).toBeGreaterThan(.0005);
  const motor = bounds(f.world, 'newPoweredAxleMotor');
  expect(mount.min.y).toBeCloseTo(motor.max.y, 12);
  expect(overlap(mount, motor, 'x') * overlap(mount, motor, 'z')).toBeGreaterThan(.00019);
  const chassis = object(f.world, 'receiverChassis');
  for (const dx of [-.008, .008]) for (const z of [.154, .159]) {
    const hit = new Raycaster(new Vector3(f.tapping.car.position.x + .33 + dx, mount.min.y, f.tapping.car.position.z + z), new Vector3(0, 1, 0), 0, .03).intersectObject(chassis)[0];
    expect(hit?.point.y).toBeCloseTo(mount.max.y, 8);
  }
});

it('keeps the moving gate shaft and clevis below the actual floor throughout opening and reclosing', async () => {
  const f = await fixture(), dock = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 39);
  f.apply(dock);
  const floor = object(f.world, 'receiverInteriorFloor');
  if (!(floor instanceof Mesh)) throw new RangeError('Actual finite floor required');
  for (const fraction of [...Array.from({ length: 33 }, (_, i) => i / 32), ...Array.from({ length: 33 }, (_, i) => 1 - i / 32)]) {
    f.transport.hardware.apply({ ...sampleTorpedoBof(dock, 1), gate: fraction });
    const stem = bounds(f.world, 'bottomGateStem');
    expect(triangles(floor).some(triangle => stem.intersectsTriangle(triangle))).toBe(false);
    const clevis = bounds(f.world, 'bottomGateClevis'), floorBounds = new Box3().setFromObject(floor);
    expect(floorBounds.min.y - clevis.max.y).toBeGreaterThan(.00049);
    expect(triangles(floor).some(triangle => clevis.intersectsTriangle(triangle))).toBe(false);
  }
});

it('couples the gate to a constant shaft in a hollow actuator and supports every point of its stroke on real ledges', async () => {
  const f = await fixture(), dock = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 39);
  f.apply(dock);
  for (let i = 0; i <= 32; i++) {
    f.transport.hardware.apply({ ...sampleTorpedoBof(dock, 1), gate: i / 32 });
    const gate = bounds(f.world, 'bottomDischargeSlideGate'), rod = bounds(f.world, 'bottomGateStem');
    expect(rod.min.z - gate.max.z).toBeCloseTo(.004, 12);
    const clevis = bounds(f.world, 'bottomGateClevis'), housing = object(f.world, 'bottomGateActuator'), body = new Box3().setFromObject(housing), cap = bounds(f.world, 'bottomGateActuatorBackCap');
    expect(gate.max.z).toBeCloseTo(clevis.min.z, 12); expect(clevis.max.z).toBeCloseTo(rod.min.z, 12);
    expect(overlap(gate, clevis, 'x') * overlap(gate, clevis, 'y')).toBeGreaterThan(.0000149);
    expect(overlap(rod, clevis, 'x') * overlap(rod, clevis, 'y')).toBeGreaterThan(.0000089);
    expect(rod.getSize(new Vector3()).z).toBeCloseTo(.060, 12);
    expect(cap.min.z - rod.max.z).toBeGreaterThan(.00099);
    expect(overlap(rod, body, 'z')).toBeGreaterThan(.01899);
    expect(body.max.y).toBeCloseTo(bounds(f.world, 'receiverInteriorFloor').min.y, 8);
    expect(body.min.y - bounds(f.world, 'receiverChassis').max.y).toBeGreaterThan(.00799);
    for (const side of [-1, 1]) {
      const ledge = bounds(f.world, `bottomGateLedge:${side}`);
      expect(gate.min.y).toBeCloseTo(ledge.max.y, 12);
      expect(overlap(gate, ledge, 'x') * overlap(gate, ledge, 'z')).toBeGreaterThan(.0000319);
    }
    const center = rod.getCenter(new Vector3());
    for (const dx of [-.00149, 0, .00149]) for (const dy of [-.00149, 0, .00149]) {
      expect(new Raycaster(new Vector3(center.x + dx, center.y + dy, f.tapping.car.position.z + .052), new Vector3(0, 0, 1), 0, .0425).intersectObject(housing, true)).toHaveLength(0);
    }
  }
});

it('keeps the gate actuator passage and moving connections free of own-solid penetration throughout the stroke', async () => {
  const f = await fixture(), dock = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 39);
  f.apply(dock);
  const endpoints: Map<string, Box3>[] = [];
  for (let i = 0; i <= 64; i++) {
    f.transport.hardware.apply({ ...sampleTorpedoBof(dock, 1), gate: i / 64 });
    const boxes: { name: string; box: Box3 }[] = [];
    const modification = f.transport.hardware.modification;
    modification.traverse(part => {
      if (!(part instanceof Mesh) || !(part.geometry instanceof BoxGeometry)) return;
      part.geometry.computeBoundingBox();
      const local = part.matrix.clone();
      let parent = part.parent;
      while (parent && parent !== modification) { local.premultiply(parent.matrix); parent = parent.parent; }
      const box = part.geometry.boundingBox;
      if (!box) throw new RangeError('Actual box geometry bounds required');
      boxes.push({ name: part.name, box: box.clone().applyMatrix4(local) });
    });
    if (i === 0 || i === 64) endpoints.push(new Map(boxes.map(part => [part.name, part.box])));
    for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
      const first = boxes[a], second = boxes[b];
      if (!first || !second) throw new RangeError('Actual finite pair required');
      if (![first.name, second.name].some(name => /^(bottomGateActuator|bottomGateStem|bottomGateClevis)/.test(name))) continue;
      expect(overlap(first.box, second.box, 'x') > 0 && overlap(first.box, second.box, 'y') > 0 && overlap(first.box, second.box, 'z') > 0, `${first.name}/${second.name}, g=${i / 64}`).toBe(false);
    }
  }
  const [closed, open] = endpoints;
  if (!closed || !open) throw new RangeError('Actual stroke endpoints required');
  for (const [name, start] of closed) {
    if (!/^(bottomGateActuator|bottomGateStem|bottomGateClevis)/.test(name)) continue;
    const end = open.get(name);
    if (!end) throw new RangeError(`Disappearing gate part ${name}`);
    for (const [other, otherStart] of closed) {
      if (name === other) continue;
      const otherEnd = open.get(other);
      if (!otherEnd) throw new RangeError(`Disappearing finite part ${other}`);
      expect(sweptOverlap({ start, end }, { start: otherStart, end: otherEnd }), `${name}/${other} over full continuous stroke`).toBe(false);
    }
  }
});
