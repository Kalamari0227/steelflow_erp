import { Vector3 } from 'three';
import type { Mesh } from 'three';
import { castStrandTriangles } from './castStrandGeometry';
import type { CastStrandG08Hardware } from './castStrandG08Hardware';
import type { CastStrandG08Triple } from './castStrandG08Program';

const tuple = (p: Vector3): CastStrandG08Triple => [p.x, p.y, p.z];
export function castStrandG08Mass(mesh: Mesh) {
  mesh.updateWorldMatrix(true, false);
  const faces = castStrandTriangles(mesh), origin = mesh.getWorldPosition(new Vector3()), sum = new Vector3(); let volume = 0;
  for (const face of faces) {
    const a = face.a.clone().sub(origin), b = face.b.clone().sub(origin), c = face.c.clone().sub(origin);
    const v = a.dot(b.clone().cross(c)) / 6; volume += v; sum.add(a.add(b).add(c).multiplyScalar(v / 4));
  }
  return { volume_m3: Math.abs(volume), center: sum.divideScalar(volume).add(origin) };
}
function nearestFace(mesh: Mesh, point: Vector3, expectedNormal: Vector3) {
  mesh.updateWorldMatrix(true, false); let best: { triangle: number; point: Vector3; normal: Vector3; barycentric: Vector3; vertices: readonly CastStrandG08Triple[] } | null = null, distance = Infinity;
  castStrandTriangles(mesh).forEach((face, index) => {
    const normal = face.getNormal(new Vector3()); if (normal.dot(expectedNormal) < 1 - 1e-7) return;
    const p = face.closestPointToPoint(point, new Vector3()), gap = point.distanceTo(p);
    if (gap < distance) { distance = gap; best = { triangle: index, point: p, normal, barycentric: face.getBarycoord(p, new Vector3()) ?? new Vector3(), vertices: [tuple(face.a), tuple(face.b), tuple(face.c)] }; }
  });
  return { hit: best as { triangle: number; point: Vector3; normal: Vector3; barycentric: Vector3; vertices: readonly CastStrandG08Triple[] } | null, distance };
}
export function castStrandG08Contact(sample: Mesh, mesh: Mesh, point: Vector3, normal: Vector3, kind: string) {
  const face = nearestFace(mesh, point, normal), opposite = nearestFace(sample, point, normal.clone().negate());
  const valid = Boolean(face.hit && opposite.hit && face.distance < 1e-7 && opposite.distance < 1e-7 && face.hit.point.distanceTo(opposite.hit.point) < 1e-7);
  const hit = face.hit, other = opposite.hit;
  return { kind, mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null,
    sample_uuid: sample.uuid, sample_geometry_uuid: sample.geometry.uuid, valid,
    point_m: hit ? tuple(hit.point) : null, normal: hit ? tuple(hit.normal) : null,
    gap_m: Number.isFinite(face.distance) && Number.isFinite(opposite.distance) ? Math.max(face.distance, opposite.distance) : null,
    triangle: hit?.triangle ?? null, barycentric: hit ? tuple(hit.barycentric) : null,
    sample_triangle: other?.triangle ?? null, sample_barycentric: other ? tuple(other.barycentric) : null,
    triangle_world_m: hit?.vertices ?? null, sample_triangle_world_m: other?.vertices ?? null,
  };
}
export type CastStrandG08Contact = ReturnType<typeof castStrandG08Contact>;
function dot(a: readonly number[], b: readonly number[]) { return a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0); }
function norm(a: readonly number[]) { return Math.sqrt(dot(a, a)); }
function residual(columns: readonly (readonly number[])[], x: readonly number[], target: readonly number[]) { return target.map((value, r) => value - columns.reduce((sum, col, c) => sum + (col[r] ?? 0) * (x[c] ?? 0), 0)); }
// Small rank-revealing Jacobi eigensolve of A Aᵀ; no load constants or library optimizer tolerance.
function leastSquares(columns: readonly (readonly number[])[], active: readonly number[], target: readonly number[]) {
  const count = target.length, m = Array.from({ length: count }, (_, r) => Array.from({ length: count }, (_, c) => active.reduce((sum, i) => sum + (columns[i]?.[r] ?? 0) * (columns[i]?.[c] ?? 0), 0)));
  const v: number[][] = Array.from({ length: count }, (_, r) => Array.from({ length: count }, (_, c) => r === c ? 1 : 0));
  for (let step = 0; step < Math.max(128, count * count * 16); step++) {
    let p = 0, q = 1, off = 0;
    for (let r = 0; r < count; r++) for (let c = r + 1; c < count; c++) if (Math.abs(m[r]?.[c] ?? 0) > off) { off = Math.abs(m[r]?.[c] ?? 0); p = r; q = c; }
    if (off < 1e-15) break;
    const angle = .5 * Math.atan2(2 * m[p]![q]!, m[q]![q]! - m[p]![p]!), cs = Math.cos(angle), sn = Math.sin(angle);
    for (let r = 0; r < count; r++) { const a = m[r]![p]!, b = m[r]![q]!; m[r]![p] = cs * a - sn * b; m[r]![q] = sn * a + cs * b; }
    for (let c = 0; c < count; c++) { const a = m[p]![c]!, b = m[q]![c]!; m[p]![c] = cs * a - sn * b; m[q]![c] = sn * a + cs * b; }
    for (let r = 0; r < count; r++) { const a = v[r]![p]!, b = v[r]![q]!; v[r]![p] = cs * a - sn * b; v[r]![q] = sn * a + cs * b; }
  }
  const maxEigen = Math.max(...m.map((row, i) => Math.abs(row[i] ?? 0))), y = Array<number>(count).fill(0); let rank = 0;
  for (let i = 0; i < count; i++) {
    const eigen = m[i]![i]!; if (eigen <= Math.max(1e-15, maxEigen * 1e-12)) continue; rank++;
    const factor = target.reduce((sum, value, r) => sum + value * v[r]![i]!, 0) / eigen;
    for (let r = 0; r < count; r++) y[r] = y[r]! + v[r]![i]! * factor;
  }
  return { solution: columns.map((col, i) => active.includes(i) ? dot(col, y) : 0), rank };
}
export function solveCastStrandG08Wrench(columns: readonly (readonly number[])[], target: readonly number[]) {
  let x = Array<number>(columns.length).fill(0); const active: number[] = []; let iterations = 0;
  for (; iterations < 256; iterations++) {
    const error = residual(columns, x, target); if (norm(error) < 1e-10) break;
    const gradient = columns.map(col => dot(col, error)); let candidate = -1, largest = 1e-12;
    gradient.forEach((value, i) => { if (!active.includes(i) && value > largest) { largest = value; candidate = i; } });
    if (candidate < 0) break; active.push(candidate);
    for (let inner = 0; inner < 128; inner++) {
      const z = leastSquares(columns, active, target).solution;
      if (active.every(i => z[i]! > 0)) { x = z; break; }
      let alpha = 1;
      for (const i of active) if (z[i]! <= 0) alpha = Math.min(alpha, x[i]! / (x[i]! - z[i]! || 1));
      x = x.map((value, i) => value + alpha * (z[i]! - value));
      for (let i = active.length - 1; i >= 0; i--) if (x[active[i]!]! <= 1e-13) { x[active[i]!] = 0; active.splice(i, 1); }
    }
  }
  const error = residual(columns, x, target), rank = leastSquares(columns, columns.map((_, i) => i), target).rank;
  return { valid: x.every(value => Number.isFinite(value) && value >= -1e-12) && norm(error) < 1e-8, magnitudes: x, residual: error,
    force_residual_W: norm(error.slice(0, 3)), moment_residual_Wm: norm(error.slice(3)), rank, iterations };
}
export function castStrandG08WrenchColumns(contacts: readonly CastStrandG08Contact[], center: Vector3) {
  return contacts.map(row => {
    const normal = new Vector3(...(row.normal ?? [0, 0, 0])), moment = new Vector3(...(row.point_m ?? tuple(center))).sub(center).cross(normal);
    return [...normal.toArray(), ...moment.toArray()];
  });
}
export function observeCastStrandG08Support(sample: Mesh, hardware: CastStrandG08Hardware) {
  const mass = castStrandG08Mass(sample), center = mass.center, t = new Vector3(1, 0, 0).transformDirection(sample.matrixWorld), n = new Vector3(0, 1, 0).transformDirection(sample.matrixWorld);
  const at = (u: number, v: number, w: number) => center.clone().addScaledVector(t, u).addScaledVector(n, v).add(new Vector3(0, 0, w));
  const position = sample.geometry.getAttribute('position'), actualZ = Array.from({ length: position.count }, (_, i) => new Vector3().fromBufferAttribute(position, i).applyMatrix4(sample.matrixWorld).z);
  const zMin = Math.min(...actualZ), zMax = Math.max(...actualZ);
  const contacts = hardware.pockets.flatMap(p => {
    const actualLane = Math.max(zMin, Math.min(zMax, p.back.getWorldPosition(new Vector3()).z)) - center.z;
    return [
    castStrandG08Contact(sample, p.back, at(.041, -.0004, actualLane), n, 'back'),
    castStrandG08Contact(sample, p.front, at(.048, .0004, actualLane), n.clone().negate(), 'front'),
    castStrandG08Contact(sample, p.floor, at(.05, 0, actualLane), t.clone().negate(), 'floor'),
    ...[.0415, .0445].flatMap(u => [-.0003, .0003].map(v => castStrandG08Contact(sample, p.stop, at(u, v, p.side * .05), new Vector3(0, 0, -p.side), 'axial-stop'))),
  ]; });
  const measured = contacts.filter(row => row.valid), columns = castStrandG08WrenchColumns(measured, center), target = [0, 1, 0, 0, 0, 0];
  const gravity = solveCastStrandG08Wrench(columns, target);
  const disturbances = Array.from({ length: 6 }, (_, axis) => [-1, 1].map(sign => {
    const wrench = [...target]; wrench[axis] = wrench[axis]! + sign * (axis < 3 ? .01 : .0001);
    const result = solveCastStrandG08Wrench(columns, wrench);
    return { axis, sign, target: wrench, valid: result.valid, force_residual_W: result.force_residual_W, moment_residual_Wm: result.moment_residual_Wm, magnitudes: result.magnitudes };
  })).flat();
  const valid = contacts.every(row => row.valid) && gravity.valid && gravity.rank === 6 && disturbances.every(row => row.valid) && Math.abs(mass.volume_m3 - 8e-6) < 1e-12;
  return { valid, center_of_mass_m: tuple(center), volume_m3: mass.volume_m3, contacts, wrench_columns: columns, gravity, disturbances,
    reactions: measured.map((row, i) => ({ mesh_uuid: row.mesh_uuid, kind: row.kind, magnitude_W: gravity.magnitudes[i] ?? 0, force_W: row.normal?.map(value => value * (gravity.magnitudes[i] ?? 0)) ?? [0, 0, 0] })),
    method: 'current transformed indexed triangles and barycentric contact witnesses; frictionless nonnegative six-wrench NNLS; independent ±XYZ force and ±XYZ moment perturbations about gravity',
    arbitrary_lift_form_closure: false, disturbance_force_W: .01, disturbance_moment_Wm: .0001, measured_load: false,
  };
}
