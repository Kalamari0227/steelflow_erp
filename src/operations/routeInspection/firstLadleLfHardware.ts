import { Box3, BoxGeometry, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Path, Raycaster, Shape, Vector3 } from 'three';
import type { FirstLadleLfContact } from './firstLadleLfBinding';
import { FIRST_LADLE_LF_DESIGN as d, FirstLadleLfGeometryError } from './firstLadleLfDesign';
import type { sampleFirstLadleLf } from './firstLadleLfState';

type Point = readonly [number, number, number];
export function firstLadleLfFootprint(source: Mesh, name: string, x: number, z: number, width: number, depth: number): FirstLadleLfContact {
  source.updateWorldMatrix(true, false);
  const samples = [-.5, 0, .5].flatMap(dx => [-.5, 0, .5].map(dz => {
    const hit = new Raycaster(new Vector3(x + dx * width, 1.3, z + dz * depth), new Vector3(0, -1, 0), 0, 1.4).intersectObject(source)[0];
    if (!hit || hit.faceIndex == null || !hit.face || hit.face.normal.clone().transformDirection(source.matrixWorld).y < .999) throw new FirstLadleLfGeometryError(`${name} 실제 상향 3×3 접촉 누락`);
    return { point_m: hit.point.toArray(), normal: hit.face.normal.clone().transformDirection(source.matrixWorld).toArray(), triangle: hit.faceIndex };
  }));
  const heights = samples.map(row => row.point_m[1] ?? NaN), residual = Math.max(...heights) - Math.min(...heights);
  if (!Number.isFinite(residual) || residual > d.contact_tolerance_m) throw new FirstLadleLfGeometryError(`${name} 지지면 평면 불일치`);
  return { name, source_mesh_uuid: source.uuid, source_geometry_uuid: source.geometry.uuid, residual_m: residual, samples };
}
export function buildFirstLadleLfHardware(nativeBOF: Group, nativeLF: Group) {
  const group = new Group(), fixed = new Group(), cart = new Group(), forks = new Group();
  group.name = 'firstLadleLfNewHardware'; fixed.name = 'firstLadleLfFixedTrackAndDock'; cart.name = 'firstLadleLfCarrier'; forks.name = 'firstLadleLfLiftSlide'; group.add(fixed, cart); cart.add(forks);
  group.userData = { origin: 'NEW_DESIGN', authority: 'local_design', mass_capacity_kg: null, design_revision: d.revision };
  const steel = new MeshStandardMaterial({ color: '#667580', metalness: .45, roughness: .6, side: DoubleSide }), drive = new MeshStandardMaterial({ color: '#d5a747', metalness: .4, roughness: .5, side: DoubleSide }), railMaterial = new MeshStandardMaterial({ color: '#435666', roughness: .6, side: DoubleSide });
  const box = (parent: Group, name: string, size: Point, at: Point, role: string, material = steel) => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), material); mesh.scale.fromArray(size); mesh.position.fromArray(at); mesh.name = `firstLadleLf:${name}`; mesh.userData = { origin: 'NEW_DESIGN', physical_role: role }; parent.add(mesh); return mesh;
  };
  const bofFoundation = nativeBOF.getObjectByName('foundation'), lfFoundation = nativeLF.getObjectByName('foundation');
  if (!(bofFoundation instanceof Mesh) || !(lfFoundation instanceof Mesh)) throw new FirstLadleLfGeometryError('원본 BOF/LF foundation 필요');
  const bofBounds = new Box3().setFromObject(bofFoundation), lfBounds = new Box3().setFromObject(lfFoundation), contacts: FirstLadleLfContact[] = [];
  const railLength = d.rail_end_x - d.rail_start_x;
  const rails = [-1, 1].map(side => box(fixed, `rail:${side}`, [railLength, .06, .02], [(d.rail_start_x + d.rail_end_x) / 2, .23, d.z + side * .06], 'rail', railMaterial));
  for (const side of [-1, 1]) {
    const z = d.z + side * .06;
    for (const [label, foundation, start, end] of [
      ['BOF', bofFoundation, d.rail_start_x, bofBounds.max.x - .04], ['LF', lfFoundation, lfBounds.min.x + .04, d.rail_end_x],
    ] as const) {
      const x = (start + end) / 2, contact = firstLadleLfFootprint(foundation, `rail-pad:${label}:${side}`, x, z, end - start - .002, .058), y = contact.samples[0]?.point_m[1];
      if (y === undefined || y >= .20) throw new FirstLadleLfGeometryError('원본 foundation 상면·레일 지지 여유');
      box(fixed, `foundationPad:${label}:${side}`, [end - start, .20 - y, .06], [x, (y + .20) / 2, z], 'foundation-pad'); contacts.push(contact);
    }
    box(fixed, `groundPlinth:${side}`, [lfBounds.min.x - bofBounds.max.x, .20, .06], [(bofBounds.max.x + lfBounds.min.x) / 2, .10, z], 'ground-plinth', railMaterial);
  }
  const cradles = ['ladle_cradle_-095', 'ladle_cradle_095'].map(name => nativeLF.getObjectByName(name));
  if (!cradles.every(mesh => mesh instanceof Mesh)) throw new FirstLadleLfGeometryError('원본 LF cradle 두 개 필요');
  const dockContacts = [-.1, .1].flatMap(dx => cradles.map((cradle, index) => {
    if (!(cradle instanceof Mesh)) throw new FirstLadleLfGeometryError('LF cradle mesh 필요');
    return firstLadleLfFootprint(cradle, `dock-bearing:${dx}:${index}`, d.end_x + dx, index === 0 ? 9.05 : 10.95, .038, .098);
  }));
  const cradleY = dockContacts[0]?.samples[0]?.point_m[1];
  if (cradleY === undefined || Math.abs(cradleY - d.cradle_top_y) > 1e-6 || dockContacts.some(row => row.samples.some(sample => Math.abs((sample.point_m[1] ?? NaN) - cradleY) > 1e-6))) throw new FirstLadleLfGeometryError('LF 실제 cradle 상면 높이 불일치');
  const dockTop = cradleY + .10;
  const dockBeams = [-1, 1].map(side => box(fixed, `dockBeam:${side}`, [.04, .08, 2], [d.end_x + side * .10, cradleY + .04, 10], 'dock-beam', drive));
  const crossbars = [-1, 1].map(side => box(fixed, `dockCrossbar:${side}`, [.24, .02, .02], [d.end_x, cradleY + .09, d.z + side * .04], 'dock-crossbar', drive));
  box(cart, 'body', [.36, .04, .16], [.30, .34, 0], 'body');
  box(cart, 'outboardMastBase', [.06, .012, .75], [.37, .270, -.455], 'mast-base');
  box(cart, 'outboardMastBaseWheelClearanceNeck', [.02, .012, .04], [.35, .270, -.06], 'mast-base');
  box(cart, 'outboardMastBaseInnerLanding', [.06, .012, .07], [.37, .270, -.005], 'mast-base');
  box(cart, 'mastBaseRiser', [.04, .044, .06], [.37, .298, 0], 'mast-base-riser');
  const mastStages: { group: Group; stage: number }[] = [];
  for (const side of [-1]) for (let stage = 0; stage < 4; stage++) {
    const tube = new Group(), width = .028 - stage * .004; tube.name = `firstLadleLf:mastStage:${side}:${stage}`; cart.add(tube); mastStages.push({ group: tube, stage });
    for (const face of [-1, 1]) {
      box(tube, `mastWallX:${side}:${stage}:${face}`, [.002, .239, width], [.37 + face * (width - .002) / 2, .3955, -.8], 'telescopic-guide');
      box(tube, `mastWallZ:${side}:${stage}:${face}`, [width - .004, .239, .002], [.37, .3955, -.8 + face * (width - .002) / 2], 'telescopic-guide');
    }
  }
  box(forks, 'liftCrosshead', [.02, .06, .13], [.33, .01, 0], 'lift-crosshead', drive);
  box(forks, 'liftMastTopCap', [.064, .01, .879], [.352, .045, -.3745], 'mast-cap', drive);
  const forkMeshes = [-1, 1].map(side => box(forks, `fork:${side}`, [.37, .008, .008], [.135, -.004, side * .018], 'fork', drive));
  for (const side of [-1, 1]) for (const end of [-1, 1]) box(forks, `bowlLocator:${side}:${end}`, [.002, .008, .008], [end * .051, .004, side * .018], 'bowl-locator', drive);
  const annulus = (name: string, radius: number, depth: number, position: Point, role: string) => {
    const shape = new Shape(); shape.absarc(0, 0, radius, 0, Math.PI * 2, false);
    const hole = new Path(); hole.absarc(0, 0, .003, 0, Math.PI * 2, true); shape.holes.push(hole);
    const mesh = new Mesh(new ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 256 }), steel); mesh.geometry.translate(0, 0, -depth / 2); mesh.name = `firstLadleLf:${name}`; mesh.position.fromArray(position); mesh.userData = { origin: 'NEW_DESIGN', physical_role: role }; cart.add(mesh); return mesh;
  };
  const wheels: Mesh[] = [], axles: Mesh[] = [], bearings: Mesh[] = [];
  for (const x of [.20, .40]) {
    for (const side of [-1, 1]) {
      wheels.push(annulus(`wheel:${x}:${side}`, .03, .012, [x, .29, side * .06], 'wheel'));
      bearings.push(annulus(`bearing:${x}:${side}`, .009, .012, [x, .29, side * .033], 'bearing'));
      box(cart, `bearingBracket:${x}:${side}`, [.012, .021, .012], [x, .3095, side * .033], 'bearing-bracket');
    }
    const axle = new Mesh(new CylinderGeometry(.003, .003, .132, 256), steel); axle.rotation.x = Math.PI / 2; axle.position.set(x, .29, 0); axle.name = `firstLadleLf:axle:${x}`; axle.userData = { origin: 'NEW_DESIGN', physical_role: 'axle' }; cart.add(axle); axles.push(axle);
  }
  const apply = (frame: ReturnType<typeof sampleFirstLadleLf>) => {
    cart.position.set(frame.bowl_position_m[0], 0, d.z); forks.position.y = frame.fork_top_m;
    mastStages.forEach(row => { row.group.position.y = row.stage * (frame.fork_top_m - .475) / 3; });
    wheels.forEach(wheel => { wheel.rotation.z = frame.wheel_angle_rad; }); group.updateWorldMatrix(true, true);
  };
  return { group, fixed, cart, forks, mastStages, wheels, axles, bearings, rails, forkMeshes, dockBeams, crossbars, dockTop, dockContacts, foundationContacts: contacts, apply };
}
