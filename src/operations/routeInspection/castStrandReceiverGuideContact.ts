import { Line3, Vector3 } from 'three';
import type { Mesh } from 'three';
import { castStrandTriangles } from './castStrandGeometry';

export function castStrandSegmentContact(a: Line3, b: Line3) {
  const u = a.delta(new Vector3()), v = b.delta(new Vector3()), w = a.start.clone().sub(b.start);
  const aa = u.dot(u), bb = u.dot(v), cc = v.dot(v), dd = u.dot(w), ee = v.dot(w), denominator = aa * cc - bb * bb;
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  let s = aa > 1e-24 && denominator > 1e-24 ? clamp((bb * ee - cc * dd) / denominator) : 0;
  let t = cc > 1e-24 ? (bb * s + ee) / cc : 0;
  if (cc <= 1e-24) s = aa > 1e-24 ? clamp(-dd / aa) : 0;
  else if (t < 0) { t = 0; s = aa > 1e-24 ? clamp(-dd / aa) : 0; }
  else if (t > 1) { t = 1; s = aa > 1e-24 ? clamp((bb - dd) / aa) : 0; }
  const point = b.at(t, new Vector3()); return { point, distance: a.at(s, new Vector3()).distanceTo(point) };
}
export type CastStrandGuideTargetContact = { readonly target_mesh_uuid: string; readonly target_triangle: number; readonly point_m: readonly number[]; readonly outward_normal: readonly number[] };
export function observeCastStrandGuideTarget(material: Mesh, targets: readonly Mesh[]): {
  readonly valid: boolean; readonly distance_m: number | null; readonly contact: CastStrandGuideTargetContact | null; readonly method: string; readonly target_load_transfer_claimed: false;
} {
  const faces = castStrandTriangles(material), point = new Vector3();
  let distance = Infinity, contact: { readonly target_mesh_uuid: string; readonly target_triangle: number; readonly point_m: readonly number[]; readonly outward_normal: readonly number[] } | null = null;
  for (const target of targets) {
    target.updateWorldMatrix(true, false);
    const triangles = castStrandTriangles(target);
    triangles.forEach((face, index) => {
      for (const sample of faces) {
        for (const a of [new Line3(sample.a, sample.b), new Line3(sample.b, sample.c), new Line3(sample.c, sample.a)]) for (const b of [new Line3(face.a, face.b), new Line3(face.b, face.c), new Line3(face.c, face.a)]) {
          const closest = castStrandSegmentContact(a, b);
          if (closest.distance < distance) { distance = closest.distance; contact = { target_mesh_uuid: target.uuid, target_triangle: index, point_m: closest.point.toArray(), outward_normal: face.getNormal(new Vector3()).toArray() }; }
        }
        for (const vertex of [sample.a, sample.b, sample.c]) {
          face.closestPointToPoint(vertex, point); const gap = vertex.distanceTo(point);
          if (gap < distance) { distance = gap; contact = { target_mesh_uuid: target.uuid, target_triangle: index, point_m: point.toArray(), outward_normal: face.getNormal(new Vector3()).toArray() }; }
        }
        for (const vertex of [face.a, face.b, face.c]) {
          sample.closestPointToPoint(vertex, point); const gap = vertex.distanceTo(point);
          if (gap < distance) { distance = gap; contact = { target_mesh_uuid: target.uuid, target_triangle: index, point_m: vertex.toArray(), outward_normal: face.getNormal(new Vector3()).toArray() }; }
        }
      }
    });
  }
  return { valid: distance < 1e-7, distance_m: Number.isFinite(distance) ? distance : null, contact,
    method: 'closest actual transformed specimen/target triangle vertex-to-face and all edge-to-edge distances; nonpenetration separately proved by full raw triangle collision check', target_load_transfer_claimed: false };
}
export function castStrandGuidePadSeparation(material: Mesh, pad: Mesh) {
  const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map(axis => axis.transformDirection(material.matrixWorld));
  const vertices = (mesh: Mesh) => { mesh.updateWorldMatrix(true, false); const position = mesh.geometry.getAttribute('position'); return Array.from({ length: position.count }, (_, i) => new Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)); };
  const a = vertices(material), b = vertices(pad);
  const gaps = axes.map(axis => {
    const aa = a.map(point => point.dot(axis)), bb = b.map(point => point.dot(axis));
    return Math.max(0, Math.min(...aa) - Math.max(...bb), Math.min(...bb) - Math.max(...aa));
  });
  return { mesh_uuid: pad.uuid, distance_m: new Vector3().fromArray(gaps).length(), method: 'actual vertex projections on the common fixed specimen/shoe orthogonal basis; exact box separation under pinned orientations' };
}
