import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { sampleCastStrandReceiverGuide } from './castStrandReceiverGuideState';

export const RECEIVER_GUIDE_DESIGN = {
  center_m: [538.4539302765298, 4.204376438051706, 10],
  tangent: [.16486345119522827, -.9863164007862785, 0], normal: [.9863164007862785, .16486345119522827, 0],
  waypoints_m: [[0, 0, 0], [.03297269023904566, -.1972632801572557, 0], [.2105096423805758, -.16758785894211461, 0],
    [.30852333603626897, -.7539671495210459, 0], [.25907071360019085, -.762233188693635, 0]],
  pad_stroke_m: .0003,
} as const;
type Triple = readonly [number, number, number];
export function buildCastStrandReceiverGuideHardware() {
  const d = RECEIVER_GUIDE_DESIGN, t = new Vector3(...d.tangent), n = new Vector3(...d.normal), center = new Vector3(...d.center_m);
  const group = new Group(); group.name = 'castStrandNewLocalReceiverGuide'; group.userData = { authority: 'local_design', routeSceneKind: 'moving-solid' };
  const steel = new MeshStandardMaterial({ color: '#43bdaf', metalness: .6, roughness: .35 });
  const parts: Mesh[] = [], moving: Mesh[] = [], fixed: Mesh[] = [], seams: { readonly a: Mesh; readonly b: Mesh; readonly kind: string; readonly radius_m: number; readonly point: () => Vector3 }[] = [];
  const at = (u: number, v: number, w: number) => center.clone().addScaledVector(t, u).addScaledVector(n, v).add(new Vector3(0, 0, w));
  const pocketBox = (name: string, dimensions: Triple, local: Triple) => {
    const mesh = new Mesh(new BoxGeometry(...dimensions), steel); mesh.name = `castStrandGuide:${name}`;
    mesh.rotation.z = Math.atan2(t.y, t.x); mesh.position.copy(at(...local));
    mesh.userData = { authority: 'local_design', physical_role: name }; group.add(mesh); parts.push(mesh); moving.push(mesh); return mesh;
  };
  const joint = (a: Mesh, b: Mesh, detail: { readonly kind: string; readonly point: () => Vector3 }) => seams.push({ a, b, ...detail, radius_m: .02 });
  const pockets = [-1, 1].map(side => {
    const w = side * .020;
    const back = pocketBox(`backBearing:${side}`, [.004, .001, .008], [.041, -.0009, w]);
    const spine = pocketBox(`rearSpine:${side}`, [.007, .001, .008], [.0465, -.0009, w]);
    const front = pocketBox(`frontBrace:${side}`, [.004, .002, .008], [.048, .0014, w]);
    const floor = pocketBox(`bottomStop:${side}`, [.002, .0028, .008], [.051, 0, w]);
    const arm = pocketBox(`pocketConnectingArm:${side}`, [.004, .030, .008], [.052, .015, w]);
    joint(back, spine, { kind: 'back bearing to rear spine', point: () => back.localToWorld(new Vector3(.002, 0, 0)) }); joint(spine, floor, { kind: 'rear spine to bottom stop', point: () => spine.localToWorld(new Vector3(.0035, 0, 0)) });
    joint(front, floor, { kind: 'front brace to bottom stop', point: () => front.localToWorld(new Vector3(.002, 0, 0)) }); joint(floor, arm, { kind: 'bottom stop to bolted connecting arm', point: () => floor.localToWorld(new Vector3(0, .0007, 0)) });
    return { back, spine, front, floor, arm, w };
  });
  const crossbar = pocketBox('loadCrossbar', [.006, .006, 1.690], [.056, .020, 0]);
  pockets.forEach(pocket => joint(pocket.arm, crossbar, { kind: 'bolted pocket arm to crossbar', point: () => pocket.arm.localToWorld(new Vector3(.0015, .005, 0)) }));
  const worldBox = (name: string, dimensions: Triple, position: Triple) => {
    const mesh = new Mesh(new BoxGeometry(...dimensions), steel); mesh.name = `castStrandGuide:${name}`; mesh.position.fromArray(position);
    mesh.userData = { authority: 'local_design', physical_role: name }; group.add(mesh); parts.push(mesh); return mesh;
  };
  const actuators = [-1, 1].map(side => {
    const z = 10 + side * .84;
    const rail = worldBox(`fixedScrewRail:${side}`, [.006, 1.340, .006], [538.950, 3.98, z]);
    const cap = worldBox(`boltedReplacementPlateMount:${side}`, [.070, .010, .020], [538.925, 4.645, z]); fixed.push(rail, cap);
    const carriage = worldBox(`brakedScrewCarriage:${side}`, [.008, .016, .010], [538.943, 4, z]);
    const arm = worldBox(`horizontalExtensionStage:${side}`, [1, .006, .006], [538.7, 4, z]);
    joint(rail, cap, { kind: 'bolted rail to mounting cap', point: () => new Vector3(538.950, 4.645, z) }); joint(carriage, rail, { kind: 'moment-constrained screw carriage with holding brake', point: () => new Vector3(538.947, carriage.position.y, z) });
    joint(arm, carriage, { kind: 'driven horizontal stage to carriage', point: () => new Vector3(538.939, carriage.position.y, z) }); joint(crossbar, arm, { kind: 'bolted crossbar endpoint to extension stage', point: () => crossbar.getWorldPosition(new Vector3()).add(new Vector3(0, 0, side * .84)) });
    return { rail, cap, carriage, arm, side };
  });
  const home = moving.map(mesh => ({ mesh, position: mesh.position.clone() }));
  const routeDelta = (time: number) => {
    const sample = sampleCastStrandReceiverGuide(time), delta = new Vector3();
    sample.leg_fractions.forEach((fraction, index) => {
      const a = d.waypoints_m[index], b = d.waypoints_m[index + 1];
      if (a && b) delta.add(new Vector3(...b).sub(new Vector3(...a)).multiplyScalar(fraction * fraction * (3 - 2 * fraction)));
    });
    return delta;
  };
  const apply = (time: number) => {
    const sample = sampleCastStrandReceiverGuide(time), delta = routeDelta(time), insertion = t.clone().multiplyScalar(.020 * (1 - sample.deploy_fraction));
    home.forEach(({ mesh, position }) => mesh.position.copy(position).add(delta).add(insertion));
    actuators.forEach(({ arm, carriage, side }) => {
      const endpoint = crossbar.position.clone().add(new Vector3(0, 0, side * .84)), length = 538.939 - endpoint.x;
      arm.position.set((endpoint.x + 538.939) / 2, endpoint.y, endpoint.z); arm.scale.x = length;
      carriage.position.y = endpoint.y;
    });
    group.updateWorldMatrix(true, true); return { ...sample, delta, insertion };
  };
  const applyTerminalOffset = (offset: Vector3) => {
    apply(25);
    moving.forEach(mesh => mesh.position.add(offset));
    actuators.forEach(({ arm, carriage, side }) => {
      const endpoint = crossbar.position.clone().add(new Vector3(0, 0, side * .84)), length = 538.939 - endpoint.x;
      if (length <= 0 || endpoint.y < 3.318 || endpoint.y > 4.642) throw new RangeError('Old guide terminal drive stroke exceeded');
      arm.position.set((endpoint.x + 538.939) / 2, endpoint.y, endpoint.z); arm.scale.x = length; carriage.position.y = endpoint.y;
    });
    group.updateWorldMatrix(true, true);
  };
  return { group, parts, moving, fixed, pockets, crossbar, actuators, seams, apply, applyTerminalOffset, routeDelta, at };
}
export type CastStrandReceiverGuideHardware = ReturnType<typeof buildCastStrandReceiverGuideHardware>;
