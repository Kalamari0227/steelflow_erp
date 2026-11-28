import { z } from 'zod';
import { postBFFail } from './postBFRecordSources';

const event = z.object({ id: z.string(), event_type: z.enum(['PROCESS_STARTED', 'PROCESS_COMPLETED', 'MATERIAL_TRANSFORMED', 'TRANSFER_STARTED', 'TRANSFER_LOADING', 'TRANSFER_DEPARTED', 'TRANSFER_UNLOADING', 'TRANSFER_ARRIVED']), at_ms: z.number().int().nonnegative(), process_id: z.string(), from_location_id: z.string().nullable(), to_location_id: z.string().nullable() }).readonly();
const unit = z.object({ product_id: z.string(), material_id: z.string(), input_version_id: z.string(), hot_metal_version_id: z.string(), bof_output_version_id: z.string(), transfer_id: z.string(), dispatch_wait_ms: z.number().int().nonnegative(), bof_wait_ms: z.number().int().nonnegative(), events: z.array(event).length(11).readonly() }).readonly();
const receipt = z.object({ schema_version: z.literal(1), authority: z.literal('isolated_scheduler_fixture'), live_execution: z.literal(false), physical_path_admitted: z.literal(false), run_id: z.string(), evidence_path: z.string(), evidence_sha256: z.literal('a9cca8e90ea9523728b625a61628e24688b6db522bc85959fe143cdc517247bc'), source_hashes: z.record(z.string(), z.string()), units: z.array(unit).length(15) });
export type PostBFReplay = {
  readonly authority: 'isolated_scheduler_fixture'; readonly live_execution: false; readonly physical_path_admitted: false;
  readonly run_id: string; readonly evidence_path: string; readonly evidence_sha256: string;
  readonly units: readonly z.infer<typeof unit>[];
};

export function readPostBFReplay(text: string, productId: string, sources: readonly { readonly path: string; readonly sha256: string }[]): PostBFReplay {
  const parsed = receipt.parse(JSON.parse(text));
  for (const source of sources) {
    const hash = parsed.source_hashes[source.path];
    if (hash !== undefined && hash !== source.sha256) return postBFFail('격리 원장 출처 불일치');
  }
  const selected = parsed.units.filter(row => row.product_id === productId);
  if (selected.length === 0) return postBFFail('격리 원장 제품 누락');
  for (const row of selected) {
    if (row.input_version_id !== `${row.material_id}:V02` || row.hot_metal_version_id !== `${row.material_id}:V03` || row.bof_output_version_id !== `${row.material_id}:V04` || row.transfer_id !== `TR-PROC-${row.material_id}-${productId}:cs-bof-PATH-BF-A--BOF-A`) return postBFFail('격리 원장 물질·버전');
    const expected = ['PROCESS_STARTED', 'PROCESS_COMPLETED', 'MATERIAL_TRANSFORMED', 'TRANSFER_STARTED', 'TRANSFER_LOADING', 'TRANSFER_DEPARTED', 'TRANSFER_UNLOADING', 'TRANSFER_ARRIVED', 'PROCESS_STARTED', 'PROCESS_COMPLETED', 'MATERIAL_TRANSFORMED'];
    for (const [index, event] of row.events.entries()) {
      const previous = row.events[index - 1];
      if (event.event_type !== expected[index] || !event.id.startsWith(`${parsed.run_id}:E`) || event.process_id !== `PROC-${row.material_id}-${productId}:${index < 3 ? 'cs-bf' : 'cs-bof'}` || (previous && event.at_ms < previous.at_ms)) return postBFFail('격리 원장 이벤트 순서');
    }
  }
  return { authority: parsed.authority, live_execution: parsed.live_execution, physical_path_admitted: parsed.physical_path_admitted, run_id: parsed.run_id, evidence_path: parsed.evidence_path, evidence_sha256: parsed.evidence_sha256, units: selected };
}
