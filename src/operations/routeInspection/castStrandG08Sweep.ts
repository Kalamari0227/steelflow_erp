import { Box3, Quaternion, Vector3 } from 'three';
import type { Mesh, Triangle } from 'three';
import { castStrandBoxIntersects, castStrandPointInClosed, castStrandTriangles } from './castStrandGeometry';
import { CastStrandGeometryError } from './castStrandDesign';
import type { CastStrandG08Joint } from './castStrandG08Hardware';

const EPS = 1e-8;
export function captureCastStrandG08Body(mesh: Mesh) {
  mesh.updateWorldMatrix(true, false);
  const position = mesh.geometry.getAttribute('position'), vertices = Array.from({ length: position.count }, (_, i) => new Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld));
  const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].map(axis => axis.transformDirection(mesh.matrixWorld));
  if (!vertices.length || vertices.some(p => !p.toArray().every(Number.isFinite)) || axes.some((a, i) => axes.slice(i + 1).some(b => Math.abs(a.dot(b)) > 1e-9))) throw new CastStrandGeometryError('G08 nonfinite/sheared actual body');
  return { mesh, vertices, axes, bounds: new Box3().setFromPoints(vertices), matrix: mesh.matrixWorld.clone(), quaternion: mesh.getWorldQuaternion(new Quaternion()) };
}
export type CastStrandG08Body = ReturnType<typeof captureCastStrandG08Body>;
type Body = CastStrandG08Body;
export function certifyCastStrandG08Box(mesh: Mesh) {
  const body = captureCastStrandG08Body(mesh), origin = mesh.getWorldPosition(new Vector3()), local = body.vertices.map(p => new Vector3(...body.axes.map(axis => p.clone().sub(origin).dot(axis))));
  const bounds = new Box3().setFromPoints(local), size = bounds.getSize(new Vector3()), areas = Array<number>(6).fill(0);
  if (size.toArray().some(v => v <= 0) || local.some(p => p.toArray().some((v, axis) => Math.min(Math.abs(v - bounds.min.getComponent(axis)), Math.abs(v - bounds.max.getComponent(axis))) > 1e-8))) throw new CastStrandGeometryError(`G08 exact body is not a rectangular solid ${mesh.name}`);
  for (const face of castStrandTriangles(mesh)) {
    const normal = face.getNormal(new Vector3()), dots = body.axes.map(a => normal.dot(a)); let axis = 0;
    dots.forEach((v, i) => { if (Math.abs(v) > Math.abs(dots[axis]!)) axis = i; });
    if (Math.abs(dots[axis]!) < 1 - 1e-8 || face.getArea() <= 0) throw new CastStrandGeometryError(`G08 body triangle not on actual box face ${mesh.name}`);
    const positive = dots[axis]! > 0, expected = positive ? bounds.max.getComponent(axis) : bounds.min.getComponent(axis);
    if ([face.a, face.b, face.c].some(p => Math.abs(p.clone().sub(origin).dot(body.axes[axis]!) - expected) > 1e-8)) throw new CastStrandGeometryError(`G08 body has internal/inverted triangle ${mesh.name}`);
    areas[axis * 2 + (positive ? 1 : 0)] = areas[axis * 2 + (positive ? 1 : 0)]! + face.getArea();
  }
  const expected = [size.y * size.z, size.x * size.z, size.x * size.y];
  if (areas.some((area, i) => Math.abs(area - expected[Math.floor(i / 2)]!) > Math.max(1e-14, expected[Math.floor(i / 2)]! * 1e-6))) throw new CastStrandGeometryError(`G08 box face area does not close ${mesh.name}`);
  return { mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, actual_size_m: size.toArray(), area_residual_m2: areas.map((v, i) => v - expected[Math.floor(i / 2)]!), valid: true };
}
type Interval = { lo: number; hi: number; axes: number };
function projections(vertices: readonly Vector3[], axis: Vector3) {
  let lo = Infinity, hi = -Infinity;
  for (const v of vertices) { const p = v.dot(axis); lo = Math.min(lo, p); hi = Math.max(hi, p); } return { lo, hi };
}
function constrain(interval: Interval, at0: number, at1: number) {
  // Require signed overlap strictly greater than EPS, including negative/zero intervals.
  if (at0 <= EPS && at1 <= EPS) return false;
  const velocity = at1 - at0;
  if (Math.abs(velocity) < 1e-15) return at0 > EPS;
  const root = (EPS - at0) / velocity;
  if (velocity > 0) interval.lo = Math.max(interval.lo, root); else interval.hi = Math.min(interval.hi, root);
  return interval.lo < interval.hi;
}
function sweepInterval(a0: Body, a1: Body, b0: readonly Vector3[], b1: readonly Vector3[], axes: readonly Vector3[]) {
  const interval: Interval = { lo: 0, hi: 1, axes: 0 };
  for (const raw of axes) {
    if (raw.lengthSq() < 1e-20) continue;
    const axis = raw.clone().normalize(), pa0 = projections(a0.vertices, axis), pa1 = projections(a1.vertices, axis), pb0 = projections(b0, axis), pb1 = projections(b1, axis); interval.axes++;
    if (!constrain(interval, pa0.hi - pb0.lo, pa1.hi - pb1.lo) || !constrain(interval, pb0.hi - pa0.lo, pb1.hi - pa1.lo)) return null;
  }
  return interval.lo < interval.hi && interval.hi > 0 && interval.lo < 1 ? interval : null;
}
export function castStrandG08BoxSweep(a0: Body, a1: Body, b0: Body, b1: Body) {
  return sweepInterval(a0, a1, b0.vertices, b1.vertices, [...a0.axes, ...b0.axes, ...a0.axes.flatMap(a => b0.axes.map(b => a.clone().cross(b)))]);
}
export function castStrandG08TriangleSweep(a0: Body, a1: Body, triangle: Triangle) {
  const vertices = [triangle.a, triangle.b, triangle.c], edges = [triangle.b.clone().sub(triangle.a), triangle.c.clone().sub(triangle.b), triangle.a.clone().sub(triangle.c)];
  return sweepInterval(a0, a1, vertices, vertices, [...a0.axes, triangle.getNormal(new Vector3()), ...a0.axes.flatMap(a => edges.map(b => a.clone().cross(b)))]);
}
export function createCastStrandG08Sweep(moving: readonly Mesh[], obstacles: readonly Mesh[], joints: readonly CastStrandG08Joint[]) {
  const boxProofs = moving.map(certifyCastStrandG08Box);
  const staticRows = obstacles.map(mesh => { mesh.updateWorldMatrix(true, false); const triangles = castStrandTriangles(mesh); return { mesh, triangles: triangles.map((face, index) => ({ face, index, bounds: new Box3().setFromPoints([face.a, face.b, face.c]) })), bounds: new Box3().setFromObject(mesh, true) }; });
  const stats = { valid: false, intervals: 0, triangle_pairs: 0, box_pairs: 0, bounded_joint_pairs: 0,
    method: 'signed continuous SAT over full fixed-orientation affine-translation/telescoping segments against actual current triangles; positive joint overlap requires actual touching at both endpoints and bounded joint trajectory; 1e-8m penetration tolerance' };
  const capture = () => ({ bodies: moving.map(captureCastStrandG08Body), joints: joints.map(joint => ({ joint, point: joint.point() })) });
  type Snapshot = ReturnType<typeof capture>;
  const assertPath = (a: Body, b: Body) => {
    if (a.mesh !== b.mesh || a.quaternion.angleTo(b.quaternion) > 1e-7 || a.vertices.length !== b.vertices.length || a.axes.some((axis, i) => axis.distanceTo(b.axes[i] ?? new Vector3()) > 1e-8)) throw new CastStrandGeometryError('G08 continuous sweep requires fixed actual orientation and topology');
  };
  const check = (before: Snapshot, after: Snapshot) => {
    stats.intervals++;
    for (let i = 0; i < before.bodies.length; i++) {
      const a = before.bodies[i]!, b = after.bodies[i]!; assertPath(a, b);
      const envelope = a.bounds.clone().union(b.bounds);
      for (const fixed of staticRows) {
        if (!envelope.intersectsBox(fixed.bounds)) continue;
        // Enclosure is tested as well as all boundary triangles; hidden physical solids remain obstacles.
        if (castStrandBoxIntersects(b.mesh, fixed.mesh)) throw new CastStrandGeometryError(`G08 actual endpoint penetration ${b.mesh.name} ↔ ${fixed.mesh.name}`);
        for (const row of fixed.triangles) {
          if (!envelope.intersectsBox(row.bounds)) continue; stats.triangle_pairs++;
          const interval = castStrandG08TriangleSweep(a, b, row.face);
          if (interval) throw new CastStrandGeometryError(`G08 continuous native penetration ${a.mesh.name} ↔ ${fixed.mesh.name} triangle=${row.index} interval=${interval.lo},${interval.hi}`);
        }
      }
      for (let j = i + 1; j < before.bodies.length; j++) {
        const c = before.bodies[j]!, d = after.bodies[j]!; assertPath(c, d);
        const other = c.bounds.clone().union(d.bounds); if (!envelope.intersectsBox(other)) continue; stats.box_pairs++;
        const interval = castStrandG08BoxSweep(a, b, c, d); if (!interval) continue;
        const seam = joints.find(row => row.a === a.mesh && row.b === c.mesh || row.a === c.mesh && row.b === a.mesh);
        const p = before.joints.find(row => row.joint === seam), q = after.joints.find(row => row.joint === seam);
        const inside = (point: Vector3, body: Body) => body.axes.every(axis => { const projection = projections(body.vertices, axis), v = point.dot(axis); return v >= projection.lo - EPS && v <= projection.hi + EPS; });
        const endpointTouching = seam && p && q && inside(p.point, a) && inside(p.point, c) && castStrandPointInClosed(q.point, seam.a) && castStrandPointInClosed(q.point, seam.b);
        const overlap = envelope.clone().intersect(other), bounded = seam && p && q && new Box3().setFromPoints([p.point, q.point]).expandByScalar(seam.radius_m).containsBox(overlap);
        if (!endpointTouching || !bounded) throw new CastStrandGeometryError(`G08 continuous self/retained penetration ${a.mesh.name} ↔ ${c.mesh.name} interval=${interval.lo},${interval.hi}`);
        stats.bounded_joint_pairs++;
      }
    }
    return { valid: true, intervals: 1, triangle_pairs: stats.triangle_pairs, box_pairs: stats.box_pairs };
  };
  return { capture, check, stats, boxProofs };
}
