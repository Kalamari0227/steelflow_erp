import type { FactoryWorld } from '../contractsV3';
import registryJson from '../../../shared/motion-recipes.json';
import { parseSceneFrame, SceneFrameError } from '../sceneFrame';
import type { FactorySceneFrame, SceneAssetBinding } from '../sceneFrame';
import { evaluateMotion, parseMotionContext, parseMotionRegistryValue } from './motion/contracts';
import { resolvedAttachment } from './motion/custody';
import { equalData, MotionError, requireMotion } from './motion/errors';
import type { MotionContext } from './motion/context';
import type { ChannelValue, MotionPose } from './motion/shapes';

export type FactoryEntityIdentity = readonly [run: string, type: 'material' | 'fleet' | 'part', id: string, bundle: string];
export type FactorySceneBlock = Readonly<{ code: string; reference: string }>;
export type FactoryMaterialShape = Readonly<{ kind: 'nominal_box'; size_m: readonly [number, number, number] }>;
export type FactoryMaterialProjection = Readonly<{
  identity: FactoryEntityIdentity;
  material: FactoryWorld['materials'][number];
  version: FactoryWorld['material_versions'][number];
  attachment: FactoryWorld['attachments'][number] | null;
  custodian: Readonly<{ owner_id: string; socket_id: string }> | null;
  shape: FactoryMaterialShape | null;
  pose: MotionPose | null;
  blocked: readonly FactorySceneBlock[];
}>;
export type FactoryFleetProjection = Readonly<{
  identity: FactoryEntityIdentity;
  fleet: FactoryWorld['fleet'][number];
  state: FactoryWorld['vehicle_states'][number] | null;
  pose: Readonly<{ position_m: readonly [number, number, number]; yaw_rad: number }> | null;
  asset: SceneAssetBinding | null;
  blocked: readonly FactorySceneBlock[];
}>;
export type FactoryPartProjection = Readonly<{
  identity: FactoryEntityIdentity;
  owner_id: string;
  node_id: string;
  mechanic: SceneAssetBinding['binding']['functions'][number];
  channel: ChannelValue | null;
  execution_ids: readonly string[];
  asset: SceneAssetBinding;
  blocked: readonly FactorySceneBlock[];
}>;
export type FactoryLineageEdge = FactoryWorld['version_edges'][number] & Readonly<{ input_material_id: string; output_material_id: string }>;
export type FactorySceneProjection = Readonly<{
  sourceFrame: FactorySceneFrame;
  frame: Readonly<{ run_id: string; bundle_id: string; bundle_hash: string; revision: number; confirmed_sim_ms: number }>;
  materials: readonly FactoryMaterialProjection[];
  fleet: readonly FactoryFleetProjection[];
  parts: readonly FactoryPartProjection[];
  lineage: Readonly<{
    edges: readonly FactoryLineageEdge[];
    selected: Readonly<{ material_id: string; ancestor_ids: readonly string[]; descendant_ids: readonly string[] }> | null;
  }>;
  blocked: readonly FactorySceneBlock[];
}>;
export type FactorySceneOptions = Readonly<{ previous?: FactorySceneProjection; selectedMaterialId?: string }>;
export type FactorySceneResult =
  | Readonly<{ status: 'accepted'; projection: FactorySceneProjection }>
  | Readonly<{ status: 'rejected'; error: FactorySceneBlock & { readonly cause?: unknown }; retained: FactorySceneProjection | null }>;

const registry = parseMotionRegistryValue(registryJson);
const boxForms: ReadonlySet<string> = new Set(['SLAB', 'BLOOM', 'BILLET', 'HOT_SLAB', 'HOT_BLOOM', 'HOT_BILLET', 'PLATE', 'HOT_PLATE', 'STS_PLATE', 'TI_SLAB', 'TI_PLATE', 'TI_SHEET']);
const block = (code: string, reference: string): FactorySceneBlock => ({ code, reference });

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function nominalShape(version: FactoryMaterialProjection['version'], pose: MotionPose | null): FactoryMaterialShape | null {
  const d = version.dimensions;
  if (!boxForms.has(version.form) || d.length_mm === null || d.width_mm === null || d.thickness_mm === null ||
    d.diameter_mm !== null || d.inner_diameter_mm !== null || (pose !== null && ('internal_feed' in pose.material || 'bath_path' in pose.material))) return null;
  return { kind: 'nominal_box', size_m: [d.length_mm / 1000, d.thickness_mm / 1000, d.width_mm / 1000] };
}

function materialProjection(frame: FactorySceneFrame, context: MotionContext, poses: ReadonlyMap<string, MotionPose>,
  identity: (type: FactoryEntityIdentity[1], id: string) => FactoryEntityIdentity): FactoryMaterialProjection[] {
  return frame.world.materials.filter(m => m.active).map(material => {
    const version = frame.world.material_versions.find(v => v.id === material.current_version_id);
    requireMotion(version !== undefined, 'material_version', material.id);
    const custody = frame.world.attachments.filter(a => a.material_id === material.id && a.acquired_at_ms <= frame.world.run.elapsed_ms &&
      (a.released_at_ms === null || frame.world.run.elapsed_ms < a.released_at_ms));
    requireMotion(custody.length <= 1, 'ambiguous_custody', material.id);
    const attachment = custody[0] ?? null;
    const resolved = attachment === null ? null : resolvedAttachment(attachment, context);
    const custodian = resolved === null ? null : { owner_id: resolved.owner_id, socket_id: resolved.socket_id };
    const pose = poses.get(material.id) ?? null;
    const shape = nominalShape(version, pose);
    const blocked: FactorySceneBlock[] = [];
    if (attachment === null) blocked.push(block('custody_unavailable', material.id));
    if (pose === null) blocked.push(block('authorization_unavailable', material.id));
    if (shape === null) blocked.push(block('shape_unavailable', material.id));
    // An execution-specific qualification must not hide another execution on this owner.
    const executions = new Set(frame.world.transport_jobs.filter(j => j.material_id === material.id).map(j => j.id));
    for (const io of frame.world.batch_io.filter(io => io.material_version_id === version.id)) {
      const process = frame.world.process_batches.find(b => b.id === io.batch_id)?.process_id;
      if (process !== null && process !== undefined) executions.add(process);
    }
    for (const q of frame.qualification.blocked) if (q.owner_id === custodian?.owner_id &&
      (q.execution_id === null || executions.has(q.execution_id))) blocked.push(block(q.code, q.execution_id ?? q.owner_id));
    return { identity: identity('material', material.id), material, version, attachment, custodian, shape, pose, blocked };
  });
}

function lineage(frame: FactorySceneFrame, selectedMaterialId?: string): FactorySceneProjection['lineage'] {
  const versions = new Map(frame.world.material_versions.map(v => [v.id, v.material_id]));
  const edges = frame.world.version_edges.map(edge => {
    const input = versions.get(edge.input_version_id), output = versions.get(edge.output_version_id);
    requireMotion(input !== undefined && output !== undefined, 'material_version', edge.id);
    return { ...edge, input_material_id: input, output_material_id: output };
  });
  if (selectedMaterialId === undefined) return { edges, selected: null };
  function relatives(direction: 'ancestor' | 'descendant'): string[] {
    const found = new Set([selectedMaterialId!]);
    const pending = [selectedMaterialId!];
    while (pending.length) {
      const id = pending.pop();
      for (const e of edges) {
        const from = direction === 'ancestor' ? e.output_material_id : e.input_material_id;
        const to = direction === 'ancestor' ? e.input_material_id : e.output_material_id;
        if (from === id && !found.has(to)) { found.add(to); pending.push(to); }
      }
    }
    found.delete(selectedMaterialId!);
    return [...found].sort();
  }
  return { edges, selected: { material_id: selectedMaterialId, ancestor_ids: relatives('ancestor'), descendant_ids: relatives('descendant') } };
}

function checkPrevious(frame: FactorySceneFrame, previous: FactorySceneProjection): boolean {
  const old = previous.sourceFrame, run = frame.world.run, prior = old.world.run;
  requireMotion(run.id === prior.id, 'scope_changed', 'run');
  requireMotion(run.bundle_id === prior.bundle_id && run.bundle_hash === prior.bundle_hash, 'scope_changed', 'bundle');
  requireMotion(run.revision >= prior.revision, 'stale_frame', 'revision');
  requireMotion(run.elapsed_ms >= prior.elapsed_ms, 'stale_frame', 'confirmed_time');
  if (run.revision === prior.revision) {
    requireMotion(equalData(frame, old), 'revision_conflict', 'revision');
    return true;
  }
  requireMotion(equalData(frame.layout, old.layout), 'pinned_context_changed', 'layout');
  requireMotion(equalData(frame.asset_bindings, old.asset_bindings), 'pinned_context_changed', 'asset_bindings');
  for (const version of frame.world.material_versions) {
    const priorVersion = old.world.material_versions.find(v => v.id === version.id);
    requireMotion(priorVersion === undefined || equalData(version, priorVersion), 'version_conflict', version.id);
  }
  return false;
}

function checkTransitions(frame: FactorySceneFrame, materials: readonly FactoryMaterialProjection[], previous: FactorySceneProjection): void {
  for (const current of materials) {
    const old = previous.materials.find(m => m.material.id === current.material.id);
    if (old === undefined) continue; // Split/merge children retain their new physical IDs; no pose inheritance.
    const envelope = frame.authorizations.find(a => a.material.material_id === current.material.id);
    const boundary = envelope?.boundary;
    if (old.version.id === current.version.id && equalData(old.attachment, current.attachment)) {
      if (boundary == null) continue;
      const priorEnvelope = previous.sourceFrame.authorizations.find(a => a.material.material_id === current.material.id);
      const released = frame.world.attachments.find(a => a.id === boundary.released_attachment_id);
      const priorReleased = previous.sourceFrame.world.attachments.find(a => a.id === boundary.released_attachment_id);
      // An already accepted event can be observed again; its history cannot be replaced.
      requireMotion(frame.world.run.elapsed_ms === previous.sourceFrame.world.run.elapsed_ms &&
        priorEnvelope?.boundary != null &&
        equalData({ ...envelope, revision: 0 }, { ...priorEnvelope, revision: 0 }) &&
        released !== undefined && equalData(released, priorReleased) &&
        old.pose !== null && current.pose !== null &&
        equalData({ ...current.pose, revision: 0 }, { ...old.pose, revision: 0 }),
      'unverified_boundary', current.material.id);
      continue;
    }
    requireMotion(boundary != null && boundary.at_ms === frame.world.run.elapsed_ms &&
      boundary.released_attachment_id === old.attachment?.id && boundary.acquired_attachment_id === current.attachment?.id &&
      boundary.previous_material.material_id === old.material.id && boundary.previous_material.material_version_id === old.version.id,
    'unverified_boundary', current.material.id);
    const released = frame.world.attachments.find(a => a.id === boundary.released_attachment_id);
    requireMotion(released !== undefined && old.attachment !== null &&
      equalData({ ...released, released_at_ms: null }, { ...old.attachment, released_at_ms: null }) &&
      boundary.previous_anchor.owner_id === old.custodian?.owner_id && boundary.previous_anchor.socket_id === old.custodian?.socket_id,
    'unverified_boundary', current.material.id);
    if (old.pose !== null) requireMotion(equalData(boundary.previous_material, old.pose.material), 'unverified_boundary', current.material.id);
  }
}

/**
 * Pure, confirmed-time projection of one strict wire frame. No clock, layout override or LOD input.
 * Nominal dimensions and binding metadata do not certify GLB bytes, mesh geometry or server admission.
 */
export function projectFactoryScene(raw: string | Uint8Array, options: FactorySceneOptions = {}): FactorySceneResult {
  try {
    const sourceFrame = parseSceneFrame(raw);
    const { previous, selectedMaterialId } = options;
    const duplicate = previous !== undefined && checkPrevious(sourceFrame, previous);
    if (duplicate && previous.lineage.selected?.material_id === selectedMaterialId) return { status: 'accepted', projection: previous };
    const { kpis: _kpis, ...snapshot } = sourceFrame.world;
    const context = parseMotionContext({ snapshot, world: sourceFrame.layout, authorizations: sourceFrame.authorizations,
      asset_bindings: sourceFrame.asset_bindings.map(a => a.binding) });
    const run = sourceFrame.world.run;
    const identity = (type: FactoryEntityIdentity[1], id: string): FactoryEntityIdentity => [run.id, type, id, run.bundle_hash];
    const poses = new Map<string, MotionPose>();
    const evaluations = sourceFrame.authorizations.map(envelope => {
      requireMotion(!poses.has(envelope.material.material_id), 'ambiguous_authority', envelope.material.material_id);
      const pose = evaluateMotion(envelope, context, registry);
      poses.set(envelope.material.material_id, pose);
      return { envelope, pose };
    });
    const materials = materialProjection(sourceFrame, context, poses, identity);
    if (previous !== undefined && !duplicate) checkTransitions(sourceFrame, materials, previous);
    const fleet = sourceFrame.world.fleet.map(asset => {
      const states = sourceFrame.world.vehicle_states.filter(v => v.fleet_id === asset.id);
      requireMotion(states.length <= 1, 'ambiguous_vehicle_pose', asset.id);
      const state = states[0] ?? null;
      const binding = sourceFrame.asset_bindings.find(b => b.entity_id === asset.id) ?? null;
      const blocked: FactorySceneBlock[] = [];
      if (state === null) blocked.push(block('vehicle_pose_unavailable', asset.id));
      if (binding === null) blocked.push(block('asset_binding_unavailable', asset.id));
      if (!evaluations.some(e => e.envelope.anchor.owner_id === asset.id)) blocked.push(block('authorization_unavailable', asset.id));
      for (const q of sourceFrame.qualification.blocked) if (q.owner_id === asset.id &&
        (q.execution_id === null || q.execution_id === state?.current_job_id)) blocked.push(block(q.code, q.execution_id ?? q.owner_id));
      return { identity: identity('fleet', asset.id), fleet: asset, state,
        pose: state === null ? null : { position_m: state.position_m, yaw_rad: state.yaw_rad }, asset: binding, blocked };
    });
    const parts = sourceFrame.asset_bindings.flatMap(asset => asset.binding.functions.map(mechanic => {
      const values = evaluations.filter(e => e.envelope.anchor.owner_id === asset.entity_id).flatMap(e =>
        e.pose.channels.filter(c => c.node_id === mechanic.node_id).map(channel => ({ channel, execution_id: e.envelope.execution_id })));
      const channel = values[0]?.channel ?? null;
      requireMotion(values.every(v => equalData(v.channel, channel)), 'ambiguous_channel', JSON.stringify([asset.entity_id, mechanic.node_id]));
      const blocked = [block('part_geometry_unavailable', mechanic.node_id)];
      if (channel === null) {
        blocked.push(block('channel_unavailable', mechanic.node_id));
        for (const q of sourceFrame.qualification.blocked) if (q.owner_id === asset.entity_id) blocked.push(block(q.code, q.execution_id ?? q.owner_id));
      }
      return { identity: identity('part', JSON.stringify([asset.entity_id, mechanic.node_id])), owner_id: asset.entity_id,
        node_id: mechanic.node_id, mechanic, channel, execution_ids: values.map(v => v.execution_id), asset, blocked };
    }));
    const projection = freeze({ sourceFrame,
      frame: { run_id: run.id, bundle_id: run.bundle_id, bundle_hash: run.bundle_hash, revision: run.revision, confirmed_sim_ms: run.elapsed_ms },
      materials, fleet, parts, lineage: lineage(sourceFrame, selectedMaterialId),
      blocked: [block('source_authenticity_unavailable', run.bundle_hash), block('layout_artifact_verification_unavailable', run.bundle_hash)],
    } satisfies FactorySceneProjection);
    return { status: 'accepted', projection };
  } catch (error) {
    if (!(error instanceof SceneFrameError) && !(error instanceof MotionError)) throw error;
    return { status: 'rejected', error: { code: error.code, reference: error.reference, cause: error }, retained: options.previous ?? null };
  }
}
