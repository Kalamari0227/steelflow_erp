import { z } from 'zod';

const id = z.string().min(1), ms = z.number().int().nonnegative(), kg = z.number().int().nonnegative();
const entity = z.object({ run_id: id, id });
const version = entity.extend({ material_id: id, ordinal: z.number().int().positive(), parent_version_id: id.nullable(),
  form: id, weight_kg: kg, cause_event_id: id.nullable() }).readonly();
const material = entity.extend({ current_version_id: id, lineage_id: id, lot_id: id, form: id, weight_kg: kg,
  location_id: id, active: z.boolean(), availability_status: id }).readonly();
const process = entity.extend({ material_id: id, equipment_id: id, predecessor_id: id.nullable(),
  route_step_id: id, source_step_id: id, step_ordinal: ms, status: id,
  input_form: id, output_form: id, start_ms: ms.nullable(), end_ms: ms.nullable(),
  split_count: z.union([z.literal(1), z.literal(2)]), additions_kg: kg, loss_kg: kg }).readonly();
const movement = entity.extend({ process_id: id, cause_event_id: id, input_material_ids: z.array(id).readonly(),
  output_material_ids: z.array(id).readonly(), input_kg: kg, output_kg: kg, additions_kg: kg, loss_kg: kg }).readonly();
const event = entity.extend({ process_id: id.nullable(), material_id: id.nullable(), entity_id: id,
  event_type: id, at_ms: ms, occurred_at: id }).readonly();
const transfer = entity.extend({ process_id: id.nullable(), material_id: id, status: id, from_location_id: id,
  to_location_id: id, vehicle_id: id.nullable(), crane_id: id.nullable(), mode: id,
  phase_start_ms: ms.nullable(), phase_end_ms: ms.nullable() }).readonly();
const custody = z.object({ callback: id, at_ms: ms, identity: id, material_changes: z.array(material).readonly(),
  transfer: transfer.nullable() }).readonly();
const ref = z.object({ path: id, sha256: z.string().regex(/^[a-f0-9]{64}$/) });
export const assetSchema = z.object({ owner: id, variant: id, family: z.enum(['stainless', 'titanium']),
  input_form: id, output_form: id, source: ref.readonly(),
  lods: z.array(ref.extend({ level: ms }).readonly()).min(1).readonly() }).readonly();
export const selectionSchema = z.object({ runId: id, processId: id, materialId: id, inputVersionId: id }).readonly();
export type MaterialSelection = z.infer<typeof selectionSchema>;
export type MaterialAsset = z.infer<typeof assetSchema>;
export const sourcesSchema = z.object({ schema_version: z.literal(2),
  run: z.object({ id, elapsed_ms: ms, epoch_at: id }).readonly(),
  materials: z.array(material).readonly(), material_versions: z.array(version).readonly(),
  processes: z.array(process).readonly(), mass_movements: z.array(movement).readonly(),
  events: z.array(event).readonly(), transfers: z.array(transfer).readonly(),
  lineage_edges: z.array(entity.extend({ parent_material_id: id, child_material_id: id, process_id: id, transferred_kg: kg }).readonly()).readonly(),
  custody: z.array(custody).readonly(), assets: z.array(assetSchema).readonly(),
  locations: z.array(z.object({ id, owner_id: id }).readonly()).readonly(),
}).readonly();
export type MaterialSources = z.infer<typeof sourcesSchema>;
export function parseSources(input: unknown): MaterialSources {
  const s = sourcesSchema.parse(input);
  for (const group of [s.materials, s.material_versions, s.processes, s.mass_movements, s.events, s.transfers, s.lineage_edges]) {
    if (group.some(row => row.run_id !== s.run.id) || new Set(group.map(row => row.id)).size !== group.length)
      throw new MaterialSourceError('run_or_duplicate_identity');
  }
  for (const row of s.custody) {
    if (row.material_changes.some(m => m.run_id !== s.run.id) || (row.transfer && row.transfer.run_id !== s.run.id))
      throw new MaterialSourceError('custody_run_mismatch');
  }
  return s;
}
export class MaterialSourceError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.name = 'MaterialSourceError'; this.code = code; }
}
