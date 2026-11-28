import { z } from 'zod';
import type { RouteTopology, RouteTransition } from './routeTopology';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const bounds = z.object({ min: point, max: point });
export const chargeEquipmentSchema = z.object({ owner_id: z.literal('CHARGE-A'), asset_id: z.string(), source_glb_path: z.string().regex(/^public\/assets\//), source_glb_sha256: z.string().regex(/^[0-9a-f]{64}$/), position_m: point, yaw_rad: z.number(), scale: z.tuple([z.literal(1), z.literal(1), z.literal(1)]), native_bounds_m: bounds });
const schema = z.object({
  status: z.literal('PENDING'), path_admitted: z.literal(false), physical_admitted: z.literal(false), world_publications: z.literal(0),
  source_connection_ids: z.array(z.string()).length(13), world_sha256: z.string(), sources: z.array(z.object({ path: z.string(), sha256: z.string() })),
  equipment: chargeEquipmentSchema, nominal_draft_work_m: point, receptor_m: point, rim_bounds_m: bounds, throat_bounds_m: bounds, column_patch_bounds_m: bounds,
  nominal_pads: z.array(z.object({ socket_id: z.string(), source_node_id: z.string(), source_local_m: point, position_m: point, declared_max_load_kg: z.number(), status: z.literal('NOMINAL_ONLY') })),
  states: z.array(z.object({ status: z.enum(['CLOSED', 'OPEN_LOCAL_COLUMN_ONLY']), source_time_s: z.number(), gate_translation_m: point, gate_occlusion_area_m2: z.number(), landing_coverage_m2: z.number(), triangles: z.array(z.object({ source_node_id: z.string(), triangle_id: z.number(), area_m2: z.number(), min_y_m: z.number(), max_y_m: z.number() })) })),
  final_gap: z.object({ arrival_node_id: z.string(), arrival_m: point, receptor_m: point, horizontal_m: z.number(), drop_m: z.number(), status: z.literal('BLOCKED'), render_line: z.literal(false), blockers: z.array(z.object({ kind: z.enum(['ladle_clearance', 'footprint', 'hall_wall']), reference_id: z.string(), position_m: point, detail: z.string(), required_top_m: z.number().nullable(), profile_id: z.string().nullable() })) }),
  limitations: z.array(z.string()),
});
export type ChargeIntake = z.infer<typeof schema>;
export type ChargeView = 'closed' | 'open' | 'gap';
export function chargeIntake(data: RouteTopology): ChargeIntake | null {
  const nested = z.object({ charge_intake: schema.nullable().optional() }).parse(data.raw_corridor ?? {});
  return nested.charge_intake ?? null;
}
export function chargeForLeg(data: RouteTopology, leg?: RouteTransition): ChargeIntake | null {
  const intake = chargeIntake(data);
  return intake && leg?.source_ids.some(id => intake.source_connection_ids.includes(id)) ? intake : null;
}
