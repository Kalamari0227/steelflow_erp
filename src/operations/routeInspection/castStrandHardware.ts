import { Box3, BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from 'three';
import type { Object3D } from 'three';
import { CAST_STRAND_DESIGN as d, CastStrandGeometryError } from './castStrandDesign';
import type { sampleCastStrand } from './castStrandState';

export function buildCastStrandHardware(source: { readonly root: Object3D; readonly support: Mesh }) {
  const group = new Group(); group.name = 'castStrandLocalSupportAndCarrier'; group.userData = { authority: 'local_design', routeSceneKind: 'moving-solid' };
  const steel = new MeshStandardMaterial({ color: '#578c9a', metalness: .65, roughness: .35 }), grip = new MeshStandardMaterial({ color: '#eac34c', roughness: .5 });
  const parts: Mesh[] = [], plate: Mesh[] = [], rails: Mesh[] = [], anchors: { readonly mesh: Mesh; readonly native: Mesh }[] = [];
  const box = (name: string, size: readonly [number, number, number], at: readonly [number, number, number]) => {
    const mesh = new Mesh(new BoxGeometry(...size), name.includes('pickup') ? grip : steel); mesh.name = `castStrand:${name}`; mesh.position.fromArray(at);
    mesh.userData = { authority: 'local_design', physical_role: name }; group.add(mesh); parts.push(mesh); return mesh;
  };
  const nativeBounds = new Box3().setFromObject(source.support, true), bounds = nativeBounds.clone(), x = d.initial_center_m[0], z = d.initial_center_m[2];
  bounds.min.x += .04; bounds.max.x -= .04; bounds.min.z += .04; bounds.max.z -= .04;
  const upper = new Raycaster(new Vector3(x, nativeBounds.max.y + .01, z), new Vector3(0, -1, 0), 0, .3).intersectObject(source.support)[0];
  const lower = new Raycaster(new Vector3(x, nativeBounds.min.y - .01, z), new Vector3(0, 1, 0), 0, .3).intersectObject(source.support)[0];
  if (!upper || !lower) throw new CastStrandGeometryError('원본 지지판 실제 중앙 상·하면 필요');
  bounds.min.y = lower.point.y; bounds.max.y = upper.point.y;
  const slab = (name: string, a: Vector3, b: Vector3) => plate.push(box(name, [b.x - a.x, b.y - a.y, b.z - a.z], a.clone().add(b).multiplyScalar(.5).toArray()));
  slab('slottedPlateLeft', bounds.min, new Vector3(x - d.slot_x_m / 2, bounds.max.y, bounds.max.z));
  slab('slottedPlateRight', new Vector3(x + d.slot_x_m / 2, bounds.min.y, bounds.min.z), bounds.max);
  slab('slottedPlateBack', new Vector3(x - d.slot_x_m / 2, bounds.min.y, bounds.min.z), new Vector3(x + d.slot_x_m / 2, bounds.max.y, z - d.slot_z_m / 2));
  slab('slottedPlateFront', new Vector3(x - d.slot_x_m / 2, bounds.min.y, z + d.slot_z_m / 2), new Vector3(x + d.slot_x_m / 2, bounds.max.y, bounds.max.z));
  const trayGuides = [-1, 1].map(side => box(`traySideGuide:${side}`, [.006, .015, .40], [x + side * .063, bounds.max.y + .0075, z + .12]));
  for (const side of [-1, 1]) {
    let tower: Mesh | null = null;
    source.root.traverse(object => { if (object instanceof Mesh && object.userData.semantic_id === `casting_tower_-2.6_${side * 1.35}`) tower = object; });
    const native: Mesh | null = tower;
    if (!native) throw new CastStrandGeometryError('실제 원본 casting tower 지지면 필요');
    const nativeBounds = new Box3().setFromObject(native, true), towerZ = nativeBounds.getCenter(new Vector3()).z, innerZ = z + side * .10;
    const endX = nativeBounds.min.x, startX = x + .11;
    const arm = box(`nativeTowerMountedArm:${side}`, [endX - startX, .016, .02], [(startX + endX) / 2, 5.48, towerZ]); anchors.push({ mesh: arm, native });
    const railSeatZ = innerZ - side * .007;
    box(`overheadCrossArm:${side}`, [.016, .016, Math.abs(towerZ - railSeatZ)], [startX, 5.48, (towerZ + railSeatZ) / 2]);
    for (const edge of [-1, 1]) rails.push(box(`openRodRail:${side}:${edge}`, [.15, .008, .003], [x + .045, 5.484, innerZ + edge * .005]));
  }
  const wrist = new Group(); wrist.name = 'castStrandPositivePickupWrist'; group.add(wrist);
  const pads = [-1, 1].map(side => box(`pickupVacuumShoe:${side}`, [.08, .004, .008], [0, .0024, side * .035]));
  const stems = [-1, 1].map(side => box(`pickupShoeStem:${side}`, [.008, .0006, .008], [0, .0047, side * .035]));
  const header = box('pickupWristHeader', [.008, .004, .118], [0, .007, 0]); wrist.add(...pads, ...stems, header);
  const pivots = [-1, 1].map(side => {
    const geometry = new CylinderGeometry(.002, .002, .006, 40); geometry.rotateX(Math.PI / 2);
    const mesh = new Mesh(geometry, steel); mesh.name = `castStrand:pickupWristPivot:${side}`; mesh.position.set(0, .009, side * .057); wrist.add(mesh); parts.push(mesh); return mesh;
  });
  const rods = [-1, 1].map(side => box(`telescopicPickupRod:${side}`, [.004, .5, .004], [x, 5, z + side * .057]));
  const upperRods = [-1, 1].map(side => box(`outerNozzleClearRod:${side}`, [.004, .496, .004], [x, 5.24, z + side * .10]));
  const bridges = [-1, 1].map(side => box(`belowNozzleDoglegBridge:${side}`, [.006, .004, .047], [x, 4.99, z + side * .0785]));
  const carriages = [-1, 1].map(side => box(`pickupRailCarriage:${side}`, [.014, .004, .018], [x, 5.49, z + side * .10]));
  const apply = (frame: ReturnType<typeof sampleCastStrand>) => {
    wrist.position.fromArray(frame.position_m); wrist.rotation.set(0, 0, frame.angle_rad);
    const approach = .012 * (1 - frame.grip_fraction);
    const headerTop = frame.angle_rad === 0 ? Math.max(.009, 4.875 - frame.position_m[1]) : .009;
    pads.forEach(mesh => { mesh.position.y = .0024 + approach; });
    stems.forEach(mesh => { const bottom = .0044 + approach, top = headerTop - .004; mesh.scale.y = (top - bottom) / .0006; mesh.position.y = (top + bottom) / 2; });
    header.position.y = headerTop - .002; pivots.forEach(mesh => { mesh.position.y = headerTop; });
    group.updateWorldMatrix(true, true);
    rods.forEach((rod, index) => {
      const bottom = new Vector3(0, headerTop, (index === 0 ? -1 : 1) * .057).applyMatrix4(wrist.matrixWorld), top = 4.988;
      rod.scale.y = (top - bottom.y) / .5; rod.position.set(bottom.x, (top + bottom.y) / 2, bottom.z);
      const carriage = carriages[index]; if (carriage) carriage.position.x = bottom.x;
      const upper = upperRods[index], bridge = bridges[index]; if (upper) upper.position.x = bottom.x; if (bridge) bridge.position.x = bottom.x;
    });
    group.updateWorldMatrix(true, true);
  };
  return { group, parts, plate, trayGuides, anchors, rails, wrist, pads, stems, header, pivots, rods, upperRods, bridges, carriages, apply, source_support_bounds: bounds };
}
export type CastStrandHardware = ReturnType<typeof buildCastStrandHardware>;
