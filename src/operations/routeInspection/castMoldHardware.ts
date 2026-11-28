import { BoxGeometry, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Path, Shape, Vector2 } from 'three';
import type { Vector3 } from 'three';
import { CAST_MOLD_DESIGN as d } from './castMoldDesign';
import type { sampleCastMold } from './castMoldState';

export function castMoldAnnulus(inner: number, outer: number, height: number, outerLoop?: readonly Vector2[]) {
  const shape = new Shape(), hole = new Path();
  if (outerLoop) outerLoop.forEach((point, i) => { if (i === 0) shape.moveTo(point.x, point.y); else shape.lineTo(point.x, point.y); });
  else for (let i = 0; i <= 40; i++) { const a = i * Math.PI / 20, x = outer * Math.cos(a), z = outer * Math.sin(a); if (i === 0) shape.moveTo(x, z); else shape.lineTo(x, z); }
  shape.closePath();
  for (let i = 40; i >= 0; i--) { const a = i * Math.PI / 20, x = inner * Math.cos(a), z = inner * Math.sin(a); if (i === 40) hole.moveTo(x, z); else hole.lineTo(x, z); }
  shape.holes.push(hole);
  const geometry = new ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, steps: 1 }); geometry.rotateX(-Math.PI / 2); return geometry;
}
export function buildCastMoldHardware(topHoleLoop: readonly Vector3[]) {
  const group = new Group(); group.name = 'castMoldLocalPositiveDisplacementDesign'; group.userData = { routeSceneKind: 'moving-solid', authority: 'local_design', design_revision: d.revision };
  const ceramic = new MeshStandardMaterial({ color: '#ded0b8', roughness: .8 }), steel = new MeshStandardMaterial({ color: '#578c9a', metalness: .65, roughness: .3 }), safety = new MeshStandardMaterial({ color: '#eac34c', roughness: .45 });
  const parts: Mesh[] = [];
  const add = (mesh: Mesh, name: string, x: number, y: number, z: number) => { mesh.name = `castMold:${name}`; mesh.position.set(x, y, z); mesh.userData = { authority: 'local_design', physical_role: name }; group.add(mesh); parts.push(mesh); return mesh; };
  const box = (name: string, size: readonly [number, number, number], at: readonly [number, number, number], material = steel) => add(new Mesh(new BoxGeometry(...size), material), name, ...at);
  const outerLoop = [...topHoleLoop].reverse().map(point => new Vector2(point.x - d.nozzle_x, d.z - point.z));
  const nozzle = add(new Mesh(castMoldAnnulus(d.nozzle_bore_r, d.nozzle_outer_r, d.floor_y - d.nozzle_bottom_y, outerLoop), ceramic), 'hollowNozzle40', d.nozzle_x, d.nozzle_bottom_y, d.z);
  nozzle.userData.bore_radius_m = d.nozzle_bore_r; nozzle.userData.outer_radius_m = d.nozzle_outer_r;
  // Clip the right-hand sector of the actual 40-gon bore. The flush ledge supports
  // the entire source sheet; the left opening remains a real downward passage.
  const polygon = Array.from({ length: 40 }, (_, i) => ({ x: d.nozzle_bore_r * Math.cos(i * Math.PI / 20), z: d.nozzle_bore_r * Math.sin(i * Math.PI / 20) })), clipped: typeof polygon = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length]; if (!a || !b) continue;
    if (a.x >= .02) clipped.push(a);
    if ((a.x >= .02) !== (b.x >= .02)) { const u = (.02 - a.x) / (b.x - a.x); clipped.push({ x: .02, z: a.z + (b.z - a.z) * u }); }
  }
  const shape = new Shape(clipped.map(p => new Vector2(p.x, p.z)));
  const geometry = new ExtrudeGeometry(shape, { depth: .002, bevelEnabled: false }); geometry.rotateX(-Math.PI / 2);
  const ledge = add(new Mesh(geometry, ceramic), 'flushSupportedFeedLedge', d.nozzle_x, d.floor_y - .002, d.z);
  const seat = add(new Mesh(castMoldAnnulus(d.nozzle_bore_r, .075, .006), steel), 'openBoreNozzleSeat', d.nozzle_x, d.nozzle_bottom_y - .006, d.z);
  for (const x of [-.09, .09]) for (const z of [-.075, .075]) box(`nozzleSupportFoot:${x}:${z}`, [.01, d.nozzle_bottom_y - .006 - d.support_y, .01], [d.nozzle_x + x, (d.nozzle_bottom_y - .006 + d.support_y) / 2, d.z + z]);
  for (const z of [-.07, .07]) box(`nozzleSupportCrossbar:${z}`, [.19, .006, .012], [d.nozzle_x, d.nozzle_bottom_y - .003, d.z + z]);
  const collectorFloor = box('collectorFloor', [.12, .01, .12], [d.mold_center_x, d.support_y + .005, d.z], ceramic);
  const collectorWalls: Mesh[] = [];
  for (const x of [-.055, .055]) collectorWalls.push(box(`collectorWallX:${x}`, [.01, .04, .12], [d.mold_center_x + x, d.mold_floor_y + .02, d.z], ceramic));
  for (const z of [-.055, .055]) collectorWalls.push(box(`collectorWallZ:${z}`, [.10, .04, .01], [d.mold_center_x, d.mold_floor_y + .02, d.z + z], ceramic));
  const piston = box('positiveDisplacementWiper', [.004, .008, .1], [538.702, d.floor_y + .004, d.z], safety);
  const jaws = [-1, 1].map(side => box(`activeGuideJaw:${side}`, [.25, .008, .004], [538.595, d.floor_y + .004, d.z + side * .052], safety));
  const jawRods = [-1, 1].map(side => box(`guideActuatorRod:${side}`, [.004, .003, .06], [538.62, d.floor_y + .004, d.z + side * .084]));
  for (const side of [-1, 1]) {
    box(`guideSlottedHousingBottom:${side}`, [.018, .002, .06], [538.62, d.floor_y + .001, d.z + side * .11]);
    box(`guideSlottedHousingTop:${side}`, [.018, .002, .06], [538.62, d.floor_y + .009, d.z + side * .11]);
    for (const x of [-.006, .006]) box(`guideSlottedHousingSide:${side}:${x}`, [.006, .006, .06], [538.62 + x, d.floor_y + .005, d.z + side * .11]);
  }
  const drive = box('wiperDriveRod', [.30, .004, .004], [538.85, d.floor_y + .012, d.z], steel);
  box('wiperSlottedHousingBottom', [.31, .004, .05], [538.88, d.floor_y + .002, d.z]);
  box('wiperSlottedHousingTop', [.31, .004, .05], [538.88, d.floor_y + .031, d.z]);
  for (const z of [-.014, .014]) box(`wiperSlottedHousingSide:${z}`, [.31, .025, .022], [538.88, d.floor_y + .0165, d.z + z]);
  for (const z of [-.08, .08]) { box(`feederRail:${z}`, [.32, .008, .008], [538.59, d.floor_y + .018, d.z + z]); for (const x of [538.53, 538.73]) box(`feederRailFoot:${x}:${z}`, [.01, .014, .01], [x, d.floor_y + .007, d.z + z]); }
  const apply = (frame: ReturnType<typeof sampleCastMold>) => {
    const source = frame.source, rear = source.front_x + source.length_m;
    piston.position.set(rear + .002, d.floor_y + .004 + (frame.phase === 'engage' ? .015 * (1 - frame.phase_fraction) : 0), d.z); piston.scale.z = source.depth_m / .1;
    jaws.forEach((jaw, index) => { jaw.position.z = d.z + (index === 0 ? -1 : 1) * (source.depth_m / 2 + .002); });
    jawRods.forEach((rod, index) => { const edge = source.depth_m / 2 + .004; rod.position.z = d.z + (index === 0 ? -1 : 1) * (edge + .03); });
    drive.position.x = rear + .154; drive.position.y = piston.position.y + .002;
    group.updateWorldMatrix(true, true);
  };
  return { group, parts, nozzle, ledge, seat, collectorFloor, collectorWalls, piston, jaws, jawRods, drive, apply };
}
