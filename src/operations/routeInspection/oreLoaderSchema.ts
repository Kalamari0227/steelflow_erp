import { z } from 'zod';

export const orePoint = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const size = orePoint.refine(value => value.every(v => v > 0));
const bounds = z.object({ min: orePoint, max: orePoint });
const pose = z.object({ id: z.string().min(1), position_m: orePoint, size_m: size, yaw_rad: z.literal(0) });
const frame = z.object({ at_s: z.number().finite().nonnegative(), sample_position_m: orePoint, parts: z.array(pose) });
const ownership = z.enum(['stockpile', 'loader', 'belt']);
const materialMesh = z.object({ id: z.string(), material: z.enum(['ORE', 'UNIDENTIFIED_GREY']), color: z.string().regex(/^#[a-f0-9]{6}$/i), vertices_m: z.array(orePoint).min(4), triangles: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative(), z.number().int().nonnegative()])).min(1), bounds_m: bounds, origin: z.enum(['registered_original_scene_geometry', 'project_prepared_source_material']) });
export const oreLoaderSchema = z.object({
  schema_version: z.literal(1), revision: z.literal('task7-ore-loader-v1'), units: z.literal('m'), up_axis: z.literal('Y'), status: z.literal('CONDITIONAL_PROJECT_DESIGN'),
  baseline_sha256: z.string(), charge_bypass_sha256: z.string(), world_sha256: z.string(),
  sources: z.array(z.object({ path: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
  external_sources: z.array(z.object({ source_path: z.string(), resolved_path: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })).length(1),
  source_connection_ids: z.array(z.string()).length(13),
  occurrences: z.array(z.object({ id: z.string(), product_id: z.string(), branch_id: z.string(), source_connection_id: z.string(), from_stage_id: z.string(), to_stage_id: z.string() })).length(26),
  source: z.object({
    owner_id: z.literal('ORE-SOURCE'), original_work_m: orePoint, miniature_work_m: orePoint, registration_translation_m: orePoint,
    source_type: z.literal('REGISTERED_SOURCE_SCENE_GEOMETRY'), shell_representation: z.literal('REGISTER_SOURCE_OPEN_YARD'), replaced_proxy_ids: z.tuple([z.string(), z.string()]),
    selected_pile_id: z.string(), pickup_material_m: orePoint, pickup_contact: z.literal('prepared_original_material_finite_bearing'),
    piles: z.array(materialMesh.extend({ origin: z.literal('registered_original_scene_geometry') })).length(5),
    prepared_meshes: z.tuple([materialMesh.extend({ origin: z.literal('project_prepared_source_material') }), materialMesh.extend({ origin: z.literal('project_prepared_source_material') })]),
    active_material_mesh_ids: z.array(z.string()).length(6),
    preparation: z.object({ kind: z.literal('BOUNDED_ORIGINAL_MATERIAL_PREPARATION'), source_pile_id: z.string(), body_top_m: z.number().finite(), ridge_top_m: z.number().finite(), ridge_half_width_m: z.number().finite().positive(), original_volume_m3: z.number().finite().positive(), retained_volume_m3: z.number().finite().positive(), removed_volume_m3: z.number().finite().nonnegative(), approval: z.literal('PENDING') }),
    fixed_boxes: z.array(pose.extend({ shape: z.literal('box'), role: z.enum(['retaining_frame', 'apron', 'lane_marker']), origin: z.literal('registered_original_scene_geometry') })).length(14), qualification: z.literal('PROJECT_REGISTRATION_NOT_NATIVE_CUSTODY'), initial_source_stability: z.literal('FINITE_PREPARED_BEARING_VERIFIED'),
  }),
  sample: z.object({ size_m: z.tuple([z.literal(.02), z.literal(.02), z.literal(.02)]), mass_kg: z.null(), scope: z.literal('representative_design_granule') }), sample_id: z.literal('ore-loader:sample:20mm'),
  geometry: z.array(pose.extend({ assembly_id: z.literal('ore-loader'), role: z.string().min(1), shape: z.literal('box'), origin: z.literal('new_project_design'), motion_group: z.string().nullable() })).min(1),
  phases: z.array(z.object({ id: z.string(), kind: z.enum(['driven_feed', 'powered_lift', 'carrier_slide', 'split_release', 'gravity']), stage: z.enum(['acquire', 'hoist', 'travel', 'lower', 'release', 'fall', 'belt_travel']), duration_s: z.number().finite().positive(), interpolation: z.enum(['linear', 'gravity']), frames: z.tuple([frame, frame]), contact_ids: z.array(z.string()), support_mode: z.enum(['full_footprint', 'com_bracket', 'gravity']), open_only: z.literal(false), ownership_before: ownership, ownership_after: ownership })).min(7),
  receiver: z.object({ edge_id: z.string(), deck_id: z.string(), entry_m: orePoint, direction_m: orePoint, deck_bounds_m: bounds, handoff_m: orePoint, downstream_m: orePoint, downstream_distance_m: z.number().finite().positive(), release_height_m: z.number().finite().nonnegative() }),
  ratings: z.object({ planned_tracked_metal_kg: z.number().int().nonnegative(), planned_mass_basis: z.literal('tracked_metal_not_ore_gross_or_loader_rating'), original_stock_capacity_kg: z.number().int().nonnegative(), generic_port_capacity_kg: z.number().int().nonnegative(), conveyor_socket_rating_kg: z.number().int().nonnegative(), source_custody: z.literal('PENDING'), loader_rating: z.null() }),
  proof: z.object({ geometry_status: z.literal('VERIFIED_CONDITIONAL'), collisions: z.literal(0), support_failures: z.literal(0), phase_gaps: z.literal(0), structural_admission: z.literal('PENDING'), allowable_structural_span_m: z.null(), initial_tool_contact_m2: z.literal(0), retained_tool_contact_m2: z.number().finite().positive(), initial_material_contact_m2: z.number().finite().positive() }).passthrough(),
  path_admitted: z.literal(false), physical_admitted: z.literal(false), world_publications: z.literal(0), material_admission: z.literal('PENDING'), wll_kg: z.null(), throughput_kg_s: z.null(), limitations: z.array(z.string()),
});
export type OreLoaderPacket = z.infer<typeof oreLoaderSchema>;
