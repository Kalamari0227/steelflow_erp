import { Box3, BoxGeometry, BufferGeometry, CylinderGeometry, DoubleSide, ExtrudeGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshStandardMaterial, Shape, Vector3 } from 'three';
import { BF_TAPPING_DESIGN, BFTappingGeometryError } from './bfTappingDesign';
import type { BFTappingPoint } from './bfTappingDesign';
import { routePalette } from './routeScene';

type Polygon = readonly Vector3[];
type CutPlane = { readonly axis: 'x' | 'y' | 'z'; readonly value: number; readonly sign: number };

function splitPolygon(polygon: Polygon, plane: CutPlane): { inside: Vector3[]; outside: Vector3[] } {
  const inside: Vector3[] = [], outside: Vector3[] = [];
  for (let index = 0; index < polygon.length; index++) {
    const a = polygon[index], b = polygon[(index + 1) % polygon.length];
    if (!a || !b) continue;
    const da = (a[plane.axis] - plane.value) * plane.sign, db = (b[plane.axis] - plane.value) * plane.sign;
    (da <= 0 ? inside : outside).push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const intersection = a.clone().lerp(b, da / (da - db));
      inside.push(intersection); outside.push(intersection.clone());
    }
  }
  return { inside, outside };
}

/** Subtracts the world-space box by splitting intersecting triangles, never deleting their exterior. */
export function cutBFTappingShell(shell: Mesh) {
  shell.updateWorldMatrix(true, false);
  const source = shell.geometry, positions = source.getAttribute('position'), index = source.index;
  if (!positions) throw new BFTappingGeometryError('native shell has no positions');
  const { min, max } = BF_TAPPING_DESIGN.cutter;
  const planes: readonly CutPlane[] = [
    { axis: 'x', value: min[0], sign: -1 }, { axis: 'x', value: max[0], sign: 1 },
    { axis: 'y', value: min[1], sign: -1 }, { axis: 'y', value: max[1], sign: 1 },
    { axis: 'z', value: min[2], sign: -1 }, { axis: 'z', value: max[2], sign: 1 },
  ];
  const inverse = new Matrix4().copy(shell.matrixWorld).invert(), output: number[] = [], changed: number[] = [];
  const emit = (polygon: Polygon) => {
    const first = polygon[0];
    if (!first) return;
    for (let point = 1; point + 1 < polygon.length; point++) {
      const b = polygon[point], c = polygon[point + 1];
      if (!b || !c || b.clone().sub(first).cross(c.clone().sub(first)).lengthSq() < 1e-22) continue;
      for (const vertex of [first, b, c]) output.push(...vertex.clone().applyMatrix4(inverse).toArray());
    }
  };
  const count = index?.count ?? positions.count;
  const roofSections: (readonly [Vector3, Vector3])[] = [];
  for (let offset = 0; offset < count; offset += 3) {
    const triangle: Polygon = [0, 1, 2].map(delta => new Vector3().fromBufferAttribute(positions, index ? index.getX(offset + delta) : offset + delta).applyMatrix4(shell.matrixWorld));
    const roofPoints: Vector3[] = [];
    for (let edge = 0; edge < 3; edge++) {
      const a = triangle[edge], b = triangle[(edge + 1) % 3];
      if (!a || !b || (a.y - max[1]) * (b.y - max[1]) >= 0) continue;
      roofPoints.push(a.clone().lerp(b, (max[1] - a.y) / (b.y - a.y)));
    }
    const [roofA, roofB] = roofPoints;
    if (roofA && roofB) roofSections.push([roofA, roofB]);
    let remaining = triangle;
    const exterior: Polygon[] = [];
    for (const plane of planes) {
      if (remaining.length < 3) break;
      const split = splitPolygon(remaining, plane);
      if (split.outside.length >= 3) exterior.push(split.outside);
      remaining = split.inside;
    }
    if (remaining.length >= 3) changed.push(offset / 3);
    exterior.forEach(emit);
  }
  const roofStart = output.length;
  const roofLevels = [...new Set([min[2], max[2], ...roofSections.flatMap(segment => segment.map(point => point.z))])].filter(z => z >= min[2] && z <= max[2]).sort((a, b) => a - b);
  // Pair source-wall crossings in each exact slice strip, capping only original solid material.
  for (let level = 1; level < roofLevels.length; level++) {
    const low = roofLevels[level - 1], high = roofLevels[level];
    if (low === undefined || high === undefined || high - low < 1e-12) continue;
    const middle = (low + high) / 2;
    const pointAt = (segment: readonly [Vector3, Vector3], z: number) => segment[0].clone().lerp(segment[1], (z - segment[0].z) / (segment[1].z - segment[0].z));
    const crossings = roofSections.filter(([a, b]) => middle > Math.min(a.z, b.z) && middle < Math.max(a.z, b.z)).sort((a, b) => pointAt(a, middle).x - pointAt(b, middle).x);
    for (let crossing = 0; crossing + 1 < crossings.length; crossing += 2) {
      const left = crossings[crossing], right = crossings[crossing + 1];
      if (!left || !right) continue;
      let cap: Polygon = [pointAt(left, low), pointAt(right, low), pointAt(right, high), pointAt(left, high)];
      for (const plane of planes.filter(plane => plane.axis !== 'y')) cap = splitPolygon(cap, plane).inside;
      emit(cap);
    }
  }
  const geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute(output, 3)); geometry.computeVertexNormals(); geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return { geometry, provenance: { source_geometry_uuid: source.uuid, derived_geometry_uuid: geometry.uuid, source_triangles: count / 3, derived_triangles: output.length / 9, upper_cap_triangles: (output.length - roofStart) / 9, cut_source_triangle_ids: changed, cutter_world_m: BF_TAPPING_DESIGN.cutter, method: 'triangle-plane subtraction; exterior fragments retained; upper cap fitted to source solid' } };
}

export function buildBFTappingHardware() {
  const group = new Group(); group.name = 'newBFTappingDesign';
  const lining = new MeshStandardMaterial({ color: routePalette.hotMetalRail, roughness: .88, side: DoubleSide });
  const steel = new MeshStandardMaterial({ color: routePalette.structuralSteel, metalness: .65, roughness: .5 });
  const moving = new MeshStandardMaterial({ color: routePalette.cranePaint, metalness: .4, roughness: .5 });
  const sectionWalls: Mesh[] = [];
  const box = (name: string, size: BFTappingPoint, position: BFTappingPoint, material = lining) => {
    const mesh = new Mesh(new BoxGeometry(...size), material); mesh.name = name; mesh.position.fromArray(position); mesh.userData.origin = 'NEW_DESIGN'; group.add(mesh); return mesh;
  };
  const d = BF_TAPPING_DESIGN, startFloor = d.floor;
  box('landedSamplePocket', [.08, .02, .14], [114.35, startFloor - .01, 10.11]);
  const wedgeVertices: number[] = [];
  const wedgeQuad = (a: BFTappingPoint, b: BFTappingPoint, c: BFTappingPoint, e: BFTappingPoint) => wedgeVertices.push(...a, ...b, ...c, ...a, ...c, ...e);
  const wedgeProfile = [[114.31, startFloor - .02], [114.39, startFloor - .02], [116.42, .55], [116.45, .55 - .03 / 1.58 * .05]] as const;
  for (let index = 1; index < wedgeProfile.length; index++) {
    const left = wedgeProfile[index - 1], right = wedgeProfile[index];
    if (!left || !right) continue;
    const [a, topA] = left, [b, topB] = right, low = .535;
    for (const z of [10.04, 10.18]) wedgeQuad([a, low, z], [b, low, z], [b, topB, z], [a, topA, z]);
    wedgeQuad([a, low, 10.04], [a, topA, 10.04], [a, topA, 10.18], [a, low, 10.18]);
    wedgeQuad([b, low, 10.04], [b, low, 10.18], [b, topB, 10.18], [b, topB, 10.04]);
    wedgeQuad([a, topA, 10.04], [b, topB, 10.04], [b, topB, 10.18], [a, topA, 10.18]);
    wedgeQuad([a, low, 10.04], [a, low, 10.18], [b, low, 10.18], [b, low, 10.04]);
  }
  const wedgeGeometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(wedgeVertices, 3)); wedgeGeometry.computeVertexNormals();
  const wedge = new Mesh(wedgeGeometry, lining); wedge.name = 'fixedRefractoryCutCapAndSupport'; group.add(wedge);
  box('pocketBackCutJamb', [.01, .165, .14], [114.315, .6175, 10.11]);
  for (const side of [-1, 1]) {
    const wall = box(`pocketLining:${side}`, [.07, .10, .03], [114.355, startFloor + .05, 10.11 + side * .055]);
    if (side === 1) sectionWalls.push(wall);
  }
  for (let index = 1; index < d.path.length; index++) {
    const a = d.path[index - 1], b = d.path[index];
    if (!a || !b) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy), angle = Math.atan2(dy, dx);
    const floor = box(`descendingRunnerFloor${index}`, [length, .02, .14], [(a[0] + b[0]) / 2 + Math.sin(angle) * .01, (a[1] + b[1]) / 2 - Math.cos(angle) * .01, 10.11]); floor.rotation.z = angle;
    for (const side of [-1, 1]) {
      const wall = box(`runnerLining${index}:${side}`, [length, .10, .03], [(a[0] + b[0]) / 2 - Math.sin(angle) * .05, (a[1] + b[1]) / 2 + Math.cos(angle) * .05, 10.11 + side * .055]); wall.rotation.z = angle;
      if (side === 1) sectionWalls.push(wall);
    }
  }
  for (const side of [-1, 1]) box(`cutWallJamb:${side}`, [.25, .13, .03], [116.30, .635, 10.11 + side * .055]);
  const valve = box('tappingSlidePlate', [.02, .09, .08], [d.valve.x, d.valve.floor + .045, 10.11], moving);
  for (const side of [-1, 1]) box(`valveGuide:${side}`, [.04, .25, .02], [d.valve.x, d.valve.floor + .115, 10.11 + side * .055], steel);
  box('valveActuator', [.04, .21, .04], [d.valve.x, d.valve.floor + .39, 10.11], moving);
  for (const side of [-1, 1]) box(`valveCrosshead:${side}`, [.04, .025, .06], [d.valve.x, d.valve.floor + .28, 10.11 + side * .04], steel);
  for (const side of [-1, 1]) box(`actuatorUpright:${side}`, [.025, .19, .02], [d.valve.x, d.valve.floor + .185, 10.11 + side * .055], steel);
  const stem = box('valveStem', [.012, .20, .012], [d.valve.x, d.valve.floor + .19, 10.11], steel);
  for (const x of [116.65, 117.5]) for (const side of [-1, 1]) {
    const floorY = .57 + (x - 116.42) / 1.58 * -.05;
    box(`runnerSupport:${x}:${side}`, [.04, floorY - .20, .04], [x, (.18 + floorY - .02) / 2, 10.11 + side * .05], steel);
  }
  const outer = [[-.5, -.12], [-.4, -.18], [.4, -.18], [.5, -.12], [.5, .12], [.4, .18], [-.4, .18], [-.5, .12]] as const;
  const inner = [[-.48, -.10], [-.4, -.16], [.4, -.16], [.48, -.10], [.48, .10], [.4, .16], [-.4, .16], [-.48, .10]] as const;
  const receiver = new Group(); receiver.name = 'openLinedTorpedoReceiver'; group.add(receiver);
  const faceVertices: number[] = [];
  const quad = (a: BFTappingPoint, b: BFTappingPoint, c: BFTappingPoint, e: BFTappingPoint) => faceVertices.push(...a, ...b, ...c, ...a, ...c, ...e);
  const world = (p: readonly [number, number], y: number): BFTappingPoint => [p[0] + d.receiver.centerX, y, p[1] + d.receiver.centerZ];
  for (let index = 0; index < outer.length; index++) {
    const a = outer[index], b = outer[(index + 1) % outer.length], c = inner[index], e = inner[(index + 1) % inner.length];
    if (!a || !b || !c || !e) continue;
    quad(world(a, .32), world(b, .32), world(b, .48), world(a, .48));
    quad(world(c, .34), world(c, .48), world(e, .48), world(e, .34));
    quad(world(a, .48), world(b, .48), world(e, .48), world(c, .48));
  }
  const shellGeometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(faceVertices, 3)); shellGeometry.computeVertexNormals();
  const body = new Mesh(shellGeometry, lining); body.name = 'torpedoOpenShellAndLining'; receiver.add(body);
  const floorShape = new Shape(); outer.forEach((point, index) => index === 0 ? floorShape.moveTo(point[0], -point[1]) : floorShape.lineTo(point[0], -point[1])); floorShape.closePath();
  const floor = new Mesh(new ExtrudeGeometry(floorShape, { depth: .02, bevelEnabled: false }), lining); floor.name = 'receiverInteriorFloor'; floor.rotation.x = -Math.PI / 2; floor.position.set(d.receiver.centerX, .32, d.receiver.centerZ); receiver.add(floor);
  box('receiverChassis', [.90, .03, .32], [118.25, .285, 10.11], steel);
  for (const x of d.wheel.xs) {
    box(`vesselSaddle:${x}`, [.08, .02, .28], [x, .31, 10.11], steel);
    const axle = new Mesh(new CylinderGeometry(.009, .009, .34, 12), steel); axle.name = `axle:${x}`; axle.rotation.x = Math.PI / 2; axle.position.set(x, .235, 10.11); group.add(axle);
    for (const z of d.rail.z) {
      const wheel = new Mesh(new CylinderGeometry(.035, .035, .025, 24), steel); wheel.rotation.x = Math.PI / 2; wheel.position.set(x, .235, z); wheel.name = `wheel:${x}:${z}`; group.add(wheel);
      box(`journal:${x}:${z}`, [.025, .035, .02], [x, .2525, z + (z < 10.11 ? .03 : -.03)], steel);
      for (const offset of [-.048, .048]) box(`lockedWheelChock:${x}:${z}:${offset}`, [.02, .02, .035], [x + offset, .21, z], moving);
    }
  }
  for (const z of d.rail.z) box(`fixedRail:${z}`, [1.5, .02, .025], [118.25, .19, z], steel);
  for (const x of [117.55, 117.85, 118.15, 118.45, 118.75, 118.95]) box(`railAnchor:${x}`, [.04, .008, .40], [x, .184, 10.11], steel);
  const points = [[109.7, .181, 6.05], [120.3, .181, 6.05], [120.3, .181, 13.95], [109.7, .181, 13.95]] as const;
  const footprintGeometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(points.flatMap((p, i) => [...p, ...(points[(i + 1) % 4] ?? p)]), 3));
  const footprint = new LineSegments(footprintGeometry, new LineBasicMaterial({ color: routePalette.mutedText })); footprint.name = 'originalBFFootprintReference'; footprint.userData.label = d.labels.original; group.add(footprint);
  group.userData = { origin: 'NEW_DESIGN', labels: d.labels, original_source: d.source, mass_capacity_kg: null };
  group.updateMatrixWorld(true);
  const receiverBounds = new Box3(new Vector3(117.79, .34, 9.97), new Vector3(118.71, .48, 10.25));
  return { group, valve, stem, sectionWalls, receiverBounds };
}
