import { Vector3 } from 'three';
import type { Mesh } from 'three';
import { CastStrandGeometryError } from './castStrandDesign';
import type { prepareCastStrandG08NativeLoads } from './castStrandG08NativeLoads';
import { solveCastStrandG08Wrench } from './castStrandG08Solver';

type Plan = ReturnType<typeof prepareCastStrandG08NativeLoads>;
export function qualifyCastStrandG08NativeLoads(plan: Plan, pose: (time: number) => unknown) {
  const extensions = plan.loaded.filter(mesh => /horizontalExtension/.test(mesh.name));
  const choices: ReadonlyMap<Mesh, number>[] = [];
  const append = (index: number, selected: ReadonlyMap<Mesh, number>) => {
    const mesh = extensions[index]; if (!mesh) { choices.push(selected); return; }
    for (const sign of [-1, 1]) append(index + 1, new Map([...selected, [mesh, sign]]));
  };
  append(0, new Map());
  let cases = 0, forceResidual = 0, momentResidual = 0, maximumReaction = 0, totalMass = 0;
  const wrenchBounds = Array.from({ length: 6 }, () => ({ min: Infinity, max: -Infinity }));
  try {
    for (const segment of plan.segments) for (const endpoint of [segment.start, segment.end]) {
      pose(endpoint);
      for (const sign of [-1, 1]) {
        const accelerations = new Map<Mesh, Vector3>();
        for (const [mesh, delta] of segment.delta) accelerations.set(mesh, delta.clone().multiplyScalar(sign * 6 / (segment.end - segment.start) ** 2));
        for (const extensionEnds of choices) for (const fraction of [0, 1]) for (const payload of [0, 1]) {
          const proof = plan.evaluate({ fraction, accelerations, extensionEnds, payload }); cases++;
          if (!proof.valid) throw new CastStrandGeometryError('Native actual full-frame source or retained-cap wrench enclosure failed');
          forceResidual = Math.max(forceResidual, proof.force_residual_N); momentResidual = Math.max(momentResidual, proof.moment_residual_Nm);
          totalMass = Math.max(totalMass, proof.receiver_mass_kg + proof.sender_mass_kg);
          for (const reaction of [...proof.receiver.reactions, ...proof.sender.reactions]) maximumReaction = Math.max(maximumReaction, reaction.compression_N);
          proof.required_source_wrench_N_Nm.forEach((value, i) => { const row = wrenchBounds[i]; if (row) { row.min = Math.min(row.min, value); row.max = Math.max(row.max, value); } });
        }
      }
    }
    const negative = [-1, 1].flatMap(sign => [0, 2].map(axis => {
      const columns = plan.mount.contact_matrix.filter(column => (column[axis] ?? 0) * sign <= .5), target = Array.from({ length: 6 }, (_, i) => i === axis ? sign * .01 : 0);
      return { axis, sign, rejected: !solveCastStrandG08Wrench(columns, target).valid };
    }));
    if (negative.some(row => !row.rejected)) throw new CastStrandGeometryError('Actual native missing-direction key negative control did not reject');
    return { valid: true, cases, phases: plan.segments.length, fixed_mass_kg: plan.receiver.fixed_mass_kg, total_mass_bound_kg: totalMass, source_wrench_bounds_N_Nm: wrenchBounds,
      force_residual_N: forceResidual, moment_residual_Nm: momentResidual, maximum_individual_contact_reaction_N: maximumReaction,
      positive_source_span: plan.mount.positive_span, positive_old_cap_span: plan.old_cap_positive_basis, missing_direction_negative_controls: negative,
      method: 'actual closed triangle mass/centroids, constant telescoping mass envelope, full cubic acceleration interval and affine pose/extension-COM endpoint box; exact positive +/-six-basis conic certificate covers all finite intermediate wrenches and independent6D perturbations',
      specimen_design_weight_N: 1, gravity_m_s2: 9.81, metal_density_kg_m3: 7850, measured: false, rigid_model_assumption: true, source_boundary_rating_verified: false };
  } finally { pose(0); }
}
