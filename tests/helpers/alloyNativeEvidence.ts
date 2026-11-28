import { expect } from '@playwright/test';
import type { CandidateAsset, CandidateInspection } from '../fixtures/miniature-preview/alloy-candidate/viewer';
import { executeLegacyV2, selectedInspectionPacket } from '../fixtures/miniature-preview/alloy-candidate/managed-qa';
import { bindMaterial } from '../fixtures/miniature-preview/alloy-candidate/material-join';
import { inspectSelectedMaterial } from '../fixtures/miniature-preview/alloy-candidate/material-inspection';

export async function readNativeObservation() {
  const execution = await executeLegacyV2(process.cwd()), s = execution.sources;
  const packets: Record<string, ReturnType<typeof selectedInspectionPacket>> = {};
  for (const asset of s.assets) {
    const matches = s.processes.filter(p => p.equipment_id === asset.owner && p.route_step_id.split(':')[0] === asset.owner.slice(0, -3).toLowerCase());
    const process = matches[0];
    if (matches.length !== 1 || !process) throw new Error('Ambiguous executed owner/product route: ' + asset.owner);
    const mass = s.mass_movements.find(m => m.process_id === process.id);
    const output = s.material_versions.find(v => v.cause_event_id === mass?.cause_event_id);
    if (!output?.parent_version_id) throw new Error('Missing actual input version: ' + asset.owner);
    packets[asset.owner] = selectedInspectionPacket(execution, { runId: s.run.id, processId: process.id,
      materialId: process.material_id, inputVersionId: output.parent_version_id });
  }
  return packets;
}
export function rejectNativeInputs(packets: Awaited<ReturnType<typeof readNativeObservation>>) {
  const packet = packets['TI-CR-05'];
  if (!packet) throw new Error('Actual VAF packet missing');
  const asset = packet.sources.assets[0];
  if (!asset) throw new Error('Actual VAF asset missing');
  const output = bindMaterial(packet.sources, asset, packet.selection);
  if (output.status !== 'bound') throw new Error('Actual VAF positive control did not bind');
  const cases = [
    { name: 'selected_owner_mismatch', expected: 'owner_mismatch', result: bindMaterial(packet.sources, { ...asset, owner: 'TI-SHEET-05' }, packet.selection) },
    { name: 'output_used_as_input', expected: 'version_mismatch', result: bindMaterial(packet.sources, asset, { ...packet.selection, inputVersionId: output.outputs[0]?.id }) },
    { name: 'loaded_glb_identity_mismatch', expected: 'loaded_glb_identity_mismatch', result: inspectSelectedMaterial(asset, { payload: packet, loadedGlbs: asset.lods.map(l => ({ ...l, sha256: '0'.repeat(64) })) }) },
    { name: 'missing_arrival_custody', expected: 'custody_unavailable', result: bindMaterial({ ...packet.sources, custody: [] }, asset, packet.selection) },
  ];
  for (const row of cases) {
    expect(row.result.status).toBe('invalid_join');
    if (row.result.status !== 'invalid_join') throw new Error('Invalid native input accepted: ' + row.name);
    expect(row.result.code).toBe(row.expected);
  }
  return { runId: packet.sources.run.id, packetSha256: packet.packetSha256, scope: 'fresh_executed_V2_contract_negatives_no_contact_claim', cases };
}
export function assertNativeInspection(asset: CandidateAsset, inspection: CandidateInspection) {
  const bound = inspection.materialInspection;
  expect(bound.status, asset.owner + ' executed native V2 join').toBe('bound');
  if (bound.status !== 'bound') throw new Error('Native V2 join failed: ' + bound.status);
  expect(bound.scope).toBe('executed_legacy_v2_operation_observation');
  expect(bound.owner).toBe(inspection.owner); expect(bound.variant).toBe(inspection.variant);
  expect(bound.source).toEqual(inspection.source);
  expect(bound.process.equipment_id).toBe(asset.owner);
  expect(bound.input.form).toBe(asset.input_form);
  expect(bound.outputs.map(v => v.parent_version_id)).toEqual(bound.outputs.map(() => bound.input.id));
  expect(bound.outputs.map(v => v.form)).toEqual(bound.outputs.map(() => asset.output_form));
  expect(bound.v3Binding).toBe('unavailable'); expect(bound.operationalAcceptance).toBe(false);
}
