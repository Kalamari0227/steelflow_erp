import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { buildG08NativeAnchorBodies } from './castStrandG08NativeAnchor';
import type { G08NativeAnchorBinding } from './castStrandG08NativeAnchor';
import { CastStrandGeometryError } from './castStrandDesign';
import { CAST_STRAND_G08_FRAME as frame, CAST_STRAND_G08_PROGRAM, sampleCastStrandG08 } from './castStrandG08Program';
import type { CastStrandG08Triple } from './castStrandG08Program';

export type CastStrandG08Joint = {
  readonly a: Mesh; readonly b: Mesh; readonly kind: string; readonly radius_m: number; readonly point: () => Vector3;
};
export function buildCastStrandG08Hardware(binding: G08NativeAnchorBinding) {
  const center = new Vector3(...frame.center_m), t = new Vector3(...frame.tangent), n = new Vector3(...frame.normal);
  const group = new Group(); group.name = 'castStrandG08IndependentSeatedReceiver';
  group.userData = { authority: 'local_design', routeSceneKind: 'moving-solid', program_revision: CAST_STRAND_G08_PROGRAM.revision };
  const steel = new MeshStandardMaterial({ color: '#427f9b', metalness: .72, roughness: .32 });
  const bearing = new MeshStandardMaterial({ color: '#c7d4d9', metalness: .8, roughness: .25 });
  const drive = new MeshStandardMaterial({ color: '#d89b42', metalness: .5, roughness: .38 });
  const parts: Mesh[] = [], moving: Mesh[] = [], fixed: Mesh[] = [], joints: CastStrandG08Joint[] = [];
  const at = (u: number, v: number, w: number) => center.clone().addScaledVector(t, u).addScaledVector(n, v).add(new Vector3(0, 0, w));
  const box = (name: string, size: CastStrandG08Triple, position: Vector3, oriented = true, role = name) => {
    const mesh = new Mesh(new BoxGeometry(...size), /Bearing|Brace|Stop/.test(name) ? bearing : /Rail|Carriage|Slide|Extension|DrivePod/.test(name) ? drive : steel);
    mesh.name = `castStrandG08:${name}`; mesh.position.copy(position); if (oriented) mesh.rotation.z = Math.atan2(t.y, t.x);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.userData = { authority: 'local_design', physical_role: role, routeSceneKind: 'moving-solid' }; group.add(mesh); parts.push(mesh); return mesh;
  };
  const pocketBox = (name: string, size: CastStrandG08Triple, local: CastStrandG08Triple, role?: string) => { const mesh = box(name, size, at(...local), true, role); moving.push(mesh); return mesh; };
  const joint = (a: Mesh, b: Mesh, point: () => Vector3, kind: string, radius_m = .009) => joints.push({ a, b, point, kind, radius_m });
  const pockets = [-1, 1].map(side => {
    const w = side * .038;
    const back = pocketBox(`backBearing:${side}`, [.004, .001, .008], [.041, -.0009, w]);
    const spine = pocketBox(`rearSpine:${side}`, [.007, .001, .008], [.0465, -.0009, w]);
    const front = pocketBox(`frontBrace:${side}`, [.004, .002, .008], [.048, .0014, w]);
    const floor = pocketBox(`bottomStop:${side}`, [.002, .0028, .008], [.051, 0, w]);
    const link = pocketBox(`frontLink:${side}`, [.004, .0048, .008], [.048, .0048, w]);
    const upright = pocketBox(`upright:${side}`, [.110, .004, .008], [-.005, .0092, w]);
    const shoeBottom = pocketBox(`shoeBottom:${side}`, [.002, .010, .008], [-.061, .0092, w]);
    const shoeTop = pocketBox(`shoeTop:${side}`, [.002, .010, .008], [-.069, .0092, w]);
    const shoeRear = pocketBox(`shoeRear:${side}`, [.006, .002, .008], [-.065, .0052, w]);
    const shoeFront = pocketBox(`shoeFront:${side}`, [.006, .002, .008], [-.065, .0132, w]);
    const axialDrivePod = pocketBox(`axialDrivePod:${side}`, [.004, .004, .008], [-.072, .0092, w], 'braked axial screw motor carried by four-face captured crossbar trolley');
    const axialSlide = pocketBox(`axialSlide:${side}`, [.004, .004, .030], [.043, .0052, side * .048], 'braked axial linear cartridge: housing, drive and captive guided slider');
    const stop = pocketBox(`axialStop:${side}`, [.004, .0036, .002], [.043, .0014, side * .051]);
    joint(back, spine, () => back.localToWorld(new Vector3(.002, 0, 0)), 'bearing/spine butt joint');
    joint(spine, floor, () => spine.localToWorld(new Vector3(.0035, 0, 0)), 'spine/floor butt joint');
    joint(front, floor, () => front.localToWorld(new Vector3(.002, 0, 0)), 'front/floor butt joint');
    joint(front, link, () => front.localToWorld(new Vector3(0, .001, 0)), 'front/link butt joint');
    joint(link, upright, () => link.localToWorld(new Vector3(0, .0024, 0)), 'link/upright butt joint');
    joint(upright, shoeBottom, () => upright.localToWorld(new Vector3(-.055, 0, 0)), 'upright bolted to captured axial carriage');
    joint(shoeBottom, shoeRear, () => shoeRear.localToWorld(new Vector3(.003, 0, 0)), 'bottom/rear keyed sleeve butt joint');
    joint(shoeBottom, shoeFront, () => shoeFront.localToWorld(new Vector3(.003, 0, 0)), 'bottom/front keyed sleeve butt joint');
    joint(shoeTop, shoeRear, () => shoeRear.localToWorld(new Vector3(-.003, 0, 0)), 'top/rear keyed sleeve butt joint');
    joint(shoeTop, shoeFront, () => shoeFront.localToWorld(new Vector3(-.003, 0, 0)), 'top/front keyed sleeve butt joint');
    joint(shoeTop, axialDrivePod, () => shoeTop.localToWorld(new Vector3(-.001, 0, 0)), 'axial motor mounted on captured sleeve');
    joint(axialSlide, upright, () => axialSlide.localToWorld(new Vector3(0, .002, -side * .010)), 'axial drive cartridge bolted to upright');
    joint(stop, axialSlide, () => stop.localToWorld(new Vector3(0, .0018, 0)), 'captive axial stop in actual drive cartridge');
    return { side, w, back, spine, front, floor, link, upright, shoeBottom, shoeTop, shoeRear, shoeFront, axialDrivePod, axialSlide, stop };
  });
  const crossbar = pocketBox('topCrossbar', [.006, .006, 1.650], [-.065, .0092, 0]);
  pockets.forEach(p => {
    joint(p.shoeBottom, crossbar, () => p.shoeBottom.localToWorld(new Vector3(-.001, 0, 0)), 'bottom captured crossbar bearing');
    joint(p.shoeTop, crossbar, () => p.shoeTop.localToWorld(new Vector3(.001, 0, 0)), 'top captured crossbar bearing');
    joint(p.shoeRear, crossbar, () => p.shoeRear.localToWorld(new Vector3(0, .001, 0)), 'rear captured crossbar bearing');
    joint(p.shoeFront, crossbar, () => p.shoeFront.localToWorld(new Vector3(0, -.001, 0)), 'front captured crossbar bearing');
  });
  const anchor = buildG08NativeAnchorBodies(binding); group.add(anchor.group); parts.push(...anchor.parts); fixed.push(...anchor.fixed);
  const actuators = [-1, 1].map(side => {
    const z = 10 + side * .815;
    const clamp = anchor.stems.find(row => row.side === side);
    if (!clamp) throw new CastStrandGeometryError('G08 actual native integral direct stem required');
    const rail = clamp.stem;
    const carriage = box(`motorBrakeCarriage:${side}`, [.008, .016, .010], new Vector3(538.913, 4, z), false, 'motor-driven screw carriage, holding brake and moment constrained bearing');
    const extension = box(`horizontalExtension:${side}`, [1, .006, .006], new Vector3(538.8, 4, z), false, 'driven telescopic horizontal link with rigid end bearings');
    const stemPoint = () => new Vector3(538.917, carriage.position.y, z);
    joint(carriage, rail, stemPoint, 'braked screw trolley/rail bearing');
    joint(extension, carriage, () => new Vector3(538.916, carriage.position.y, z), 'telescopic drive end bearing');
    joint(extension, crossbar, () => crossbar.getWorldPosition(new Vector3()).add(new Vector3(0, 0, side * .815)), 'horizontal link to crossbar end bearing');
    return { side, rail, anchor: clamp, carriage, extension, stemPoint };
  });
  const home = moving.map(mesh => ({ mesh, position: mesh.position.clone() }));
  const apply = (time: number) => {
    const path = sampleCastStrandG08(time), delta = n.clone().multiplyScalar(path.travel_m).add(new Vector3(path.park_x_m, path.park_y_m, 0));
    home.forEach(({ mesh, position }) => mesh.position.copy(position).add(delta));
    pockets.forEach(p => {
      for (const mesh of [p.back, p.spine, p.front, p.floor, p.link, p.upright, p.shoeBottom, p.shoeTop, p.shoeRear, p.shoeFront, p.axialDrivePod, p.axialSlide, p.stop]) mesh.position.z += p.side * path.insertion_m;
      p.stop.position.z += p.side * path.axial_gap_m;
    });
    actuators.forEach(({ side, extension, carriage }) => {
      const endpoint = crossbar.position.clone().add(new Vector3(0, 0, side * .815)), end = 538.916;
      extension.position.set((endpoint.x + end) / 2, endpoint.y, endpoint.z); extension.scale.x = end - endpoint.x;
      carriage.position.y = endpoint.y;
    });
    group.updateWorldMatrix(true, true); return path;
  };
  apply(0);
  return { group, parts, moving, dynamic: [...moving, ...actuators.flatMap(row => [row.carriage, row.extension])], fixed, anchor, pockets, crossbar, actuators, joints, apply, at };
}
export type CastStrandG08Hardware = ReturnType<typeof buildCastStrandG08Hardware>;
