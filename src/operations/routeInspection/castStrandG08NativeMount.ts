import { Vector3 } from 'three';
import type { Mesh } from 'three';
import { CastStrandGeometryError } from './castStrandDesign';
import { solveCastStrandG08Wrench } from './castStrandG08Solver';

export type G08NativeSourceRole = 'structural-boss' | 'bearing-housing' | 'pressure-body' | 'upper-frame';
type Triple = readonly [number, number, number];
export type G08NativeMountContact = {
  readonly key: string; readonly point: Vector3; readonly normal: Vector3; readonly source: Mesh; readonly source_semantic: string;
  readonly source_instance_index: number | null; readonly source_role: G08NativeSourceRole; readonly fixture: Mesh; readonly source_triangle: number; readonly fixture_triangle: number;
};
export type G08NativeAnchorReaction = {
  readonly source_semantic: string; readonly source_role: G08NativeSourceRole; readonly source_mesh_uuid: string; readonly source_geometry_uuid: string; readonly source_parent_uuid: string;
  readonly source_instance_index: number | null; readonly fixture_mesh_uuid: string; readonly recipient: 'receiver-frame' | 'old-guide-frame';
  readonly force_N: Triple; readonly moment_Nm: Triple; readonly reference_m: Triple; readonly verified: boolean;
};
const tuple = (v: Vector3): Triple => [v.x, v.y, v.z];
/** Frictionless admissible reactions from actual opposing native face points. No preload, tensile normal, label-based weld or free reaction couple. */
export function createCastStrandG08NativeMount(contacts: readonly G08NativeMountContact[]) {
  if (!contacts.length || new Set(contacts.map(c => c.key)).size !== contacts.length) throw new CastStrandGeometryError('G08 actual distinct native support contacts required');
  const reference = contacts.reduce((sum, c) => sum.add(c.point), new Vector3()).divideScalar(contacts.length);
  const columns = contacts.map(c => {
    if (!c.source.parent || !c.fixture.parent || ![...c.point.toArray(), ...c.normal.toArray()].every(Number.isFinite) || Math.abs(c.normal.length() - 1) > 1e-8) throw new CastStrandGeometryError('G08 current native support identity/normal missing');
    return [...c.normal.toArray(), ...c.point.clone().sub(reference).cross(c.normal).toArray()];
  });
  const evaluate = (wrench: readonly number[], recipient: G08NativeAnchorReaction['recipient'] = 'receiver-frame', suppliedMagnitudes?: readonly number[]) => {
    if (wrench.length !== 6 || !wrench.every(Number.isFinite)) throw new CastStrandGeometryError('G08 native source load requires finite six-component wrench');
    const proof = suppliedMagnitudes ? { valid: suppliedMagnitudes.length === contacts.length && suppliedMagnitudes.every(v => Number.isFinite(v) && v >= 0), magnitudes: suppliedMagnitudes, rank: positiveSpan.rank } : solveCastStrandG08Wrench(columns, wrench), forces = new Vector3(), moments = new Vector3();
    const reactions = contacts.map((c, i) => {
      const magnitude = proof.magnitudes[i];
      if (magnitude === undefined) throw new CastStrandGeometryError('G08 native source solver reaction missing');
      const force = c.normal.clone().multiplyScalar(magnitude), moment = c.point.clone().sub(reference).cross(force); forces.add(force); moments.add(moment);
      return { contact_key: c.key, source_semantic: c.source_semantic, source_role: c.source_role, source_mesh_uuid: c.source.uuid, source_geometry_uuid: c.source.geometry.uuid,
        source_parent_uuid: c.source.parent?.uuid ?? '', source_instance_index: c.source_instance_index, fixture_mesh_uuid: c.fixture.uuid,
        source_triangle: c.source_triangle, fixture_triangle: c.fixture_triangle, point_m: tuple(c.point), normal: tuple(c.normal), compression_N: magnitude,
        recipient, force_N: tuple(force), moment_Nm: tuple(moment), reference_m: tuple(reference), verified: proof.valid && magnitude >= 0 };
    });
    const grouped = new Map<string, { identity: typeof reactions[number]; force: Vector3; moment: Vector3; verified: boolean }>();
    for (const row of reactions) {
      const key = JSON.stringify([row.source_mesh_uuid, row.source_instance_index, row.fixture_mesh_uuid, row.recipient]);
      const existing = grouped.get(key);
      if (existing) { existing.force.add(new Vector3(...row.force_N)); existing.moment.add(new Vector3(...row.moment_Nm)); existing.verified = existing.verified && row.verified; }
      else grouped.set(key, { identity: row, force: new Vector3(...row.force_N), moment: new Vector3(...row.moment_Nm), verified: row.verified });
    }
    const anchors: G08NativeAnchorReaction[] = [...grouped.values()].map(({ identity, force, moment, verified }) => ({ source_semantic: identity.source_semantic, source_role: identity.source_role,
      source_mesh_uuid: identity.source_mesh_uuid, source_geometry_uuid: identity.source_geometry_uuid, source_parent_uuid: identity.source_parent_uuid,
      source_instance_index: identity.source_instance_index, fixture_mesh_uuid: identity.fixture_mesh_uuid, recipient, force_N: tuple(force), moment_Nm: tuple(moment), reference_m: tuple(reference), verified }));
    const forceResidual = forces.sub(new Vector3(wrench[0], wrench[1], wrench[2])).length(), momentResidual = moments.sub(new Vector3(wrench[3], wrench[4], wrench[5])).length();
    return { valid: proof.valid && forceResidual < 1e-7 && momentResidual < 1e-7, rank: proof.rank, required_wrench_N_Nm: [...wrench], force_residual_N: forceResidual, moment_residual_Nm: momentResidual,
      reactions, anchors, reference_world_m: tuple(reference), friction_coefficient: 0, tensile_contacts_allowed: false, measured: false,
      semantics: 'one nonnegative modeled source-reaction witness; actual load distribution is unmeasured' };
  };
  const basis = [0, 1, 2, 3, 4, 5].flatMap(axis => [-1, 1].map(sign => {
    const target = Array.from({ length: 6 }, (_, i) => i === axis ? sign : 0), proof = solveCastStrandG08Wrench(columns, target);
    return { axis, sign, valid: proof.valid && proof.rank === 6, magnitudes_N_per_unit: proof.magnitudes, residual: proof.residual };
  }));
  const positiveSpan = { valid: basis.every(row => row.valid), rank: solveCastStrandG08Wrench(columns, [0, 0, 0, 0, 0, 0]).rank, basis,
    semantics: 'nonnegative +/- six unit wrench certificates on current real normals; convex conic combination supports finite intermediate wrenches in this ideal rigid model; no physical preload, strength rating or measured force' };
  return { evaluate, reference, positive_span: positiveSpan, contact_matrix: columns, source_contact_count: contacts.length };
}
