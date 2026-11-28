import { z } from 'zod';
import generated from '../../shared/scene-frame-v1.schema.json';
import registryJson from '../../shared/motion-recipes.json';
import { FactoryWorldShape, factorySnapshotSchema, factoryWorldSchema } from './contractsV3';
import type { FactorySnapshot, FactoryWorld } from './contractsV3';
import { parseFactoryWorld, WorldContractError } from './scene/worldContract';
import type { FactoryWorld as SpatialFactoryWorld } from './scene/worldContract';
import { evaluateMotion, parseMotionRegistryValue } from './scene/motion/contracts';
import { parseMotionContext } from './scene/motion/context';
import { MotionError } from './scene/motion/errors';
import { motionJson } from './scene/motion/json';
import { bindingShape, envelopeShape } from './scene/motion/shapes';
import type { MotionRegistry } from './scene/motion/shapes';
import { admitProfile, matches } from './scene/motion/structure';

export class SceneFrameError extends Error {
  readonly name = 'SceneFrameError';
  constructor(readonly code: 'invalid_contract' | 'frame_mismatch', readonly reference: string, options?: ErrorOptions) {
    super(`${code}: ${reference}`, options);
  }
}
const text = z.string().min(1);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const sceneBinding = z.strictObject({ entity_id: text, variant_id: text, placement_id: text,
  source_hash: digest, bundle_id: text, bundle_hash: digest, binding: bindingShape }).readonly();
const qualificationShape = z.strictObject({ mode: z.enum(['canonical', 'pre_admission']), blocked: z.array(z.strictObject({
  owner_id: text, execution_id: text.nullable(), code: z.enum(['asset_unqualified', 'motion_unqualified', 'projection_unavailable']),
}).readonly()).readonly() }).readonly();
const shape = z.strictObject({ schema_version: z.literal(1), world: z.unknown(), layout: z.unknown(),
  authorizations: z.array(z.unknown()), asset_bindings: z.array(z.unknown()), qualification: qualificationShape });
export type SceneAssetBinding = z.infer<typeof sceneBinding>;
export type SceneQualification = z.infer<typeof qualificationShape>;
export type FactorySceneFrame = {
  readonly schema_version: 1;
  readonly world: FactoryWorld;
  readonly layout: SpatialFactoryWorld;
  readonly authorizations: readonly z.infer<typeof envelopeShape>[];
  readonly asset_bindings: readonly SceneAssetBinding[];
  readonly qualification: SceneQualification;
};
const schema = admitProfile(generated);
const defaultRegistry = parseMotionRegistryValue(registryJson);
function agree(condition: boolean, reference: string): asserts condition {
  if (!condition) throw new SceneFrameError('frame_mismatch', reference);
}

function identity(frame: FactorySceneFrame): void {
  const run = frame.world.run;
  agree(factoryWorldSchema.safeParse(frame.world).success, 'kpis');
  agree(new Set(frame.authorizations.map(a => a.execution_id)).size === frame.authorizations.length, 'authority');
  agree(new Set(frame.asset_bindings.map(b => b.entity_id)).size === frame.asset_bindings.length, 'asset');
  agree(new Set(frame.asset_bindings.map(b => b.placement_id)).size === frame.asset_bindings.length, 'asset');
  for (const asset of frame.asset_bindings) {
    agree(asset.entity_id === asset.binding.owner_id, 'asset');
    agree(asset.bundle_id === run.bundle_id && asset.bundle_hash === run.bundle_hash, 'bundle');
  }
  for (const envelope of frame.authorizations) {
    agree(envelope.run_id === run.id, 'run');
    agree(envelope.bundle_id === run.bundle_id && envelope.bundle_hash === run.bundle_hash, 'bundle');
    agree(envelope.revision === run.revision, 'revision');
    agree(envelope.confirmed_sim_ms === run.elapsed_ms, 'confirmed_time');
    agree(frame.asset_bindings.some(b => b.entity_id === envelope.anchor.owner_id), 'authority');
    agree(frame.world.attachments.some(a => a.id === envelope.attachment_id && a.material_id === envelope.material.material_id), 'authority');
  }
  const qualification = frame.qualification;
  switch (qualification.mode) {
    case 'canonical': agree(qualification.blocked.length === 0, 'qualification'); break;
    case 'pre_admission': agree(run.profile === 'v3_contract_test', 'qualification'); break;
  }
  const blocks = qualification.blocked;
  agree(new Set(blocks.map(b => JSON.stringify([b.owner_id, b.execution_id, b.code]))).size === blocks.length, 'qualification');
  for (const block of blocks) {
    agree(frame.layout.owners.some(o => o.id === block.owner_id), 'qualification');
    if (block.execution_id !== null) agree(
      frame.world.processes.some(p => p.id === block.execution_id && p.equipment_id === block.owner_id) ||
      frame.world.transport_jobs.some(j => j.id === block.execution_id && (j.fleet_id ?? j.equipment_id) === block.owner_id), 'qualification');
    agree(!frame.authorizations.some(a => a.anchor.owner_id === block.owner_id &&
      (block.execution_id === null || a.execution_id === block.execution_id)), 'qualification');
  }
}

function coverage(frame: FactorySceneFrame): void {
  const now = frame.world.run.elapsed_ms;
  const started = (start: number | null): boolean => start !== null && start <= now;
  const processes = frame.world.processes.filter(p => p.status === 'RUNNING' || (p.status === 'BLOCKED' && started(p.start_ms)))
    .map(p => ({ id: p.id, owner: p.equipment_id, start: p.start_ms, end: p.end_ms }));
  const phases = new Set(['EMPTY_APPROACH', 'LOADING', 'MOVING', 'UNLOADING', 'RETURNING']);
  const jobs = frame.world.transport_jobs.filter(j => phases.has(j.status) ||
    ((j.status === 'BLOCKED' || j.status === 'STRUCTURAL_BLOCKED') && started(j.start_ms)))
    .map(j => ({ id: j.id, owner: j.fleet_id ?? j.equipment_id, start: j.start_ms, end: j.end_ms }));
  for (const execution of [...processes, ...jobs]) {
    agree(execution.owner !== null && frame.layout.owners.some(o => o.id === execution.owner), 'authority');
    const blocked = frame.qualification.mode === 'pre_admission' && frame.qualification.blocked.some(b =>
      b.owner_id === execution.owner && (b.execution_id === null || b.execution_id === execution.id));
    if (blocked) continue;
    agree(started(execution.start) && execution.end !== null, 'authority');
    agree(frame.authorizations.some(a => a.execution_id === execution.id && a.anchor.owner_id === execution.owner), 'authority');
  }
}

function layoutReferences(snapshot: FactorySnapshot, layout: SpatialFactoryWorld): void {
  const sockets = new Set(layout.owners.flatMap(o => o.sockets.map(s => `${o.id}\0${s.id}`)));
  for (const slot of [...layout.slots, ...layout.ports]) sockets.add(`${slot.id}\0${slot.socket_id}`);
  const kinds = new Map<string, string>(layout.owners.map(o => [o.id, o.kind]));
  for (const slot of [...layout.slots, ...layout.ports]) kinds.set(slot.id, 'slot');
  const equipment = new Set(layout.owners.filter(o => o.kind === 'equipment').map(o => String(o.id)));
  const nodes = new Set(layout.nodes.map(n => String(n.id)));
  const segments = new Set(layout.segments.map(s => String(s.id)));
  agree(snapshot.attachments.every(a => sockets.has(`${a.owner_id}\0${a.socket_id}`) && kinds.get(a.owner_id) === a.kind) &&
    snapshot.fleet.every(f => sockets.has(`${f.id}\0${f.load_socket_id}`)) &&
    snapshot.processes.every(p => equipment.has(p.equipment_id)) &&
    snapshot.vehicle_states.every(v => nodes.has(v.node_id)) &&
    snapshot.transport_jobs.every(j => nodes.has(j.from_node_id) && nodes.has(j.to_node_id) && (j.equipment_id === null || equipment.has(j.equipment_id))) &&
    snapshot.movement_segments.every(m => segments.has(m.segment_id)) &&
    snapshot.shipment_legs.every(l => nodes.has(l.from_node_id) && nodes.has(l.to_node_id)), 'layout');
}

/** JSON metadata does not prove server admission or source-byte authenticity. */
export function parseSceneFrame(raw: string | Uint8Array, registry: MotionRegistry = defaultRegistry): FactorySceneFrame {
  let value: unknown;
  try { value = motionJson(raw, 'frame'); }
  catch (error) {
    if (!(error instanceof MotionError)) throw error;
    if (error.code === 'invalid_contract') throw new SceneFrameError('invalid_contract', 'frame', { cause: error });
    const normalized = new MotionError(error.code, error.code === 'json' ? 'frame' : error.reference.replace(/^duplicate key: /, ''));
    Object.defineProperty(normalized, 'cause', { value: error, configurable: true });
    throw normalized;
  }
  if (!matches(value, schema, schema)) throw new SceneFrameError('invalid_contract', 'frame');
  const input = shape.parse(value);
  let world: FactoryWorld, layout: SpatialFactoryWorld, snapshot: FactorySnapshot;
  try {
    world = FactoryWorldShape.parse(input.world);
    const { kpis: _kpis, ...state } = world;
    snapshot = factorySnapshotSchema.parse(state);
    layout = parseFactoryWorld(input.layout);
  } catch (error) {
    if (error instanceof z.ZodError || error instanceof WorldContractError) throw new SceneFrameError('invalid_contract', 'world', { cause: error });
    throw error;
  }
  const frame = Object.freeze({ schema_version: 1 as const, world: Object.freeze(world), layout,
    authorizations: Object.freeze(input.authorizations.map(a => envelopeShape.parse(a))),
    asset_bindings: Object.freeze(input.asset_bindings.map(b => sceneBinding.parse(b))), qualification: input.qualification });
  identity(frame);
  coverage(frame);
  layoutReferences(snapshot, layout);
  const context = parseMotionContext({ snapshot, world: layout, authorizations: frame.authorizations, asset_bindings: frame.asset_bindings.map(b => b.binding) });
  if (frame.authorizations.length === 0) {
    const bath = context.asset_bindings.find(b => 'bath_paths' in b);
    if (bath !== undefined) throw new MotionError('bath_unqualified', bath.owner_id);
  }
  for (const envelope of frame.authorizations) {
    try { evaluateMotion(envelope, context, registry); }
    catch (error) {
      if (!(error instanceof MotionError) || error.code !== 'unknown_function') throw error;
      const recipe = registry.recipes.find(r => r.id === envelope.recipe_id);
      const binding = context.asset_bindings.find(b => b.owner_id === envelope.anchor.owner_id);
      if (recipe === undefined || binding === undefined) throw error;
      const expected = new Set(recipe.functions.filter(f => f.policy_id === binding.policy_id && f.kind !== 'unresolved').map(f => f.function_id));
      const supplied = new Set(envelope.channels.map(c => c.function_id));
      if (expected.size === supplied.size && [...expected].every(id => supplied.has(id))) throw error;
      const normalized = new MotionError('unknown_function', envelope.channels.find(c => !expected.has(c.function_id))?.function_id ?? recipe.id);
      Object.defineProperty(normalized, 'cause', { value: error, configurable: true });
      throw normalized;
    }
  }
  return frame;
}
