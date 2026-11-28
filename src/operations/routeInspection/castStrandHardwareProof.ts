import { Box3, Mesh, Ray, Triangle, Vector3 } from 'three';
import type { CastStrandHardware } from './castStrandHardware';
import { castStrandBounds, castStrandBoxIntersects, castStrandPointInClosed, castStrandTriangles } from './castStrandGeometry';
import { CastStrandGeometryError } from './castStrandDesign';

export function createCastStrandHardwareProof(hardware: CastStrandHardware, inherited: { readonly plate: Mesh; readonly nativeMeshes: readonly Mesh[]; readonly tray: readonly Mesh[]; readonly obstacles: readonly Mesh[] }) {
  type Joint = { readonly kind: string; readonly radius_m?: number; readonly pivot?: Mesh };
  const joints: { readonly a: Mesh; readonly b: Mesh; readonly kind: string; readonly radius_m: number; readonly pivot: Mesh | null }[] = [];
  const joint = (a: Mesh | undefined, b: Mesh | undefined, detail: Joint) => { if (a && b) joints.push({ a, b, kind: detail.kind, radius_m: detail.radius_m ?? .02, pivot: detail.pivot ?? null }); };
  for (const side of [-1, 1]) {
    const arm = hardware.parts.find(mesh => mesh.name === `castStrand:nativeTowerMountedArm:${side}`), cross = hardware.parts.find(mesh => mesh.name === `castStrand:overheadCrossArm:${side}`);
    joint(arm, cross, { kind: 'fixed welded arm junction' });
    hardware.rails.filter(mesh => Math.sign(mesh.position.z - 10) === side).forEach(rail => joint(cross, rail, { kind: 'fixed welded rail seat' }));
  }
  for (let i = 0; i < 2; i++) {
    joint(hardware.pads[i], hardware.stems[i], { kind: 'welded shoe stem' }); joint(hardware.stems[i], hardware.header, { kind: 'welded stem header' });
    const pivot = hardware.pivots[i];
    if (pivot) {
      joint(hardware.header, pivot, { kind: 'articulated Z pivot in header', radius_m: .012, pivot });
      joint(hardware.rods[i], pivot, { kind: 'articulated Z pivot rod endpoint', radius_m: .012, pivot });
      joint(hardware.rods[i], hardware.header, { kind: 'bounded articulated rod/header joint', radius_m: .012, pivot });
    }
    joint(hardware.rods[i], hardware.bridges[i], { kind: 'rigid lower rod bridge' }); joint(hardware.upperRods[i], hardware.bridges[i], { kind: 'rigid upper rod bridge' });
    joint(hardware.upperRods[i], hardware.carriages[i], { kind: 'rigid rod carriage' });
    const carriage = hardware.carriages[i];
    hardware.rails.filter(mesh => Math.sign(mesh.position.z - 10) === (i === 0 ? -1 : 1)).forEach(rail => joint(carriage, rail, { kind: 'sliding carriage rail face' }));
  }
  const native = new Set(inherited.nativeMeshes);
  const originalBounds = new Box3().setFromObject(inherited.plate, true), inheritedOverlaps: { readonly replacement_uuid: string; readonly native_uuid: string; readonly native_name: string }[] = [];
  const sourceFaces = castStrandTriangles(inherited.plate);
  const insideProof: { readonly mesh_uuid: string; readonly boundary_crossings: number; readonly center_inside: boolean }[] = [];
  for (const part of hardware.plate) {
    const bounds = new Box3().setFromObject(part, true);
    if (!originalBounds.clone().expandByScalar(1e-7).containsBox(bounds)) throw new CastStrandGeometryError('대체판이 원본 지지 envelope 밖으로 확장되었습니다.');
    const inverse = part.matrixWorld.clone().invert(), interior = bounds.clone().expandByScalar(-1e-7), center = bounds.getCenter(new Vector3()), target = new Vector3();
    const localInterior = interior.clone().applyMatrix4(inverse);
    const crossings = sourceFaces.filter(face => localInterior.intersectsTriangle(new Triangle(face.a.clone().applyMatrix4(inverse), face.b.clone().applyMatrix4(inverse), face.c.clone().applyMatrix4(inverse)))).length;
    const centerInside = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].every(axis => [1, -1].every(sign => {
      const direction = axis.clone().multiplyScalar(sign), ray = new Ray(center, direction); let nearest = Infinity, outward: Vector3 | null = null;
      for (const face of sourceFaces) if (ray.intersectTriangle(face.a, face.b, face.c, false, target)) { const distance = center.distanceTo(target); if (distance < nearest) { nearest = distance; outward = face.getNormal(new Vector3()); } }
      return outward !== null && outward.dot(direction) > 0;
    }));
    if (crossings || !centerInside) throw new CastStrandGeometryError(`대체판이 bevel을 포함한 실제 원본 closed solid 밖으로 확장되었습니다: ${part.name}, boundary=${crossings}, center_inside=${centerInside}`);
    insideProof.push({ mesh_uuid: part.uuid, boundary_crossings: crossings, center_inside: centerInside });
    for (const obstacle of inherited.obstacles) if (castStrandBoxIntersects(part, obstacle)) {
      if (!native.has(obstacle) || !castStrandBoxIntersects(inherited.plate, obstacle)) throw new CastStrandGeometryError(`새 슬롯판 간섭 ${part.name} ↔ ${obstacle.name}`);
      inheritedOverlaps.push({ replacement_uuid: part.uuid, native_uuid: obstacle.uuid, native_name: obstacle.name });
    }
  }
  const check = () => {
    let checkedPairs = 0; const intentional: { readonly a: string; readonly b: string; readonly kind: string; readonly radius_m: number }[] = [];
    const bounds = new Map([...hardware.parts, ...inherited.tray].map(mesh => [mesh, castStrandBounds(mesh)]));
    const attachmentContacts = joints.map(seam => {
      let point: Vector3;
      if (seam.pivot) point = seam.pivot.getWorldPosition(new Vector3());
      else if (seam.kind === 'welded shoe stem') point = new Vector3(0, seam.a.position.y + .002, seam.a.position.z).applyMatrix4(hardware.wrist.matrixWorld);
      else if (seam.kind === 'welded stem header') point = new Vector3(0, hardware.header.position.y - .002, seam.a.position.z).applyMatrix4(hardware.wrist.matrixWorld);
      else point = new Box3().setFromObject(seam.a, true).expandByScalar(1e-7).intersect(new Box3().setFromObject(seam.b, true).expandByScalar(1e-7)).getCenter(new Vector3());
      const valid = castStrandPointInClosed(point, seam.a) && castStrandPointInClosed(point, seam.b);
      if (!valid) throw new CastStrandGeometryError(`실제 장치 지지 연결 단절 ${seam.a.name} ↔ ${seam.b.name}`);
      return { a_uuid: seam.a.uuid, b_uuid: seam.b.uuid, point_m: point.toArray(), valid, method: 'common point lies on actual triangles or inside both actual closed solids, TOL1e-7m' };
    });
    for (let i = 0; i < hardware.parts.length; i++) {
      const a = hardware.parts[i]; if (!a) continue;
      for (const b of hardware.parts.slice(i + 1)) {
        checkedPairs++;
        if (!bounds.get(a)?.intersectsBox(bounds.get(b) ?? new Box3()) || !castStrandBoxIntersects(a, b)) continue;
        const seam = joints.find(row => row.a === a && row.b === b || row.a === b && row.b === a);
        if (!seam) throw new CastStrandGeometryError(`새 장치 자체 간섭 ${a.name} ↔ ${b.name}`);
        const overlap = new Box3().setFromObject(a, true).intersect(new Box3().setFromObject(b, true));
        const pivot = seam.pivot ? seam.pivot.getWorldPosition(new Vector3()) : overlap.getCenter(new Vector3());
        if (!pivot || overlap.getSize(new Vector3()).length() > seam.radius_m * 2 || overlap.getCenter(new Vector3()).distanceTo(pivot) > seam.radius_m) throw new CastStrandGeometryError(`허용 joint envelope 초과 ${a.name} ↔ ${b.name}`);
        intentional.push({ a: a.uuid, b: b.uuid, kind: seam.kind, radius_m: seam.radius_m });
      }
      for (const tray of inherited.tray) {
        checkedPairs++;
        if (bounds.get(a)?.intersectsBox(bounds.get(tray) ?? new Box3()) && castStrandBoxIntersects(a, tray)) throw new CastStrandGeometryError(`새 장치·이동 tray 간섭 ${a.name} ↔ ${tray.name}`);
      }
    }
    return { valid: true, checked_pairs: checkedPairs, attachment_contacts: attachmentContacts, explicit_joint_overlaps: intentional, joint_map: joints.map(row => ({ a_uuid: row.a.uuid, a: row.a.name, b_uuid: row.b.uuid, b: row.b.name, kind: row.kind, radius_m: row.radius_m })), inherited_plate_overlap_equivalence: inheritedOverlaps,
      replacement_containment: { valid: true, actual_source_triangles: sourceFaces.length, parts: insideProof, outer_xz_inset_m: .04 },
      replacement_method: 'Each connected box interior has zero actual source-boundary triangle crossings and its center lies within six nearest outward-face brackets, including bevels. Every retained overlap is against the same original native solid and also intersects the original plate; new/non-native overlaps are rejected.' };
  };
  return { check, joints };
}
