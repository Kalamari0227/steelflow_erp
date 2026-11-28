import { Box3, BoxGeometry, DoubleSide, ExtrudeGeometry, Group, Mesh, MeshStandardMaterial, Path, Raycaster, Shape, Vector3 } from 'three';
import { BOF_PROCESS_DESIGN as d, BofProcessGeometryError } from './bofProcessDesign';

type Point = readonly [number, number, number];
export function buildBofProcessHardware(nativeBOF: Group, floorY: number) {
  const group = new Group(); group.name = 'bofProcessNewBottomDischarge'; group.userData = { origin: 'NEW_DESIGN', authority: 'local_design' };
  const steel = new MeshStandardMaterial({ color: '#667580', metalness: .5, roughness: .6, side: DoubleSide });
  const lining = new MeshStandardMaterial({ color: '#a97e59', roughness: .85, side: DoubleSide });
  const drive = new MeshStandardMaterial({ color: '#d5a747', metalness: .4, roughness: .5, side: DoubleSide });
  const box = (name: string, size: Point, at: Point, material = steel) => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), material); mesh.name = name; mesh.scale.fromArray(size); mesh.position.fromArray(at); mesh.userData.origin = 'NEW_DESIGN'; group.add(mesh); return mesh;
  };
  const slot = new Box3(new Vector3(d.x + d.slot.x_min, floorY - d.slot.depth, d.z - d.slot.z_half), new Vector3(d.x + d.slot.x_max, floorY + .001, d.z + d.slot.z_half));
  const outline = new Shape(); outline.moveTo(-d.gate_length / 2, -d.gate_width / 2).lineTo(d.gate_length / 2, -d.gate_width / 2).lineTo(d.gate_length / 2, d.gate_width / 2).lineTo(-d.gate_length / 2, d.gate_width / 2).closePath();
  const aperture = new Path(); aperture.moveTo(-d.gate_stroke - .004, -.004).lineTo(-d.gate_stroke + .004, -.004).lineTo(-d.gate_stroke + .004, .004).lineTo(-d.gate_stroke - .004, .004).closePath(); outline.holes.push(aperture);
  const gate = new Mesh(new ExtrudeGeometry(outline, { depth: d.gate_thickness, bevelEnabled: false }), drive); gate.rotation.x = -Math.PI / 2; gate.position.set(d.x, floorY - d.gate_thickness, d.z); gate.name = 'bofProcessInletGate'; gate.userData.origin = 'NEW_DESIGN'; group.add(gate);
  const guides: Mesh[] = [];
  const guideLength = d.slot.x_max - d.slot.x_min, guideX = d.x + (d.slot.x_min + d.slot.x_max) / 2;
  for (const side of [-1, 1]) {
    guides.push(box(`bofProcessGateGuide:${side}`, [guideLength, .003, .00075], [guideX, floorY - .0015, d.z + side * .007625]));
    guides.push(box(`bofProcessGateSlidingSeal:${side}`, [guideLength, .003, .00025], [guideX, floorY - .0015, d.z + side * .007125], lining));
    guides.push(box(`bofProcessGateLedge:${side}`, [guideLength, .001, .002], [guideX, floorY - .0035, d.z + side * .006]));
    box(`bofProcessActuatorSide:${side}`, [.044, .003, .0005], [d.x + d.actuator_center_x, floorY - .0015, d.z + side * .002]);
    box(`bofProcessActuatorCap:${side}`, [.044, .0005, .0035], [d.x + d.actuator_center_x, floorY - .0015 + side * .00125, d.z]);
  }
  box('bofProcessActuatorStand', [.044, .001, .0045], [d.x + d.actuator_center_x, floorY - .0035, d.z]);
  gate.geometry.computeBoundingBox();
  if (!gate.geometry.boundingBox) throw new BofProcessGeometryError('실제 gate 끝면 누락');
  const shaftOffset = gate.geometry.boundingBox.max.x + .039 / 2;
  const shaft = box('bofProcessGateShaft', [.039, .0015, .0015], [d.x + shaftOffset, floorY - .0015, d.z]);
  const receiverFloor = box('bofProcessReceiverFloor', [.1, .02, .1], [d.x, d.receiver_floor_y - .01, d.z], lining);
  const bowlMeshes = [receiverFloor];
  for (const side of [-1, 1]) {
    bowlMeshes.push(box(`bofProcessLadleWallX:${side}`, [.01, .08, .1], [d.x + side * .045, .54, d.z], lining));
    bowlMeshes.push(box(`bofProcessLadleWallZ:${side}`, [.08, .08, .01], [d.x, .54, d.z + side * .045], lining));
  }
  const foundation = nativeBOF.getObjectByName('foundation');
  if (!(foundation instanceof Mesh)) throw new BofProcessGeometryError('원본 foundation 누락');
  foundation.updateWorldMatrix(true, false);
  const footContacts: { readonly name: string; readonly foundation_uuid: string; readonly samples: readonly { readonly point_m: number[]; readonly normal: number[]; readonly triangle: number | null }[]; readonly residual_m: number }[] = [];
  for (const dx of [-.038, .038]) for (const dz of [-.038, .038]) {
    const hits = [-.011, 0, .011].flatMap(x => [-.011, 0, .011].map(z => new Raycaster(new Vector3(d.x + dx + x, .4, d.z + dz + z), new Vector3(0, -1, 0), 0, .4).intersectObject(foundation)[0]));
    const first = hits[0];
    if (!first || hits.some(hit => !hit || (hit.face?.normal.y ?? 0) < .99 || Math.abs(hit.point.y - first.point.y) > 1e-6)) throw new BofProcessGeometryError('래들 받침 3×3 실제 기초 접촉 불일치');
    const y = first.point.y, name = `bofProcessFoot:${dx}:${dz}`;
    box(name, [.022, .012, .022], [d.x + dx, y + .006, d.z + dz]);
    box(`bofProcessLeg:${dx}:${dz}`, [.012, .48 - y - .012, .012], [d.x + dx, (.48 + y + .012) / 2, d.z + dz]);
    footContacts.push({ name, foundation_uuid: foundation.uuid, samples: hits.flatMap(hit => hit ? [{ point_m: hit.point.toArray(), normal: hit.face?.normal.toArray() ?? [], triangle: hit.faceIndex ?? null }] : []), residual_m: Math.max(...hits.map(hit => hit ? Math.abs(hit.point.y - y) : Infinity)) });
  }
  group.updateMatrixWorld(true);
  const floorHit = new Raycaster(new Vector3(d.x, .57, d.z), new Vector3(0, -1, 0), 0, .1).intersectObject(receiverFloor)[0];
  if (!floorHit || Math.abs(floorHit.point.y - d.receiver_floor_y) > 1e-9) throw new BofProcessGeometryError('실제 래들 내부 바닥 불일치');
  return { group, gate, shaft, guides, slot, floorY, receiverFloor, bowlMeshes, receiverFloorY: floorHit.point.y, footContacts, receiverFloorContact: { mesh_uuid: receiverFloor.uuid, triangle: floorHit.faceIndex ?? null, point_m: floorHit.point.toArray() },
    applyGate: (fraction: number) => { const stroke = Math.max(0, Math.min(1, fraction)) * d.gate_stroke; gate.position.x = d.x + stroke; shaft.position.x = d.x + shaftOffset + stroke; group.updateMatrixWorld(true); },
  };
}
