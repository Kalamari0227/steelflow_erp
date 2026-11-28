import { Vector3 } from 'three';
import type { Mesh } from 'three';
import { CastStrandGeometryError } from './castStrandDesign';
import { solveCastStrandG08Wrench } from './castStrandG08Solver';
import type { G08NativeMountContact } from './castStrandG08NativeMount';

type Carrier = { readonly mesh: Mesh; readonly side: number };
type Assembly = { readonly carriers: readonly Carrier[]; readonly native: readonly G08NativeMountContact[]; readonly caps: readonly G08NativeMountContact[]; readonly reference: Vector3 };
const product = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, i) => sum + value * (b[i] ?? 0), 0);
function inverse(matrix: readonly (readonly number[])[]) {
  const n = matrix.length, rows = matrix.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => i === j ? 1 : 0)]);
  for (let c = 0; c < n; c++) {
    let pivot = c; for (let r = c + 1; r < n; r++) if (Math.abs(rows[r]?.[c] ?? 0) > Math.abs(rows[pivot]?.[c] ?? 0)) pivot = r;
    const row = rows[pivot], current = rows[c]; if (!row || !current || Math.abs(row[c] ?? 0) < 1e-14) throw new CastStrandGeometryError('Actual coupled carrier/cap matrix is rank deficient');
    rows[c] = row; rows[pivot] = current; const diagonal = row[c] ?? 0;
    for (let j = 0; j < 2 * n; j++) row[j] = (row[j] ?? 0) / diagonal;
    for (let r = 0; r < n; r++) if (r !== c) { const other = rows[r]; if (!other) throw new CastStrandGeometryError('Coupled matrix row absent'); const factor = other[c] ?? 0; for (let j = 0; j < 2 * n; j++) other[j] = (other[j] ?? 0) - factor * (row[j] ?? 0); }
  }
  return rows.map(row => row.slice(n));
}
/** Four actual bodies. New-stage interface wrenches use the domain symmetric local-couple branch; they are not free opposing self-stresses. */
export function createCastStrandG08Coupled(a: Assembly) {
  if (a.carriers.length !== 2) throw new CastStrandGeometryError('Two actual native carrier bodies required');
  const carriers = [...a.carriers].sort((x, y) => x.side - y.side), contacts = [...a.native, ...a.caps];
  const columns = contacts.map((c, j) => {
    const index = carriers.findIndex(body => body.mesh === c.fixture); if (index < 0) throw new CastStrandGeometryError('Coupled contact fixture has no actual carrier');
    const wrench = [...c.normal.toArray(), ...c.point.clone().sub(a.reference).cross(c.normal).toArray()], out = Array<number>(18).fill(0);
    wrench.forEach((value, axis) => { out[index * 6 + axis] = value; if (j >= a.native.length) out[12 + axis] = -value; }); return out;
  });
  const scale = Array.from({ length: 18 }, (_, r) => Math.max(1e-12, ...columns.map(col => Math.abs(col[r] ?? 0))));
  const scaled = columns.map(column => column.map((value, r) => value / (scale[r] ?? 1))), gram = Array.from({ length: 18 }, (_, r) => Array.from({ length: 18 }, (_, c) => scaled.reduce((sum, col) => sum + (col[r] ?? 0) * (col[c] ?? 0), 0))), inv = inverse(gram);
  const map = scaled.map(column => inv.map(row => product(row, column)));
  // A strictly positive null reaction is a mathematical cone certificate, NOT an installed preload.
  const negativeSum = Array.from({ length: 18 }, (_, r) => -scaled.reduce((sum, col) => sum + (col[r] ?? 0), 0));
  const self = solveCastStrandG08Wrench(scaled, negativeSum), nullReaction = self.magnitudes.map(value => 1 + value);
  const nullResidual = Array.from({ length: 18 }, (_, r) => columns.reduce((sum, col, i) => sum + (col[r] ?? 0) * (nullReaction[i] ?? 0), 0));
  if (!self.valid || Math.hypot(...nullResidual) > 1e-7 || nullReaction.some(value => value <= 0)) throw new CastStrandGeometryError('Actual linked carriers/old cap cone has no verified positive null certificate');
  const evaluate = (input: { readonly fixed: readonly (readonly number[])[]; readonly old: readonly number[]; readonly moving: readonly number[]; readonly nodes: readonly Vector3[] }) => {
    const middle = input.nodes.reduce((sum, point) => sum.add(point), new Vector3()).divideScalar(2), forceHalf = new Vector3(input.moving[0], input.moving[1], input.moving[2]).multiplyScalar(.5);
    const stems = input.nodes.map(point => { const extra = point.clone().sub(middle).cross(forceHalf); return input.moving.map((value, axis) => value / 2 + (axis >= 3 ? extra.getComponent(axis - 3) : 0)); });
    const target = [...carriers.flatMap((_, index) => { const own = input.fixed[index], stem = stems[index]; if (!own || !stem) throw new CastStrandGeometryError('Actual coupled carrier load/stem missing'); return own.map((value, axis) => value + (stem[axis] ?? 0)); }), ...input.old];
    if (target.length !== 18 || !target.every(Number.isFinite)) throw new CastStrandGeometryError('Coupled load must contain current finite carrier and old-guide wrenches');
    const rhs = target.map((value, r) => value / (scale[r] ?? 1)), particular = map.map(row => product(row, rhs));
    const shift = Math.max(0, ...particular.map((value, i) => -value / (nullReaction[i] ?? 1)));
    const magnitudes = particular.map((value, i) => Math.max(0, value + (shift + 1e-10) * (nullReaction[i] ?? 0)));
    const residual = Array.from({ length: 18 }, (_, r) => columns.reduce((sum, col, i) => sum + (col[r] ?? 0) * (magnitudes[i] ?? 0), 0) - (target[r] ?? 0));
    const movingResidual = input.moving.map((value, axis) => stems.reduce((sum, stem) => sum + (stem[axis] ?? 0), 0) - value), byBody = [residual.slice(0, 6), residual.slice(6, 12), residual.slice(12), movingResidual];
    const forceResidual = Math.max(...byBody.map(row => Math.hypot(...row.slice(0, 3)))), momentResidual = Math.max(...byBody.map(row => Math.hypot(...row.slice(3))));
    return { valid: forceResidual < 1e-7 && momentResidual < 1e-7 && magnitudes.every(value => Number.isFinite(value) && value >= 0), native_magnitudes_N: magnitudes.slice(0, a.native.length), cap_magnitudes_N: magnitudes.slice(a.native.length),
      stem_wrenches_about_reference_N_Nm: stems, residual_by_body_N_Nm: byBody, force_residual_N: forceResidual, moment_residual_Nm: momentResidual,
      stem_interfaces: stems.map((wrench, i) => { const point = input.nodes[i]; if (!point) throw new CastStrandGeometryError('Actual stem interface point absent'); const force = new Vector3(wrench[0], wrench[1], wrench[2]), moment = new Vector3(wrench[3], wrench[4], wrench[5]).sub(point.clone().sub(a.reference).cross(force)); return { side: carriers[i]?.side, point_m: point.toArray(), force_N: force.toArray(), moment_Nm: moment.toArray() }; }),
      semantics: 'actual four-body signed equilibrium; symmetric stage-force and equal local-couple witness; positive mathematical null certificate is not sensed/applied preload', measured: false };
  };
  return { evaluate, carriers, certificate: { valid: true, null_force_residual_N: Math.hypot(...nullResidual), contact_count: contacts.length, null_reactions: nullReaction, measured_preload: false } };
}
