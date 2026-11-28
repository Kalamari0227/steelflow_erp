import { z } from 'zod';
import type { RouteTopology } from './routeTopology';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const bounds = z.object({ min: point, max: point });
const finding = z.object({ kind: z.string(), reference_id: z.string(), bounds_m: bounds, status: z.enum(['BLOCKED', 'PENDING']), detail: z.string() });
const aperture = z.object({ id: z.string(), hall_id: z.string(), wall_face_x_m: z.number(), wall_bounds_m: bounds, clear_bounds_m: bounds, required_bounds_m: bounds, source_clearance_m: z.number(), geometry_ids: z.array(z.string()), structural_admission: z.literal('PENDING'), existing_openings: z.array(z.object({ id: z.string(), width_m: z.number(), height_m: z.number(), bounds_m: bounds })) });
const pose = z.object({ position: point, yaw_rad: z.number() });
const qualification = z.object({
  world_sha256: z.string(), corridor_geometry_sha256: z.string(), station_evidence_sha256: z.string(), station_module_sha256: z.string(), proven_forward_edge_ids: z.array(z.string()), geometric_path_connected: z.boolean(),
  operational_clearance_status: z.literal('PENDING'), operational_clearance_witness: z.object({ moving_mesh_id: z.string(), stationary_mesh_id: z.string(), moving_point_m: point, stationary_point_m: point, measured_distance_m: z.number(), source_policy_minimum_m: z.number(), distance_kind: z.literal('actual_vertex_pair_upper_bound'), status: z.literal('BELOW_SOURCE_POLICY_PENDING') }),
  lf_station_state: z.literal('released_extracted_frame73'), cast_station_state: z.literal('initial_supported_frame1'), loaded_world_yaw_rad: z.literal(0), physical_scale: z.literal(1), reverse_scope: z.literal('same_source_shape_reverse_rail_geometry_only'), reverse_custody_admitted: z.literal(false),
  terminals: z.array(z.object({ owner_id: z.enum(['LF-A', 'CAST-SLAB']), qualified_swept_bounds_m: bounds, attributed_intersection_bounds_m: bounds, start_vessel_pose: pose, end_vessel_pose: pose, source_sha256: z.string(), moving_mesh_ids: z.array(z.string()), stationary_mesh_count: z.number(), continuous_distance_m: z.number(), whole_footprint_cleared: z.literal(false) })),
});
const schema = z.object({
  geometric_status: z.enum(['rail_geometry_only_blocked_site', 'designed_apertures_station_attribution_pending', 'continuous_geometric_path_proven', 'station_qualified_geometry_blocked_site']),
  station_qualification: qualification.nullable().optional(),
  source_connection_ids: z.array(z.string()), pending_gates: z.array(z.string()), clearance: z.array(finding), baseline_clearance: z.array(finding).default([]), apertures: z.array(aperture).default([]),
  geometry: z.array(z.object({ id: z.string(), role: z.string(), position_m: point, size_m: point })),
  edges: z.array(z.object({ id: z.string(), direction: z.enum(['loaded', 'empty_return']), length_m: z.number(), geometric_status: z.enum(['registered_rail_geometry', 'blocked']), obstruction_ids: z.array(z.string()) })),
  native_legs: z.array(z.object({ id: z.string(), start_m: point, end_m: point, points_m: z.array(point).optional(), custody_admitted: z.literal(false) })),
});
export type LadleCorridor = z.infer<typeof schema>;
export type LadleAperture = LadleCorridor['apertures'][number];
export function ladleCorridor(data: RouteTopology): LadleCorridor | null {
  return data.ladle_corridor === undefined ? null : schema.parse(data.ladle_corridor);
}
