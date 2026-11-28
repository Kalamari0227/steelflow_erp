import { z } from 'zod';
import { bindMaterial } from './material-join.ts';
import { parseSources, selectionSchema } from './material-sources.ts';

const inputSchema = z.object({ sources: z.unknown(), selection: selectionSchema,
  packetSha256: z.string().regex(/^[a-f0-9]{64}$/),
  provenance: z.object({ execution: z.literal('fresh_isolated_full_v2_fixture_production_callbacks'),
    archive: z.string(), historical_ledger_equal: z.literal(true), historical_custody_equal: z.literal(true),
    sources_unchanged: z.literal(true), pins: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)) }).readonly(),
  operationName: z.string(),
  acquisition: z.object({ product_id: z.string(), source_description: z.string(), source_equipment_id: z.string(),
    initial_materials: z.array(z.object({ run_id: z.string(), id: z.string(), current_version_id: z.string(),
      form: z.string(), weight_kg: z.number(), location_id: z.string() }).readonly()).readonly() }).nullable().readonly(),
});
type LoadedGlb = { readonly level: number; readonly path: string; readonly sha256: string };
type InspectionInput = { readonly payload: unknown; readonly loadedGlbs: readonly LoadedGlb[] };

export function inspectSelectedMaterial(asset: unknown, input: InspectionInput) {
  if (input.payload === undefined) return { status: 'not_selected', operationalAcceptance: false } as const;
  const packet = inputSchema.parse(input.payload);
  const sources = parseSources(packet.sources);
  const result = bindMaterial(sources, asset, packet.selection);
  if (result.status !== 'bound') return result;
  if (input.loadedGlbs.length !== result.glbs.length || result.glbs.some(ref =>
    !input.loadedGlbs.some(loaded => loaded.level === ref.level && loaded.path === ref.path && loaded.sha256 === ref.sha256)))
    return { status: 'invalid_join', code: 'loaded_glb_identity_mismatch', v3Binding: 'unavailable' } as const;
  if (packet.acquisition && (result.predecessor !== null || !packet.acquisition.initial_materials.some(m =>
    m.run_id === result.run.id && m.id === result.input.material_id && m.current_version_id === result.input.id &&
    m.form === result.input.form && m.weight_kg === result.input.weight_kg &&
    m.location_id === result.arrival.transfer?.from_location_id)))
    return { status: 'invalid_join', code: 'acquisition_mismatch', v3Binding: 'unavailable' } as const;
  return { ...result, operationName: packet.operationName,
    acquisition: packet.acquisition ? { ...packet.acquisition, procurementTimestamp: null,
      scope: 'source_known_received_inventory_boundary_of_executed_fixture' } : null,
    provenance: packet.provenance, packetSha256: packet.packetSha256,
    display: `${result.owner} | ${packet.operationName} | ${result.input.material_id} ${result.input.id} (${result.input.form}, ${result.input.weight_kg}kg) → ${result.outputs.map(v => `${v.id} (${v.form}, ${v.weight_kg}kg)`).join(' + ')} | V2 @ ${result.process.start_ms}–${result.process.end_ms}ms`,
  } as const;
}
