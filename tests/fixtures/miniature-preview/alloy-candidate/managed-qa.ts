import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { bindMaterial } from './material-join.ts';
import { MaterialSourceError, parseSources, selectionSchema } from './material-sources.ts';
import type { MaterialSelection } from './material-sources.ts';

const receiptSchema = z.object({ execution: z.literal('fresh_isolated_full_v2_fixture_production_callbacks'), pid: z.number().int().positive(),
  archive: z.string(), historical_ledger_equal: z.literal(true), historical_custody_equal: z.literal(true),
  initial_full_fixture_equal: z.literal(true), sources_unchanged: z.literal(true), full_fixture_materials: z.number().int(),
  full_fixture_events: z.number().int(), glb_owner_checks: z.number().int(),
  glb_form_extras_missing: z.array(z.string()).readonly(),
  full_fixture_mass_balance: z.object({ initial_kg: z.number(), additions_kg: z.number(), active_kg: z.number(), loss_kg: z.number() }).readonly(),
  pins: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).readonly(),
}).readonly();
const metadataSchema = z.object({ provenance: receiptSchema,
  route_names: z.record(z.string(), z.string()).readonly(),
  acquisition: z.array(z.object({ product_id: z.string(), source_description: z.string(), source_equipment_id: z.string(),
    initial_materials: z.array(z.object({ run_id: z.string(), id: z.string(), current_version_id: z.string(),
      form: z.string(), weight_kg: z.number(), location_id: z.string() }).readonly()).readonly(),
  }).readonly()).readonly(),
}).readonly();
const execute = promisify(execFile);

export async function executeLegacyV2(root: string) {
  const generator = fileURLToPath(new URL('./generate.py', import.meta.url));
  const { stdout, stderr } = await execute(resolve(root, 'backend/.venv/bin/python'), ['-B', generator, resolve(root)], {
    cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', STEELFLOW_DATABASE_URL: 'sqlite:///:memory:' },
    timeout: 90_000, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
  });
  if (stderr.length) throw new MaterialSourceError(`generator_stderr:${stderr}`);
  const raw: unknown = JSON.parse(stdout);
  return { sources: parseSources(raw), metadata: metadataSchema.parse(raw),
    packetSha256: createHash('sha256').update(stdout).digest('hex'), packetBytes: Buffer.byteLength(stdout) } as const;
}
export type LegacyExecution = Awaited<ReturnType<typeof executeLegacyV2>>;

export function selectedInspectionPacket(execution: LegacyExecution, selection: MaterialSelection) {
  const s = execution.sources, selected = selectionSchema.parse(selection);
  const process = s.processes.find(row => row.id === selected.processId);
  const asset = s.assets.find(row => row.owner === process?.equipment_id);
  if (!asset) throw new MaterialSourceError('selected_asset_missing');
  const result = bindMaterial(s, asset, selected);
  if (result.status !== 'bound') throw new MaterialSourceError(result.code);
  const processIds = new Set([result.process.id, result.predecessor?.id]);
  const versionIds = new Set([result.input.id, ...result.outputs.map(v => v.id)]);
  const materialIds = new Set([result.input.material_id, ...result.outputs.map(v => v.material_id)]);
  const custody = [result.arrival, ...result.outputCustody.flatMap(row => row.observation ? [row.observation] : [])];
  const transferIds = new Set(custody.flatMap(row => row.transfer ? [row.transfer.id] : []));
  const sources = parseSources({ ...s,
    assets: [asset], materials: s.materials.filter(m => materialIds.has(m.id)),
    processes: s.processes.filter(p => processIds.has(p.id)), material_versions: s.material_versions.filter(v => versionIds.has(v.id)),
    mass_movements: s.mass_movements.filter(m => processIds.has(m.process_id)),
    lineage_edges: result.edges, transfers: s.transfers.filter(t => transferIds.has(t.id)), custody,
    events: s.events.filter(e => processIds.has(e.process_id ?? '') || transferIds.has(e.entity_id)),
    locations: s.locations.filter(l => custody.some(row => row.transfer?.to_location_id === l.id)),
  });
  return { sources, selection: selected, packetSha256: execution.packetSha256,
    provenance: execution.metadata.provenance,
    operationName: execution.metadata.route_names[result.process.route_step_id] ?? result.process.source_step_id,
    acquisition: result.predecessor === null ? execution.metadata.acquisition.find(row =>
      row.initial_materials.some(m => m.current_version_id === result.input.id)) ?? null : null,
  } as const;
}
