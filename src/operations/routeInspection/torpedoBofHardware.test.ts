// @vitest-environment node
import { Box3, BoxGeometry, Group, Mesh, Raycaster, Triangle, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { advanceTorpedoBof, departTorpedoBof } from './torpedoBofState';
import { torpedoBofTestFixture as fixture } from './torpedoBofTestFixture';
import { TORPEDO_BOF_ROUTE } from './torpedoBofMotion';

function solid(world: Group, name: string) {
  const object = world.getObjectByName(name);
  if (!(object instanceof Mesh)) throw new RangeError(`Missing actual mesh ${name}`);
  return object;
}
function bounds(world: Group, name: string) {
  const object = world.getObjectByName(name);
  if (!object) throw new RangeError(`Missing actual object ${name}`);
  return new Box3().setFromObject(object);
}
function faces(mesh: Mesh) {
  const result: Triangle[] = [], positions = mesh.geometry.getAttribute('position'), indices = mesh.geometry.index;
  for (let i = 0; i < (indices?.count ?? positions.count); i += 3) {
    const [a, b, c] = [0, 1, 2].map(offset => new Vector3().fromBufferAttribute(positions, indices ? indices.getX(i + offset) : i + offset).applyMatrix4(mesh.matrixWorld));
    if (a && b && c) result.push(new Triangle(a, b, c));
  }
  return result;
}

function sweptBoxOverlap(a: { start: Box3; end: Box3 }, b: { start: Box3; end: Box3 }) {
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

it('keeps the rigid mast heads in real separated channels throughout release and retains finite guide engagement', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission);
  for (let i = 0; i <= 32; i++) {
    f.apply(advanceTorpedoBof(departure, 31.5 + .5 * i / 32));
    for (const side of [-1, 1]) {
      const head = bounds(f.world, `liftMastHead:${side}`), guide = bounds(f.world, `liftGuideHead:${side}`), back = bounds(f.world, `liftMastReceiverBack:${side}`);
      expect(head.max.y - f.tapping.receiverFloor + .34).toBeCloseTo(5.09 - .20 * i / 32, 12);
      expect(Math.min(head.max.y, back.max.y) - Math.max(head.min.y, back.min.y)).toBeGreaterThan(.19);
      expect(side > 0 ? head.max.x : head.min.x).toBeCloseTo(side > 0 ? back.min.x : back.max.x, 12);
      for (const face of [-1, 1]) {
        const wall = bounds(f.world, `liftMastReceiverSide:${side}:${face}`), pad = bounds(f.world, `liftGuideFace:${side}:${face}`);
        expect(face > 0 ? wall.min.z - head.max.z : head.min.z - wall.max.z).toBeGreaterThan(.00099);
        expect(face > 0 ? pad.min.z - guide.max.z : guide.min.z - pad.max.z).toBeGreaterThan(.00099);
      }
    }
  }
  for (let i = 0; i <= 32; i++) {
    f.apply(advanceTorpedoBof(departure, 23 + 8 * i / 32));
    for (const side of [-1, 1]) {
      const ram = bounds(f.world, `liftRam:${side}`), shoe = bounds(f.world, `liftGuideShoe:${side}`);
      expect(ram.max.y).toBeCloseTo(shoe.min.y, 12);
      expect(ram.getSize(new Vector3()).y).toBe(5);
      expect(ram.min.y).toBeLessThan(.05); expect(ram.min.y).toBeGreaterThan(-5);
      const guides = [bounds(f.world, `liftGuideFace:${side}:-1`), bounds(f.world, `liftGuideFace:${side}:1`), bounds(f.world, `liftGuideHead:${side}`)];
      expect(guides.some(guide => Math.min(guide.max.y, shoe.max.y) - Math.max(guide.min.y, shoe.min.y) > .01)).toBe(true);
      for (const guide of guides) expect(side > 0 ? guide.min.x : guide.max.x).toBeCloseTo(side > 0 ? shoe.max.x : shoe.min.x, 12);
    }
  }
});

it('provides finite ground and mast-foot bores for the rigid long-stroke rams and keeps their wells off native solids', async () => {
  const f = await fixture(); f.apply(f.ready);
  for (const side of [-1, 1]) {
    const foot = solid(f.world, `liftMastFoot:${side}`), ground = solid(f.world, 'newGroundBearingBase'), x = 172.3 + side * .64;
    for (const dx of [-.02799, 0, .02799]) for (const dz of [-.03799, 0, .03799]) {
      expect(new Raycaster(new Vector3(x + dx, .1, 9.4 + dz), new Vector3(0, -1, 0), 0, .2).intersectObjects([foot, ground])).toEqual([]);
    }
  }
  const native: Triangle[] = [];
  for (const root of [f.bf, f.bof]) root.traverse(object => { if (object instanceof Mesh) native.push(...faces(object)); });
  for (const object of f.transport.group.children.filter(part => /^(liftMast|liftGuide|liftRam|newGround|railEndBearing|upperLongitudinalDriveBed|upperRearSupportBeam|upperGuideBeamSupport)/.test(part.name))) {
    const box = new Box3().setFromObject(object);
    expect(native.some(triangle => box.intersectsTriangle(triangle)), object.name).toBe(false);
  }
});

it('connects the bridge, split bearing pads and actual traction shaft through a clear bore with opposing support faces', async () => {
  const f = await fixture(); f.apply(advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 34.5));
  const bridge = bounds(f.world, 'upperCrossSlideBridge'), mount = bounds(f.world, 'upperCrossSlideActuatorMount'), actuator = bounds(f.world, 'upperCrossSlideActuator');
  expect(bridge.max.y).toBeCloseTo(mount.min.y, 12); expect(mount.max.y).toBeCloseTo(actuator.min.y, 12);
  for (const side of [-1, 1]) {
    const shoe = bounds(f.world, `upperSlideShoe:9.1:${side}`);
    expect(side > 0 ? bridge.max.x : bridge.min.x).toBeCloseTo(side > 0 ? shoe.min.x : shoe.max.x, 12);
  }
  const bar = bounds(f.world, 'upperLongitudinalDrive'), roller = bounds(f.world, 'upperLongitudinalTractionRoller');
  expect(roller.min.z).toBeCloseTo(bar.max.z, 8);
  const bed = bounds(f.world, 'upperLongitudinalDriveBed'), beam = bounds(f.world, 'upperGuideBeam:8.8');
  expect(bed.max.y).toBeCloseTo(bar.min.y, 12); expect(bed.min.y).toBeCloseTo(beam.max.y, 12);
  const bearing = solid(f.world, 'upperTractionBearing'), shaft = solid(f.world, 'upperTractionShaft'), center = shaft.getWorldPosition(new Vector3());
  for (let i = 0; i < 32; i++) {
    const angle = i / 32 * Math.PI * 2;
    expect(new Raycaster(new Vector3(center.x + Math.cos(angle) * .00605, 5, center.z + Math.sin(angle) * .00605), new Vector3(0, -1, 0), 0, .2).intersectObject(bearing)).toEqual([]);
  }
  const support = bounds(f.world, 'upperTractionBearingBracket'), flange = bounds(f.world, 'upperLongitudinalMotor'), plate = new Box3().setFromObject(bearing);
  expect(support.max.z).toBeCloseTo(bridge.min.z, 12); expect(support.max.y).toBeCloseTo(plate.min.y, 8);
  expect(plate.max.y).toBeCloseTo(flange.min.y, 8);
  expect(support.min.y).toBeGreaterThanOrEqual(roller.max.y);
});

it('provides a real wheel stop with finite running clearance and a connected negative-Z table', async () => {
  const f = await fixture(); f.apply(advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 21));
  for (const side of [-1, 1]) {
    const lock = bounds(f.world, `platformWheelLock:${side}`), table = bounds(f.world, `wheelLockBearingTable:${side}`), bracket = bounds(f.world, `wheelLockTableBracket:${side}`), stringer = bounds(f.world, 'platformStringer:-1');
    expect(table.min.y).toBeCloseTo(bracket.max.y, 12); expect(bracket.max.z).toBeCloseTo(stringer.min.z, 12);
    const wheels = f.tapping.car.children.filter(object => object instanceof Mesh && object.name.startsWith('wheel:') && Math.sign(object.position.x) === side);
    expect(wheels).toHaveLength(2);
    for (const wheel of wheels) {
      if (!(wheel instanceof Mesh)) throw new RangeError('Actual wheel required');
      expect(faces(wheel).some(triangle => lock.intersectsTriangle(triangle))).toBe(false);
      wheel.position.x += side * .006; wheel.updateWorldMatrix(true, false);
      expect(faces(wheel).some(triangle => lock.intersectsTriangle(triangle))).toBe(true);
    }
  }
});

it('keeps newly added box solids out of the interiors of other actual box solids during handovers', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission), violations = new Set<string>();
  const pose = (time: number) => {
    f.apply(advanceTorpedoBof(departure, time));
    const boxes = new Map<string, Box3>();
    f.transport.group.traverse(object => {
      if (!(object instanceof Mesh) || !(object.geometry instanceof BoxGeometry) || object.name.startsWith('sameTracer')) return;
      const matrix = object.matrixWorld.elements;
      expect([matrix[1], matrix[2], matrix[4], matrix[6], matrix[8], matrix[9]]).toEqual([0, 0, 0, 0, 0, 0]);
      boxes.set(object.name, new Box3().setFromObject(object));
    });
    return boxes;
  };
  let elapsed = 0, start = pose(0);
  for (const row of TORPEDO_BOF_ROUTE) {
    elapsed += row.duration_s; const end = pose(elapsed), middle = pose(elapsed - row.duration_s / 2);
    for (const [aName, aStart] of start) {
      if (!/^(liftMast|liftGuide|liftRam|wheelLock|platformWheelLock|upperSlideShoe|upperCantilever|upperCrossSlideBridge|upperCrossSlideActuator|upperCrossSlideStem|upperTractionBearingBracket|upperLongitudinalDrive|lowTravelRailGirder|railEndBearing|upperRearSupportBeam|upperGuideBeam|upperCarriage|upperBridgeRearLink)/.test(aName)) continue;
      const aEnd = end.get(aName);
      if (!aEnd) throw new RangeError(`Disappearing solid ${aName}`);
      const aMiddle = middle.get(aName);
      if (!aMiddle) throw new RangeError(`Missing intermediate solid ${aName}`);
      for (const axis of ['x', 'y', 'z'] as const) for (const edge of ['min', 'max'] as const) expect(aMiddle[edge][axis]).toBeCloseTo((aStart[edge][axis] + aEnd[edge][axis]) / 2, 12);
      for (const [bName, bStart] of start) {
        if (aName === bName) continue;
        const bEnd = end.get(bName);
        if (!bEnd) throw new RangeError(`Disappearing solid ${bName}`);
        if (sweptBoxOverlap({ start: aStart, end: aEnd }, { start: bStart, end: bEnd })) violations.add(`${row.id}: ${aName}/${bName}`);
      }
    }
    start = end;
  }
  expect([...violations]).toEqual([]);
});

it('retains positive bearing across the lift passages and connects every separated guide section to its rear support', async () => {
  const f = await fixture(), departure = departTorpedoBof(f.ready, f.admission), guides: Mesh[] = [], shoes: Mesh[] = [];
  f.transport.group.traverse(object => {
    if (!(object instanceof Mesh)) return;
    if (/^upperGuideBeam:(8.8|9.1):/.test(object.name)) guides.push(object);
    if (/^upperSlideShoe/.test(object.name)) shoes.push(object);
  });
  for (let i = 0; i <= 200; i++) {
    f.apply(advanceTorpedoBof(departure, 32 + 5 * i / 200));
    for (const shoe of shoes) {
      const box = new Box3().setFromObject(shoe);
      const supports = guides.map(mesh => new Box3().setFromObject(mesh)).filter(beam => beam.max.z > box.min.z && beam.min.z < box.max.z && beam.max.x > box.min.x && beam.min.x < box.max.x);
      const area = supports.reduce((sum, beam) => sum + (Math.min(beam.max.x, box.max.x) - Math.max(beam.min.x, box.min.x)) * (Math.min(beam.max.z, box.max.z) - Math.max(beam.min.z, box.min.z)), 0);
      expect(area, shoe.name).toBeGreaterThan(shoe.name.startsWith('upperSlideShoeRear') ? .00474 : shoe.name.startsWith('upperSlideShoe:9.1') ? .00719 : .00159);
      expect(Math.min(...supports.map(beam => Math.max(beam.min.x, box.min.x)))).toBeLessThanOrEqual((box.min.x + box.max.x) / 2);
      expect(Math.max(...supports.map(beam => Math.min(beam.max.x, box.max.x)))).toBeGreaterThanOrEqual((box.min.x + box.max.x) / 2);
      for (const beam of supports) expect(beam.max.y).toBeCloseTo(box.min.y, 12);
    }
  }
  const rear = bounds(f.world, 'upperRearSupportBeam');
  for (const x of [171.78, 172.3, 172.82, 175.375, 178.55]) {
    const crosshead = bounds(f.world, `upperGuideBeamSupport:${x}`);
    expect(rear.max.z).toBeCloseTo(crosshead.min.z, 12);
    expect(crosshead.max.y).toBeCloseTo(bounds(f.world, 'upperGuideBeam:9.1').min.y, 12);
  }
  for (const side of [-1, 1]) {
    const tie = bounds(f.world, 'upperCarriageRearTie'), link = bounds(f.world, `upperCarriageSideLink:${side}`), rearLink = bounds(f.world, `upperBridgeRearLink:${side}`);
    expect(tie.max.z).toBeCloseTo(link.min.z, 12); expect(link.max.z).toBeCloseTo(bounds(f.world, `upperSlideShoe:8.8:${side}`).min.z, 12);
    expect(tie.max.y).toBeCloseTo(rearLink.min.y, 12); expect(rearLink.min.y).toBeCloseTo(bounds(f.world, 'upperCrossSlideBridge').max.y, 12);
  }
});
