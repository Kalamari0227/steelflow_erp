import { Box3, BoxGeometry, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Path, Raycaster, Shape, Vector3 } from 'three';
import type { FirstLadleLfScene } from './firstLadleLfScene';
import type { sampleLfTundish } from './lfTundishState';
import { LF_TUNDISH_DESIGN as d } from './lfTundishDesign';

type Point = readonly [number, number, number];
export function buildLfTundishHardware(dock: FirstLadleLfScene) {
  const group = new Group(), fixed = new Group(), trolley = new Group(), cradle = new Group(), pivot = new Group(), crossSlide = new Group();
  group.name = 'lfTundishNewHardware'; fixed.name = 'lfTundishFixedGantry'; trolley.name = 'lfTundishRailTrolley'; cradle.name = 'lfTundishHoistAndCrossSlide'; pivot.name = 'lfTundishTiltCradle';
  group.add(fixed, trolley, cradle); cradle.add(pivot); trolley.add(crossSlide); crossSlide.name = 'lfTundishCapturedTransverseSlide';
  const steel = new MeshStandardMaterial({ color: '#536c7b', metalness: .45, roughness: .55, side: DoubleSide }), yellow = new MeshStandardMaterial({ color: '#d8a644', metalness: .35, roughness: .45, side: DoubleSide });
  const box = (parent: Group, name: string, size: Point, position: Point, role: string, material = steel) => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), material); mesh.name = `lfTundish:${name}`; mesh.scale.fromArray(size); mesh.position.fromArray(position); mesh.userData = { origin: 'NEW_DESIGN', physical_role: role }; parent.add(mesh); return mesh;
  };
  const railStart = 227.70, railEnd = 538.85;
  const rails = [-1, 1].map(side => box(fixed, `rail:${side}`, [railEnd - railStart, .04, .025], [(railStart + railEnd) / 2, 6.70, d.corridor_z + side * .18], 'rail'));
  const foundation = dock.group.parent?.getObjectByName('firstLadleLfOriginalLF')?.getObjectByName('foundation');
  const feet: { mesh: Mesh; floor_y: number; source_uuid: string | null }[] = [];
  const towerXs = [227.75, ...Array.from({ length: 20 }, (_, i) => 236 + i * 15), 535];
  for (const x of towerXs) {
    box(fixed, `towerCrosshead:${x}`, [.06, .04, .54], [x, 6.66, d.corridor_z], 'tower-crosshead');
    for (const side of [-1, 1]) {
      const z = d.corridor_z + side * .24;
      const hit = x < 230 && foundation instanceof Mesh ? new Raycaster(new Vector3(x, .4, z), new Vector3(0, -1, 0), 0, .5).intersectObject(foundation)[0] : null;
      const floorY = hit?.point.y ?? 0;
      const foot = box(fixed, `towerFoot:${x}:${side}`, [.08, .02, .08], [x, floorY + .01, z], 'tower-foot'); feet.push({ mesh: foot, floor_y: floorY, source_uuid: hit?.object.uuid ?? null });
      box(fixed, `towerColumn:${x}:${side}`, [.04, 6.64 - floorY - .02, .04], [x, (6.64 + floorY + .02) / 2, z], 'tower-column');
    }
  }
  const wheels: Mesh[] = [], shafts: Mesh[] = [], bearings: Mesh[] = [];
  const ring = (parent: Group, name: string, radius: number, bore: number, width: number, at: Point, role: string) => {
    const shape = new Shape(); shape.absarc(0, 0, radius, 0, 2 * Math.PI, false); const hole = new Path(); hole.absarc(0, 0, bore, 0, 2 * Math.PI, true); shape.holes.push(hole);
    const geometry = new ExtrudeGeometry(shape, { depth: width, bevelEnabled: false, curveSegments: 64 }); geometry.translate(0, 0, -width / 2);
    const mesh = new Mesh(geometry, steel); mesh.position.fromArray(at); mesh.name = `lfTundish:${name}`; mesh.userData = { origin: 'NEW_DESIGN', physical_role: role, bore_radius_m: bore }; parent.add(mesh); return mesh;
  };
  for (const x of [-.20, .20]) {
    const shaft = new Mesh(new CylinderGeometry(.006, .006, .42, 64), yellow); shaft.rotation.x = Math.PI / 2; shaft.position.set(x, 6.75, 0); shaft.name = `lfTundish:wheelShaft:${x}`; shaft.userData = { origin: 'NEW_DESIGN', physical_role: 'axle', shaft_radius_m: .006 }; trolley.add(shaft); shafts.push(shaft);
    for (const side of [-1, 1]) {
      wheels.push(ring(trolley, `wheel:${x}:${side}`, .03, .006, .02, [x, 6.75, side * .18], 'wheel'));
      bearings.push(ring(trolley, `wheelBearing:${x}:${side}`, .012, .006, .014, [x, 6.75, side * .14], 'bearing'));
      box(trolley, `wheelBearingPost:${x}:${side}`, [.014, .028, .014], [x, 6.776, side * .14], 'bearing-post');
    }
  }
  for (const side of [-1, 1]) {
    box(trolley, `chassisSide:${side}`, [.50, .02, .025], [0, 6.80, side * .14], 'chassis');
    box(trolley, `chassisEnd:${side}`, [.02, .02, .255], [side * .24, 6.80, 0], 'chassis');
  }
  for (const side of [-1, 1]) {
    box(trolley, `hoistUpright:${side}`, [.025, .30, .025], [-.21, 6.96, side * .14], 'hoist-upright');
    box(trolley, `trackSideBracket:${side}`, [.0775, .025, .025], [-.18375, 7.1225, side * .14], 'track-bracket');
  }
  box(trolley, 'transverseTrack', [.05, .025, .68], [-.12, 7.1225, .18], 'cross-slide-track', yellow);
  const slideTop = box(crossSlide, 'capturedSlideTop', [.058, .01, .20], [-.116, 7.14, 0], 'captured-slide');
  const slideBottom = box(crossSlide, 'capturedSlideBottom', [.058, .01, .20], [-.116, 7.07, 0], 'captured-slide');
  box(crossSlide, 'capturedSlideSide', [.008, .06, .20], [-.091, 7.105, 0], 'captured-slide');
  const cables = [-1, 1].map(side => box(group, `hoistChain:${side}`, [.003, 1, .003], [0, 0, 0], 'hoist-chain', yellow));
  const underframe = box(cradle, 'lowerCrosshead', [.18, .02, .20], [-.08, -.15, 0], 'load-crosshead', yellow);
  for (const side of [-1, 1]) {
    box(cradle, `bearingUpright:${side}`, [.02, .12, .018], [-.12, -.08, side * .08], 'bearing-upright');
    box(cradle, `bearingBridge:${side}`, [.12, .014, .018], [-.05, -.027, side * .08], 'bearing-bridge');
    bearings.push(ring(cradle, `tiltBearing:${side}`, .02, .006, .018, [0, 0, side * .08], 'tilt-bearing'));
    const shaft = new Mesh(new CylinderGeometry(.006, .006, .035, 64), yellow); shaft.rotation.x = Math.PI / 2; shaft.position.set(0, 0, side * .0715); shaft.name = `lfTundish:tiltShaft:${side}`; shaft.userData = { origin: 'NEW_DESIGN', physical_role: 'tilt-shaft', shaft_radius_m: .006 }; pivot.add(shaft); shafts.push(shaft);
    box(pivot, `trunnionArm:${side}`, [.012, .008, .022], [0, -.004, side * .05], 'trunnion-arm', yellow);
  }
  const pads = [-1, 1].map(side => box(pivot, `bowlSupport:${side}`, [.1, .008, .008], [0, -.004, side * .035], 'bowl-support', yellow));
  const clamps = [-1, 1].flatMap(side => [-1, 1].map(end => box(pivot, `bowlClamp:${side}:${end}`, [.006, .012, .008], [end * .053, .006, side * .035], 'bowl-clamp', yellow)));
  for (const side of [-1, 1]) for (const end of [-1, 1]) {
    box(pivot, `clampGuideLeg:${side}:${end}`, [.005, .028, .008], [end * .0475, -.022, side * .035], 'clamp-guide');
    box(pivot, `clampGuideBase:${side}:${end}`, [.017, .006, .008], [end * .0535, -.039, side * .035], 'clamp-guide');
    box(pivot, `clampVerticalGuide:${side}:${end}`, [.006, .056, .008], [end * .059, -.008, side * .035], 'clamp-guide');
  }
  const apply = (frame: ReturnType<typeof sampleLfTundish>) => {
    const [x, , z] = frame.position_m, phase = frame.phase;
    trolley.position.set(phase === 'engage' || phase === 'extract' ? d.extract_x : x, 0, d.corridor_z);
    crossSlide.position.z = phase === 'engage' || phase === 'extract' ? 0 : z - d.corridor_z;
    const movingY = frame.cradle_y;
    cradle.position.set(phase === 'engage' || phase === 'extract' ? d.extract_x : x, movingY, phase === 'engage' || phase === 'extract' ? d.corridor_z : z); pivot.rotation.z = -frame.angle_rad;
    const clampFraction = phase === 'engage' || phase === 'extract' ? 0 : phase === 'bypass' ? frame.phase_fraction : 1;
    clamps.forEach(mesh => { mesh.position.y = -.02 + .026 * clampFraction; });
    wheels.forEach(wheel => { wheel.rotation.z = -(trolley.position.x - d.extract_x) / .03; });
    cables.forEach((mesh, i) => {
      const side = i === 0 ? -1 : 1, bottom = movingY - .02, top = 7.065;
      mesh.scale.y = top - bottom; mesh.position.set(cradle.position.x - .12, (bottom + top) / 2, cradle.position.z + side * .08);
    });
    group.updateWorldMatrix(true, true);
  };
  group.traverse(object => { object.userData = { ...object.userData, origin: 'NEW_DESIGN', authority: 'local_design', design_revision: d.revision, mass_capacity_kg: null }; });
  const support = (bowlBottom: Mesh, carrierOwned: boolean) => {
    group.updateWorldMatrix(true, true); bowlBottom.updateWorldMatrix(true, false);
    const padContacts = pads.map(pad => {
      const p = new Vector3(0, .5, 0).applyMatrix4(pad.matrixWorld), n = new Vector3(0, 1, 0).transformDirection(pad.matrixWorld);
      const hit = new Raycaster(p.clone().addScaledVector(n, -.001), n, 0, .002).intersectObject(bowlBottom)[0];
      return { pad_uuid: pad.uuid, floor_uuid: bowlBottom.uuid, triangle: hit?.faceIndex ?? null, point_m: hit?.point.toArray() ?? null, residual_m: hit ? hit.point.distanceTo(p) : null, valid: Boolean(hit && hit.point.distanceTo(p) < 1e-6) };
    });
    const wheelContacts = wheels.map(wheel => {
      const b = new Box3().setFromObject(wheel, true), p = new Vector3(b.getCenter(new Vector3()).x, b.min.y, b.getCenter(new Vector3()).z), rail = rails[wheel.position.z < 0 ? 0 : 1];
      const hit = rail ? new Raycaster(p.clone().add(new Vector3(0, .001, 0)), new Vector3(0, -1, 0), 0, .002).intersectObject(rail)[0] : null;
      return { wheel_uuid: wheel.uuid, rail_uuid: rail?.uuid, triangle: hit?.faceIndex ?? null, residual_m: hit ? Math.abs(hit.point.y - p.y) : null, valid: Boolean(hit && Math.abs(hit.point.y - p.y) < .00001) };
    });
    const chainContacts = cables.map(chain => {
      const b = new Box3().setFromObject(chain), center = b.getCenter(new Vector3()), hit = new Raycaster(new Vector3(center.x, b.max.y - .001, center.z), new Vector3(0, 1, 0), 0, .002).intersectObject(slideBottom)[0];
      return { chain_uuid: chain.uuid, captured_slide_uuid: slideBottom.uuid, triangle: hit?.faceIndex ?? null, residual_m: hit ? Math.abs(hit.point.y - b.max.y) : null, valid: Boolean(hit && Math.abs(hit.point.y - b.max.y) < 1e-6) };
    });
    const slideBounds = new Box3().setFromObject(slideTop), trackContact = Math.abs(slideBounds.min.y - 7.135) < 1e-6;
    return { valid: (!carrierOwned || padContacts.every(row => row.valid)) && wheelContacts.every(row => row.valid) && chainContacts.every(row => row.valid) && trackContact, mode: carrierOwned ? 'NEW_GANTRY_CHAIN_TRUNNION_CRADLE' : 'EXISTING_LF_CARRIER_FORKS', pad_contacts: padContacts, wheel_contacts: wheelContacts, chain_contacts: chainContacts, captured_slide_contact: trackContact, foundations: feet.map(row => ({ mesh_uuid: row.mesh.uuid, source_uuid: row.source_uuid, floor_y: row.floor_y })), tower_xs: towerXs, maximum_tower_span_m: Math.max(...towerXs.slice(1).map((x, i) => x - (towerXs[i] ?? x))), underframe_uuid: underframe.uuid, clamps: clamps.map(mesh => mesh.uuid), shaft_bores: bearings.map(mesh => ({ mesh_uuid: mesh.uuid, bore_radius_m: mesh.userData.bore_radius_m })) };
  };
  return { group, fixed, trolley, cradle, pivot, rails, wheels, shafts, bearings, pads, cables, apply, support };
}
