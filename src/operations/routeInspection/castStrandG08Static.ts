import { Box3, Vector3 } from 'three';
import type { Mesh, Triangle } from 'three';
import { castStrandTriangles } from './castStrandGeometry';
import { CastStrandGeometryError } from './castStrandDesign';

const tolerance = 1e-8;
type Surface = { readonly mesh: Mesh; readonly faces: readonly { readonly triangle: Triangle; readonly bounds: Box3 }[]; readonly bounds: Box3 };
function surface(mesh: Mesh): Surface {
  mesh.updateWorldMatrix(true, false);
  const faces = castStrandTriangles(mesh).map(triangle => ({ triangle, bounds: new Box3().setFromPoints([triangle.a, triangle.b, triangle.c]) }));
  return { mesh, faces, bounds: new Box3().setFromObject(mesh, true) };
}
function properTriangleCross(a: Triangle, b: Triangle) {
  const av = [a.a, a.b, a.c], bv = [b.a, b.b, b.c], ae = [a.b.clone().sub(a.a), a.c.clone().sub(a.b), a.a.clone().sub(a.c)], be = [b.b.clone().sub(b.a), b.c.clone().sub(b.b), b.a.clone().sub(b.c)];
  const axes = [a.getNormal(new Vector3()), b.getNormal(new Vector3()), ...ae.flatMap(x => be.map(y => x.clone().cross(y)))];
  for (const raw of axes) {
    if (raw.lengthSq() < 1e-24) continue;
    const axis = raw.clone().normalize(), pa = av.map(p => p.clone().sub(a.a).dot(axis)), pb = bv.map(p => p.clone().sub(a.a).dot(axis));
    if (Math.max(...pa) - Math.min(...pb) <= tolerance || Math.max(...pb) - Math.min(...pa) <= tolerance) return false;
  }
  return true;
}
function strictlyInside(point: Vector3, target: Surface) {
  if (!target.bounds.containsPoint(point)) return false;
  const nearest = new Vector3(); let angle = 0;
  for (const { triangle } of target.faces) {
    if (triangle.closestPointToPoint(point, nearest).distanceTo(point) <= tolerance) return false;
    const a = triangle.a.clone().sub(point), b = triangle.b.clone().sub(point), c = triangle.c.clone().sub(point), la = a.length(), lb = b.length(), lc = c.length();
    angle += 2 * Math.atan2(a.dot(b.clone().cross(c)), la * lb * lc + a.dot(b) * lc + b.dot(c) * la + c.dot(a) * lb);
  }
  return Math.abs(angle) > 2 * Math.PI;
}
/** Exact current closed exterior triangles, including concave cavities. No proxy solids, source substitution, contact-name exemptions or filled union AABBs. */
export function auditCastStrandG08Static(fixed: readonly Mesh[], obstacles: readonly Mesh[]) {
  const fixedRows = fixed.map(surface), envelope = new Box3(); for (const row of fixedRows) envelope.union(row.bounds);
  const sourceRows = obstacles.filter(mesh => { mesh.updateWorldMatrix(true, false); return !fixed.includes(mesh) && envelope.intersectsBox(new Box3().setFromObject(mesh, true)); }).map(surface);
  let pairs = 0, trianglePairs = 0, containmentPoints = 0;
  const check = (a: Surface, b: Surface) => {
    if (!a.bounds.intersectsBox(b.bounds)) return; pairs++;
    for (const af of a.faces) for (const bf of b.faces) {
      if (!af.bounds.intersectsBox(bf.bounds)) continue; trianglePairs++;
      if (properTriangleCross(af.triangle, bf.triangle)) throw new CastStrandGeometryError(`G08 actual fixed exterior interpenetration ${a.mesh.name} ↔ ${b.mesh.name}`);
    }
    for (const [body, other] of [[a, b], [b, a]]) {
      if (!body || !other) throw new CastStrandGeometryError('G08 fixed surface pair missing');
      const seen = new Set<string>();
      for (const { triangle } of body.faces) {
        const candidates = [triangle.a, triangle.b, triangle.c, triangle.getMidpoint(new Vector3()).addScaledVector(triangle.getNormal(new Vector3()), -2 * tolerance)];
        for (const point of candidates) {
          if (!other.bounds.containsPoint(point)) continue;
          const key = point.toArray().join('/'); if (seen.has(key)) continue; seen.add(key); containmentPoints++;
          if (strictlyInside(point, body) && strictlyInside(point, other)) throw new CastStrandGeometryError(`G08 actual fixed solid containment ${body.mesh.name} ↔ ${other.mesh.name}`);
          // Exterior vertices are on their own boundary; membership in the other strict interior proves penetration independently.
          if (candidates.slice(0, 3).includes(point) && strictlyInside(point, other)) throw new CastStrandGeometryError(`G08 actual fixed vertex inside source ${body.mesh.name} ↔ ${other.mesh.name}`);
        }
      }
    }
  };
  for (const a of fixedRows) for (const b of sourceRows) check(a, b);
  for (let i = 0; i < fixedRows.length; i++) for (const b of fixedRows.slice(i + 1)) { const a = fixedRows[i]; if (a) check(a, b); }
  return { valid: true, fixed_bodies: fixed.length, source_bodies: obstacles.length, source_broadphase_bodies: sourceRows.length, body_pairs: pairs, triangle_pairs: trianglePairs, containment_points: containmentPoints,
    penetration_tolerance_m: tolerance, method: 'signed current exterior triangle SAT plus actual closed-solid winding/strict vertex and inward-face containment; nonconvex voids remain voids; no rendered/declarative decomposition proxy' };
}
