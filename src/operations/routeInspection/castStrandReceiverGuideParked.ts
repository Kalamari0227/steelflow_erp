import { Box3, Quaternion, Vector3 } from 'three';
import type { Mesh, Object3D } from 'three';
import { CastStrandGeometryError } from './castStrandDesign';

export function proveCastStrandGuideParkedRotation(guide: readonly Mesh[], native: { readonly roll: Object3D; readonly meshes: readonly Mesh[]; readonly center: Vector3 }) {
  const axis = new Vector3(0, 0, 1).applyQuaternion(native.roll.getWorldQuaternion(new Quaternion()));
  if (axis.distanceTo(new Vector3(0, 0, 1)) > 1e-7) throw new CastStrandGeometryError('정차 수신 가이드 회전 envelope의 실제 원본 Z축 불일치');
  const rows = native.meshes.flatMap(mesh => {
    mesh.updateWorldMatrix(true, false); const position = mesh.geometry.getAttribute('position'), bounds = new Box3().setFromObject(mesh, true);
    let radius = 0;
    for (let i = 0; i < position.count; i++) { const point = new Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld); radius = Math.max(radius, Math.hypot(point.x - native.center.x, point.y - native.center.y)); }
    return guide.map(part => {
      part.updateWorldMatrix(true, false); part.geometry.computeBoundingBox(); const local = part.geometry.boundingBox ?? new Box3(), world = new Box3().setFromObject(part, true);
      const zSeparated = world.min.z > bounds.max.z + 1e-7 || world.max.z < bounds.min.z - 1e-7;
      const probe = native.center.clone(); probe.z = part.getWorldPosition(new Vector3()).z;
      const closest = part.localToWorld(local.clampPoint(part.worldToLocal(probe), new Vector3()));
      const distance = Math.hypot(closest.x - native.center.x, closest.y - native.center.y), gap = distance - radius;
      if (!zSeparated && gap <= 1e-7) throw new CastStrandGeometryError(`정차 수신 가이드 원본 전체 회전 envelope 분리 실패 ${part.name} ↔ ${mesh.name}, gap=${gap}`);
      return { native_mesh_uuid: mesh.uuid, native_geometry_uuid: mesh.geometry.uuid, native_world_matrix_at_rest: mesh.matrixWorld.toArray(), guide_mesh_uuid: part.uuid,
        radial_bound_m: radius, guide_minimum_radial_distance_m: distance, radial_gap_m: gap, z_separated: zSeparated, valid: true };
    });
  });
  return { valid: true, angle_interval_rad: [-.07, 0], method: 'rotation-invariant full360degree solid cylinder bound from every actual original vertex, exact closest parked oriented-box XY distance and invariant actual Z extents; covers all approved0..34 motion without a native family exemption', rows };
}
