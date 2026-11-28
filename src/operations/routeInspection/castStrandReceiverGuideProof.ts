import { Box3, Vector3 } from 'three';
import type { Mesh } from 'three';
import type { CastStrandReceiverGuideHardware } from './castStrandReceiverGuideHardware';
import { castStrandBounds, castStrandBoxIntersects, castStrandPointInClosed } from './castStrandGeometry';
import { CastStrandGeometryError } from './castStrandDesign';

type Assembly = { readonly material: Mesh; readonly guide: CastStrandReceiverGuideHardware; readonly obstacles: readonly Mesh[]; readonly retained: readonly Mesh[]; readonly mountingPlate: Mesh };
export function createCastStrandReceiverGuideProof(assembly: Assembly) {
  const { guide, material, retained, mountingPlate } = assembly;
  const check = () => {
    guide.group.updateWorldMatrix(true, true);
    const attachment_contacts = guide.seams.map(seam => {
      const point = seam.point(), valid = castStrandPointInClosed(point, seam.a) && castStrandPointInClosed(point, seam.b);
      if (!valid) throw new CastStrandGeometryError(`수신 가이드 실제 연결 단절 ${seam.a.name} ↔ ${seam.b.name}`);
      return { a_uuid: seam.a.uuid, b_uuid: seam.b.uuid, point_m: point.toArray(), kind: seam.kind, valid };
    });
    const mounts = guide.actuators.map(({ cap }) => {
      const point = new Vector3(538.900, 4.650, cap.position.z), valid = castStrandPointInClosed(point, cap) && castStrandPointInClosed(point, mountingPlate);
      if (!valid) throw new CastStrandGeometryError('수신 가이드가 실제 대체 슬롯판 하면에 연결되지 않았습니다.');
      return { guide_uuid: cap.uuid, plate_uuid: mountingPlate.uuid, point_m: point.toArray(), valid, constraint: 'explicit local bolted attachment; screw actuators/holding brakes carry forces and moments; no industrial rating' };
    });
    const reachable = new Set(mounts.map(row => row.guide_uuid));
    for (let i = 0; i < guide.parts.length; i++) for (const row of attachment_contacts) {
      if (reachable.has(row.a_uuid)) reachable.add(row.b_uuid); if (reachable.has(row.b_uuid)) reachable.add(row.a_uuid);
    }
    if (guide.parts.some(mesh => !reachable.has(mesh.uuid))) throw new CastStrandGeometryError('수신 가이드 하중 경로에 고립된 실제 mesh');
    let checked_pairs = 0;
    const bounds = new Map([...guide.parts, material, ...retained, ...assembly.obstacles].map(mesh => [mesh, castStrandBounds(mesh)]));
    const intersects = (a: Mesh, b: Mesh) => { checked_pairs++; return Boolean(bounds.get(a)?.intersectsBox(bounds.get(b) ?? new Box3()) && castStrandBoxIntersects(a, b)); };
    for (const part of guide.parts) {
      for (const fixed of [...assembly.obstacles, ...retained]) if (intersects(part, fixed)) throw new CastStrandGeometryError(`수신 가이드 실제 고정부 간섭 ${part.name} ↔ ${fixed.name}`);
      if (intersects(part, material)) throw new CastStrandGeometryError(`수신 가이드 시편 내부 간섭 ${part.name}`);
    }
    for (let i = 0; i < guide.parts.length; i++) {
      const a = guide.parts[i]; if (!a) continue;
      for (const b of guide.parts.slice(i + 1)) {
        if (!intersects(a, b)) continue;
        const seam = guide.seams.find(row => row.a === a && row.b === b || row.a === b && row.b === a);
        const overlap = castStrandBounds(a).intersect(castStrandBounds(b));
        if (!seam || overlap.getSize(new Vector3()).length() > seam.radius_m * 2 || overlap.getCenter(new Vector3()).distanceTo(seam.point()) > seam.radius_m)
          throw new CastStrandGeometryError(`수신 가이드 자체 간섭 ${a.name} ↔ ${b.name}`);
      }
    }
    return { valid: true, checked_pairs, actual_static_meshes: assembly.obstacles.length, attachment_contacts, mounts, connected_mesh_uuids: [...reachable],
      method: 'actual raw transformed triangle intersections incl hidden source/instances, guide→retained hardware/tray, specimen and all guide pairs; only named bounded connected joints' };
  };
  return { check };
}
