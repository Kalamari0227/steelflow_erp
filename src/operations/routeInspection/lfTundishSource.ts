import { Group, Mesh, Quaternion, Raycaster, Vector3 } from 'three';
import type { Object3D } from 'three';
import { LF_TUNDISH_DESIGN as d, LfTundishGeometryError } from './lfTundishDesign';
import { castStrandMatrixPreserved } from './castStrandNative';

export function resolveLfTundishSource(world: Object3D) {
  const candidates: Group[] = [];
  world.traverse(object => { if (object instanceof Group && object.userData.ownerIds?.includes('CAST-SLAB') && object.userData.sourceSha256 === d.source_cast_sha256) candidates.push(object); });
  const root = candidates[0];
  if (candidates.length !== 1 || !root || root.getWorldPosition(new Vector3()).distanceTo(new Vector3(542, 0, 10)) > 1e-9 || root.getWorldScale(new Vector3()).distanceTo(new Vector3(1, 1, 1)) > 1e-9 || root.getWorldQuaternion(new Quaternion()).angleTo(new Quaternion()) > 1e-9) throw new LfTundishGeometryError('단일 원본 CAST-SLAB SHA·배치·축척 필요');
  root.updateWorldMatrix(true, true);
  const meshes: Mesh[] = [];
  root.traverse(object => { if (object instanceof Mesh && !object.name.endsWith('_contact') && !object.name.startsWith('axis_')) meshes.push(object); });
  const floor = root.getObjectByName('tundish');
  if (!(floor instanceof Mesh)) throw new LfTundishGeometryError('원본 tundish mesh 필요');
  const contacts = [538.60, 538.625, 538.65, 538.675, 538.70].flatMap(x => [9.95, 9.975, 10, 10.025, 10.05].map(z => {
    const hit = new Raycaster(new Vector3(x, 7.25, z), new Vector3(0, -1, 0), 0, 2).intersectObjects(meshes, false)[0];
    if (!hit || hit.object !== floor || !hit.face || hit.faceIndex == null || Math.abs(hit.point.y - d.receiver_floor_y) > 1e-7 || hit.face.normal.clone().transformDirection(floor.matrixWorld).y < .999) throw new LfTundishGeometryError('실제 바닥 패치·개방 유로·중앙 노즐 회피 불일치');
    return { mesh_uuid: floor.uuid, geometry_uuid: floor.geometry.uuid, triangle: hit.faceIndex, point_m: hit.point.toArray(), normal: hit.face.normal.clone().transformDirection(floor.matrixWorld).toArray() };
  }));
  const pins = meshes.map(mesh => ({ mesh, geometry: mesh.geometry, material: mesh.material, matrix: mesh.matrixWorld.clone() }));
  const preserved = () => { root.updateWorldMatrix(true, true); return pins.every(pin => pin.mesh.geometry === pin.geometry && pin.mesh.material === pin.material && castStrandMatrixPreserved(pin.mesh, pin.matrix)); };
  return { root, floor, meshes, contacts, preserved, sha256: d.source_cast_sha256, floor_y: contacts[0]?.point_m[1] ?? NaN };
}
export type LfTundishSource = ReturnType<typeof resolveLfTundishSource>;
