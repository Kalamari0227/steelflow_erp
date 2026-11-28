import { assetSchema, selectionSchema } from './material-sources.ts';
import type { MaterialSources } from './material-sources.ts';
export { parseSources } from './material-sources.ts';

const invalid = (code: string) => ({ status: 'invalid_join', code, v3Binding: 'unavailable' } as const);
export function bindMaterial(s: MaterialSources, assetInput: unknown, selectionInput: unknown) {
  const asset = assetSchema.parse(assetInput), selected = selectionSchema.parse(selectionInput);
  if (selected.runId !== s.run.id) return invalid('run_mismatch');
  const p = s.processes.find(row => row.id === selected.processId);
  if (!p || p.material_id !== selected.materialId) return invalid('process_material_mismatch');
  if (p.equipment_id !== asset.owner) return invalid('owner_mismatch');
  const registered = s.assets.find(row => row.owner === asset.owner && row.variant === asset.variant);
  if (!registered || JSON.stringify(registered) !== JSON.stringify(asset)) return invalid('asset_identity_mismatch');
  if (asset.input_form !== p.input_form || asset.output_form !== p.output_form) return invalid('asset_form_mismatch');
  if (p.status !== 'COMPLETED' || p.start_ms === null || p.end_ms === null) return invalid('process_not_executed');
  const movements = s.mass_movements.filter(row => row.process_id === p.id), mass = movements[0];
  if (movements.length !== 1 || !mass) return invalid('mass_missing_or_duplicate');
  const outputs = s.material_versions.filter(v => v.cause_event_id === mass.cause_event_id);
  if (outputs.length !== p.split_count || mass.output_material_ids.length !== p.split_count ||
      outputs.some(v => !mass.output_material_ids.includes(v.material_id) || v.form !== p.output_form)) return invalid('outputs_mismatch');
  const input = s.material_versions.find(v => v.id === selected.inputVersionId);
  if (!input || input.material_id !== p.material_id || input.form !== p.input_form || input.weight_kg !== mass.input_kg ||
      outputs.some(v => v.parent_version_id !== input.id)) return invalid('version_mismatch');
  if (mass.input_material_ids.length !== 1 || mass.input_material_ids[0] !== input.material_id ||
      mass.input_kg + p.additions_kg !== mass.output_kg + p.loss_kg || mass.additions_kg !== p.additions_kg ||
      mass.loss_kg !== p.loss_kg || outputs.reduce((sum, v) => sum + v.weight_kg, 0) !== mass.output_kg)
    return invalid('mass_mismatch');
  if (outputs.some(v => p.split_count === 1 ? v.material_id !== input.material_id || v.ordinal !== input.ordinal + 1 : v.ordinal !== 1))
    return invalid('output_version_mismatch');
  const predecessor = s.processes.find(row => row.id === p.predecessor_id) ?? null;
  if (p.predecessor_id !== null && (!predecessor || predecessor.status !== 'COMPLETED' || predecessor.end_ms === null ||
      predecessor.end_ms > p.start_ms || !s.mass_movements.some(m => m.process_id === predecessor.id && m.cause_event_id === input.cause_event_id)))
    return invalid('predecessor_mismatch');
  if (p.predecessor_id === null && (input.parent_version_id !== null || input.cause_event_id !== null || input.ordinal !== 1))
    return invalid('source_version_mismatch');
  const startEvents = s.events.filter(e => e.process_id === p.id && e.event_type === 'PROCESS_STARTED');
  const endEvents = s.events.filter(e => e.process_id === p.id && e.event_type === 'PROCESS_COMPLETED');
  const cause = s.events.find(e => e.id === mass.cause_event_id);
  if (startEvents.length !== 1 || endEvents.length !== 1 || startEvents[0]?.at_ms !== p.start_ms ||
      startEvents[0]?.material_id !== p.material_id || endEvents[0]?.material_id !== p.material_id ||
      endEvents[0]?.at_ms !== p.end_ms || !cause || cause.process_id !== p.id || cause.at_ms !== p.end_ms ||
      cause.material_id !== p.material_id || cause.event_type !== (p.split_count === 2 ? 'MATERIAL_SPLIT' : 'MATERIAL_TRANSFORMED'))
    return invalid('event_time_mismatch');
  const edges = s.lineage_edges.filter(e => e.process_id === p.id);
  if (p.split_count === 2 && (edges.length !== 2 || outputs.some(v => !edges.some(e => e.parent_material_id === input.material_id &&
      e.child_material_id === v.material_id && e.transferred_kg === v.weight_kg)) || s.materials.find(m => m.id === input.material_id)?.active !== false))
    return invalid('split_lineage_mismatch');
  const inbound = s.transfers.filter(t => t.process_id === p.id && t.material_id === input.material_id);
  const arrivalRows = s.custody.filter(row => row.transfer?.process_id === p.id && row.transfer.status === 'ARRIVED' &&
    row.material_changes.some(m => m.id === input.material_id));
  const arrival = arrivalRows[0];
  if (!arrival || inbound.length !== 1) return invalid('custody_unavailable');
  const transfer = arrival.transfer, carried = arrival.material_changes.find(m => m.id === input.material_id);
  const destinationOwner = s.locations.find(l => l.id === transfer?.to_location_id)?.owner_id;
  if (arrivalRows.length !== 1 || !transfer || transfer.id !== inbound[0]?.id || arrival.identity !== transfer.id ||
      arrival.at_ms > p.start_ms || arrival.at_ms !== transfer.phase_start_ms || destinationOwner !== asset.owner ||
      carried?.current_version_id !== input.id || carried.form !== input.form || carried.weight_kg !== input.weight_kg ||
      carried.location_id !== transfer.to_location_id || !s.events.some(e => e.entity_id === transfer.id && e.at_ms === arrival.at_ms && e.event_type === 'TRANSFER_ARRIVED'))
    return invalid('custody_mismatch');
  const outputCustody = outputs.map(v => ({ version_id: v.id, observation: s.custody.find(row => row.at_ms >= (p.end_ms ?? Infinity) &&
    row.material_changes.some(m => m.id === v.material_id && m.current_version_id === v.id && m.form === v.form && m.weight_kg === v.weight_kg)) ?? null }));
  if (outputCustody.some(({ observation: row }) => row?.transfer && (row.identity !== row.transfer.id ||
    row.at_ms !== row.transfer.phase_start_ms || !s.events.some(e => e.entity_id === row.transfer?.id && e.at_ms === row.at_ms))))
    return invalid('output_custody_mismatch');
  return {
    status: 'bound', scope: 'executed_legacy_v2_operation_observation', run: s.run,
    owner: asset.owner, variant: asset.variant, source: asset.source, glbs: asset.lods,
    process: p, input, outputs, predecessor, mass, cause, startEvent: startEvents[0], endEvent: endEvents[0], edges,
    arrival, outputCustody,
    dimensions: { status: 'unavailable_in_v2_material_and_version', value: null, orderDimensionsUsed: false },
    custodyTiming: { status: 'observed', inputArrivalMs: arrival.at_ms, processStartMs: p.start_ms, processEndMs: p.end_ms,
      outputObservationComplete: outputCustody.every(row => row.observation !== null) },
    v3Binding: 'unavailable', operationalAcceptance: false,
    pendingChecks: ['current_world_run_and_material_binding', 'material_dimensions', 'material_world_pose',
      'support_contact_and_fit', 'batch_load_and_unload_contact', 'handoff_full_cycle', 'hardware_state_activation', 'independent_visual_review'],
  } as const;
}
