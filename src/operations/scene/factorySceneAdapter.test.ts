import { describe, expect, it } from 'vitest';
import corpus from '../../../shared/fixtures/scene-frame-v1-cases.json';
import { parseSceneFrame } from '../sceneFrame';
import type { FactorySceneFrame } from '../sceneFrame';
import { boundaryCase, furnaceCase } from './motion/testFixtures';
import type { Fixture } from './motion/testFixtures';
import { projectFactoryScene } from './factorySceneAdapter';
import type { FactorySceneProjection } from './factorySceneAdapter';

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Frame = Mutable<FactorySceneFrame>;
function frame(id = 'real_mobile_authority'): Frame {
  const row = corpus.cases.find(c => c.id === id);
  if (!row) throw new Error(`Missing fixture: ${id}`);
  return JSON.parse(row.raw);
}
function mobile(): Frame {
  const f = frame();
  const dimensions = { length_mm: 1000, width_mm: 500, thickness_mm: 100, diameter_mm: null, inner_diameter_mm: null };
  Object.assign(f.world.materials[0]!, { form: 'SLAB', dimensions });
  Object.assign(f.world.material_versions[0]!, { form: 'SLAB', dimensions });
  Object.assign(f.authorizations[0]!.material, { form: 'SLAB', dimensions, support_local_mm: [0, -50, 0] });
  f.asset_bindings[0]!.binding.sockets[0]!.family = 'SLAB';
  return f;
}
function accepted(f: Frame, previous?: FactorySceneProjection, selectedMaterialId?: string): FactorySceneProjection {
  expect(() => parseSceneFrame(JSON.stringify(f))).not.toThrow();
  const result = projectFactoryScene(JSON.stringify(f), { previous, selectedMaterialId });
  expect(result.status, result.status === 'rejected' ? JSON.stringify(result.error) : '').toBe('accepted');
  if (result.status !== 'accepted') throw new Error(JSON.stringify(result.error));
  return result.projection;
}
function reject(raw: string, code: string, reference: string, previous?: FactorySceneProjection): void {
  const result = projectFactoryScene(raw, { previous });
  expect(result).toMatchObject({ status: 'rejected', error: { code, reference } });
  if (result.status !== 'rejected') throw new Error('Expected rejection');
  expect(result.retained).toBe(previous ?? null);
}
function advance(f: Frame, revision = 1, time = 1100): void {
  Object.assign(f.world.run, { revision, elapsed_ms: time });
  f.world.kpis.revision = revision;
  for (const a of f.authorizations) Object.assign(a, { revision, confirmed_sim_ms: time });
}
function wrapped(input: Fixture): Frame {
  const base = frame('eligible_process_with_authority');
  return JSON.parse(JSON.stringify({ ...base, world: { ...input.context.snapshot, kpis: base.world.kpis },
    layout: input.context.world, authorizations: [input.envelope], asset_bindings: input.context.asset_bindings.map(binding => ({
      ...base.asset_bindings[0], entity_id: binding.owner_id, binding,
    })),
  }));
}
function boundaryFrames(gap = 0): { prior: Frame; next: Frame } {
  const next = wrapped(boundaryCase(gap));
  for (const a of next.world.attachments) if (a.material_id !== 'stock-coil') a.acquired_at_ms = 0;
  advance(next, 1, 1000);
  const prior: Frame = JSON.parse(JSON.stringify(next));
  const b = prior.authorizations[0]!.boundary!;
  const old = prior.world.material_versions.find(v => v.id === b.previous_material.material_version_id)!;
  Object.assign(prior.world.materials[0]!, { current_version_id: old.id, form: old.form, dimensions: old.dimensions });
  prior.world.material_versions = prior.world.material_versions.filter(v => v.id !== 'stock-coil-v2');
  for (const io of prior.world.batch_io) if (io.material_version_id === 'stock-coil-v2') io.material_version_id = old.id;
  prior.world.attachments = prior.world.attachments.filter(a => a.id !== b.acquired_attachment_id);
  prior.world.attachments.find(a => a.id === b.released_attachment_id)!.released_at_ms = null;
  Object.assign(prior.authorizations[0]!, { material: b.previous_material, anchor: b.previous_anchor, attachment_id: b.released_attachment_id, boundary: null });
  advance(prior, 0, 999);
  prior.authorizations[0]!.effective_sim_ms = 999;
  return { prior, next };
}

describe('standalone strict factory scene projection', () => {
  // Catches duplicated material rendering, vehicle/material root confusion and invented parts.
  it('atomic_frame_to_single_physical_entities', () => {
    const f = mobile(), raw = JSON.stringify(f);
    const p = accepted(f, undefined, 'out-a');
    expect(p.sourceFrame).toEqual(parseSceneFrame(raw));
    expect(p.materials.map(m => m.material.id)).toEqual(['stock-coil', 'out-a', 'out-b']);
    const stock = p.materials[0]!;
    expect(stock.identity).toEqual(['factory-contract-run', 'material', 'stock-coil', f.world.run.bundle_hash]);
    expect(stock.version.id).toBe('stock-coil-v1');
    expect(stock.shape).toEqual({ kind: 'nominal_box', size_m: [1, 0.1, 0.5] });
    expect(stock.pose).toMatchObject({ position_m: [5, 2.05, 3], contact_m: [5, 2, 3], progress: 0.5, phase_complete: false });
    expect(stock.pose!.orientation_xyzw).toEqual([0, expect.closeTo(Math.SQRT1_2, 10), 0, expect.closeTo(Math.SQRT1_2, 10)]);
    expect(stock.custodian).toEqual({ owner_id: 'contract-mobile-truck', socket_id: 'load' });
    expect(stock.attachment!.id).toBe('custody-stock-coil');
    expect(p.fleet[0]!.pose).toEqual({ position_m: [5, 2, 3], yaw_rad: Math.PI / 2 });
    expect(p.parts.map(part => [part.owner_id, part.node_id, part.channel?.kind, part.channel?.value])).toEqual([
      ['contract-mobile-truck', 'wheel_rotation', 'rotation', 0], ['contract-mobile-truck', 'steering', 'rotation', 0],
    ]);
    expect(p.parts[0]!.asset.source_hash).toBe(f.asset_bindings[0]!.source_hash);
    expect(p.parts[0]!.execution_ids).toEqual(['mobile-job']);
    expect(p.materials[1]!).toMatchObject({ pose: null, custodian: { owner_id: 'BF-A', socket_id: 'rail-a' } });
    expect(p.materials[1]!.blocked).toContainEqual({ code: 'authorization_unavailable', reference: 'out-a' });
    expect(p.lineage.edges).toHaveLength(4);
    expect(p.lineage.selected).toEqual({ material_id: 'out-a', ancestor_ids: ['in-a', 'in-b'], descendant_ids: [] });
    expect(p.lineage.edges[0]).toMatchObject({ input_material_id: 'in-a', output_material_id: 'out-a', transferred_kg: 475, batch_id: 'batch-merge-split' });
    const parent = accepted(f, undefined, 'in-a');
    expect(parent.lineage.selected!.descendant_ids).toEqual(['out-a', 'out-b']);
    expect(JSON.stringify(f)).toBe(raw);
    expect(Object.isFrozen(p.sourceFrame.world.materials)).toBe(true);
    // No LOD input exists; repeated projection preserves physical IDs and contacts.
    for (let i = 0; i < 3; i++) expect(accepted(f).materials.map(m => [m.identity, m.pose])).toEqual(p.materials.map(m => [m.identity, m.pose]));
  });

  // Catches bypassing the wire parser and acceptance of inconsistent or unproven frames.
  it('reject_mixed_world_or_boundary_extrapolation', () => {
    const base = mobile(), p = accepted(base);
    for (const [id, code, reference] of [
      ['mixed_run', 'frame_mismatch', 'run'], ['mixed_bundle', 'frame_mismatch', 'bundle'],
      ['mixed_revision', 'frame_mismatch', 'revision'], ['mixed_confirmed_time', 'frame_mismatch', 'confirmed_time'],
    ]) {
      const row = corpus.cases.find(c => c.id === id);
      if (!row) throw new Error(`Missing negative fixture: ${id}`);
      reject(row.raw, code!, reference!, p);
    }
    const missing = mobile(); missing.authorizations = [];
    reject(JSON.stringify(missing), 'frame_mismatch', 'authority', p);
    const duplicate = mobile(); duplicate.world.material_versions.push(structuredClone(duplicate.world.material_versions[0]!));
    reject(JSON.stringify(duplicate), 'invalid_contract', 'world', p);
    const custody = mobile(); custody.world.attachments.push({ ...custody.world.attachments[1]!, id: 'second-custodian', released_at_ms: 1200 });
    advance(custody);
    reject(JSON.stringify(custody), 'ambiguous_custody', 'out-a', p);
    const authority = mobile();
    authority.authorizations.push({ ...structuredClone(authority.authorizations[0]!), execution_id: 'custody-stock-coil', execution_kind: 'logistics', recipe_id: 'motion:scope:road:load' });
    for (const c of authority.authorizations[1]!.channels) c.window_id = 'load';
    advance(authority);
    reject(JSON.stringify(authority), 'ambiguous_authority', 'stock-coil', p);
    const drift = mobile(); advance(drift); drift.layout.segments[0]!.speed_m_per_sim_s = 3;
    reject(JSON.stringify(drift), 'pinned_context_changed', 'layout', p);
    const changed = mobile(); changed.world.run.speed = 2;
    reject(JSON.stringify(changed), 'revision_conflict', 'revision', p);
    const newer = mobile(); advance(newer, 2, 1200); const current = accepted(newer);
    reject(JSON.stringify(base), 'stale_frame', 'revision', current);
    const backwards = mobile(); advance(backwards, 3, 1100);
    reject(JSON.stringify(backwards), 'stale_frame', 'confirmed_time', current);
    const transition = mobile(); advance(transition);
    transition.world.attachments[0]!.released_at_ms = 1100;
    transition.world.attachments.push({ ...transition.world.attachments[0]!, id: 'next-custody', acquired_at_ms: 1100, released_at_ms: null });
    transition.authorizations[0]!.attachment_id = 'next-custody';
    reject(JSON.stringify(transition), 'unverified_boundary', 'stock-coil', p);
    const rewritten = mobile(); advance(rewritten);
    Object.assign(rewritten.world.attachments[1]!, { owner_id: 'v2:roller-slot', socket_id: 'roller-a' });
    reject(JSON.stringify(rewritten), 'unverified_boundary', 'out-a', p);
    reject('{"schema_version":1,"schema_version":1}', 'duplicate', 'schema_version', p);
    reject('{"schema_version":2}', 'invalid_contract', 'frame', p);
    reject(JSON.stringify(base).replace('"elapsed_ms":1000', '"elapsed_ms":1000.0'), 'invalid_contract', 'frame', p);
    const encoded = new TextEncoder().encode(JSON.stringify(base));
    expect(projectFactoryScene(encoded, { previous: p })).toEqual({ status: 'accepted', projection: p });
    expect(accepted(base, p)).toBe(p);
  });

  it.each(['paused', 'stale', 'blocked'] as const)('preserves held contact, identity and real channels for %s at 2000 and 2500', clock_state => {
    const f = mobile();
    f.authorizations[0]!.clock_state = clock_state;
    if (clock_state === 'blocked') f.world.transport_jobs[0]!.status = 'BLOCKED';
    advance(f, 1, 2000);
    const first = accepted(f);
    advance(f, 2, 2500);
    const second = accepted(f, first);
    expect(second.materials[0]!.identity).toEqual(first.materials[0]!.identity);
    expect(second.materials[0]!.pose).toMatchObject({ position_m: [5, 2.05, 3], contact_m: [5, 2, 3], progress: 0.5, phase_complete: false });
    expect(second.parts.map(p => p.channel)).toEqual(first.parts.map(p => p.channel));
  });

  it('accepts an exact verified version/custody boundary and refuses gaps or a different previous version', () => {
    const { prior, next } = boundaryFrames();
    const old = accepted(prior), current = accepted(next, old);
    expect(current.materials[0]!.identity).toEqual(old.materials[0]!.identity);
    expect(current.materials[0]!.version.id).toBe('stock-coil-v2');
    expect(current.materials[0]!.pose).toMatchObject({ contact_m: [expect.closeTo(1, 12), 0, 0], position_m: [expect.closeTo(1, 12), expect.closeTo(0, 12), expect.closeTo(0.1, 12)] });
    expect(old.materials[0]!.version.id).toBe('stock-coil-v1');
    const gap = boundaryFrames(0.010001);
    reject(JSON.stringify(gap.next), 'contact', 'handoff', accepted(gap.prior));
    const late = boundaryFrames(); advance(late.next, 1, 1001);
    reject(JSON.stringify(late.next), 'boundary', 'boundary requires exact event snapshot', old);
    const wrong = JSON.stringify(prior).replaceAll('stock-coil-v1', 'stock-coil-earlier');
    const wrongResult = projectFactoryScene(wrong);
    expect(wrongResult.status).toBe('accepted');
    if (wrongResult.status !== 'accepted') throw new Error('Expected prior accepted');
    reject(JSON.stringify(next), 'unverified_boundary', 'stock-coil', wrongResult.projection);
    const unproven = boundaryFrames(); unproven.next.authorizations[0]!.boundary = null;
    reject(JSON.stringify(unproven.next), 'unverified_boundary', 'stock-coil', old);
  });

  it.each([false, true])('reobserves the same confirmed boundary across revisions (prior handoff: %s)', withPrior => {
    const { prior, next } = boundaryFrames();
    const first = accepted(next, withPrior ? accepted(prior) : undefined);
    let previous = first;
    for (const revision of [2, 3]) {
      advance(next, revision, 1000);
      const current = accepted(next, previous);
      expect(current.frame).toMatchObject({ revision, confirmed_sim_ms: 1000 });
      expect(current.materials[0]!.version.id).toBe('stock-coil-v2');
      expect(current.materials[0]!.identity).toEqual(first.materials[0]!.identity);
      expect(current.materials[0]!.attachment).toEqual(first.materials[0]!.attachment);
      expect(current.materials[0]!.pose!.contact_m).toEqual(first.materials[0]!.pose!.contact_m);
      expect(current.materials[0]!.pose!.position_m).toEqual(first.materials[0]!.pose!.position_m);
      expect(current.parts.map(p => p.channel)).toEqual(first.parts.map(p => p.channel));
      expect(accepted(next, current)).toBe(current);
      previous = current;
    }
  });

  it('refuses valid-in-isolation rewritten historical handoff, custody or execution on boundary replay', () => {
    const { next } = boundaryFrames(), previous = accepted(next);
    const before = JSON.stringify(previous);
    const handoff = structuredClone(next);
    handoff.authorizations[0]!.boundary!.previous_material.support_local_mm[0] = 1;
    const custody = structuredClone(next);
    custody.world.attachments.find(a => a.id === 'previous-custody')!.acquired_at_ms = 1;
    const execution: Frame = JSON.parse(JSON.stringify(next).replaceAll('"motion-process"', '"other-process"'));
    const currentSupport = structuredClone(next);
    currentSupport.authorizations[0]!.material.support_local_mm[0] = 1;
    for (const revised of [handoff, custody, execution, currentSupport]) {
      advance(revised, 2, 1000);
      accepted(revised);
      reject(JSON.stringify(revised), 'unverified_boundary', 'stock-coil', previous);
    }
    const noHistory = structuredClone(next);
    noHistory.authorizations[0]!.boundary = null;
    const unproven = accepted(noHistory);
    advance(next, 2, 1000);
    reject(JSON.stringify(next), 'unverified_boundary', 'stock-coil', unproven);
    const late = structuredClone(next); advance(late, 3, 1001);
    reject(JSON.stringify(late), 'boundary', 'boundary requires exact event snapshot', previous);
    reject('{broken', 'json', 'frame', previous);
    expect(JSON.stringify(previous)).toBe(before);
  });

  it('keeps unsupported forms and absent/future custody explicit without guessing a pose', () => {
    const f = frame(), original = accepted(f);
    expect(original.materials[0]!.material.form).toBe('ORE');
    expect(original.materials[0]!.shape).toBeNull();
    expect(original.materials[0]!.blocked).toContainEqual({ code: 'shape_unavailable', reference: 'stock-coil' });
    f.world.attachments[1]!.acquired_at_ms = 1100;
    f.world.attachments = f.world.attachments.filter(a => a.material_id !== 'out-b');
    const p = accepted(f);
    for (const m of p.materials.slice(1)) {
      expect(m.attachment).toBeNull(); expect(m.custodian).toBeNull(); expect(m.pose).toBeNull();
      expect(m.blocked).toContainEqual({ code: 'custody_unavailable', reference: m.material.id });
    }
    const incomplete = mobile();
    incomplete.world.materials.find(m => m.id === 'out-a')!.dimensions.length_mm = null;
    incomplete.world.material_versions.find(v => v.id === 'out-a-v1')!.dimensions.length_mm = null;
    expect(accepted(incomplete).materials[1]!.shape).toBeNull();
  });

  it('represents unavailable and execution-specific qualification without suppressing unrelated authorized work', () => {
    const p = accepted(frame('blocked_projection_unavailable'));
    expect(p.materials[0]!.pose).toBeNull();
    expect(p.materials[0]!.blocked).toContainEqual({ code: 'projection_unavailable', reference: 'motion-process' });
    expect(p.parts.every(part => part.channel === null && part.blocked.some(b => b.code === 'channel_unavailable'))).toBe(true);
    const sibling = accepted(frame('same_owner_different_execution_block'));
    expect(sibling.materials[0]!.pose).not.toBeNull();
    expect(sibling.materials[0]!.blocked.some(b => b.reference === 'sibling')).toBe(false);
    expect(sibling.parts.every(p => p.channel !== null)).toBe(true);
    const staticFrame = accepted(frame('completed_is_static'));
    expect(staticFrame.materials.every(m => m.pose === null)).toBe(true);
    const absentFleet = mobile(); absentFleet.world.vehicle_states = []; absentFleet.world.transport_jobs = []; absentFleet.authorizations = [];
    const absent = accepted(absentFleet);
    expect(absent.fleet[0]!.pose).toBeNull();
    expect(absent.fleet[0]!.blocked).toContainEqual({ code: 'vehicle_pose_unavailable', reference: 'contract-mobile-truck' });
  });

  it('projects actual translation and state channels without inventing a part world transform', () => {
    const p = accepted(wrapped(furnaceCase()));
    expect(p.parts.map(part => [part.node_id, part.channel?.kind, part.channel?.value])).toEqual([
      ['furnace_door', 'translation', expect.closeTo(0.5, 12)], ['furnace_feed', 'translation', expect.closeTo(0.5, 12)], ['thermal_chamber', 'state', expect.closeTo(0.5, 12)],
    ]);
    expect(p.parts.every(part => part.blocked.some(b => b.code === 'part_geometry_unavailable'))).toBe(true);
  });

  it('coalesces identical real channels with execution provenance and refuses conflicting values', () => {
    const f = mobile();
    f.world.materials.find(m => m.id === 'out-a')!.form = 'SLAB';
    f.world.material_versions.find(v => v.id === 'out-a-v1')!.form = 'SLAB';
    Object.assign(f.world.attachments[1]!, { kind: 'vehicle', owner_id: 'contract-mobile-truck', socket_id: 'load' });
    const other = structuredClone(f.authorizations[0]!);
    Object.assign(other, { execution_id: 'custody-out-a', execution_kind: 'logistics', recipe_id: 'motion:scope:road:load', attachment_id: 'custody-out-a' });
    Object.assign(other.material, { material_id: 'out-a', material_version_id: 'out-a-v1', form: 'SLAB' });
    for (const ch of other.channels) ch.window_id = 'load';
    f.authorizations.push(other);
    const p = accepted(f);
    expect(p.parts).toHaveLength(2);
    expect(p.parts[0]!.execution_ids).toEqual(['mobile-job', 'custody-out-a']);
    expect(p.materials).toHaveLength(3);
    other.channels[0]!.end_value = 1;
    reject(JSON.stringify(f), 'ambiguous_channel', '["contract-mobile-truck","wheel_rotation"]');
  });

  it('retains the entire previous frame on run/bundle or pinned binding changes', () => {
    const f = mobile(), p = accepted(f), before = JSON.stringify(p);
    reject(JSON.stringify(f).replaceAll('factory-contract-run', 'next-run'), 'scope_changed', 'run', p);
    reject(JSON.stringify(f).replaceAll(f.world.run.bundle_hash, 'a'.repeat(64)), 'scope_changed', 'bundle', p);
    advance(f); f.asset_bindings[0]!.source_hash = 'a'.repeat(64);
    reject(JSON.stringify(f), 'pinned_context_changed', 'asset_bindings', p);
    expect(JSON.stringify(p)).toBe(before);
  });

  it('refuses changing immutable version data or rewriting previous custody inside a boundary', () => {
    const f = mobile(), p = accepted(f);
    advance(f);
    f.world.materials.find(m => m.id === 'out-a')!.dimensions.length_mm = 1500;
    f.world.material_versions.find(v => v.id === 'out-a-v1')!.dimensions.length_mm = 1500;
    expect(() => parseSceneFrame(JSON.stringify(f))).not.toThrow();
    reject(JSON.stringify(f), 'version_conflict', 'out-a-v1', p);
    const { prior, next } = boundaryFrames();
    const old = accepted(prior);
    next.world.attachments.find(a => a.id === 'previous-custody')!.acquired_at_ms = 1;
    expect(() => parseSceneFrame(JSON.stringify(next))).not.toThrow();
    reject(JSON.stringify(next), 'unverified_boundary', 'stock-coil', old);
  });

  it('accepts new physical children across a split/merge without inheriting a consumed parent pose', () => {
    const next = mobile(), prior = mobile();
    const inputs = new Set(['in-a', 'in-b']);
    prior.world.materials = prior.world.materials.filter(m => !m.id.startsWith('out-'));
    for (const m of prior.world.materials) if (inputs.has(m.id)) Object.assign(m, { active: true, availability_status: 'AVAILABLE' });
    prior.world.material_versions = prior.world.material_versions.filter(v => !v.material_id.startsWith('out-'));
    prior.world.version_edges = [];
    prior.world.process_batches = prior.world.process_batches.filter(b => b.id !== 'batch-merge-split');
    prior.world.batch_io = prior.world.batch_io.filter(io => io.batch_id !== 'batch-merge-split');
    prior.world.mass_ledger = prior.world.mass_ledger.filter(l => l.kind === 'OPENING_STOCK');
    prior.world.attachments = prior.world.attachments.filter(a => a.material_id === 'stock-coil');
    for (const id of inputs) prior.world.attachments.push({ run_id: prior.world.run.id, id: `custody-${id}`, material_id: id,
      kind: 'slot', owner_id: 'v2:rail-slot', socket_id: 'rail-a', acquired_at_ms: 0, released_at_ms: null });
    Object.assign(prior.world.kpis, { active_kg: 2500, available_kg: 2500, loss_kg: 0 });
    const old = accepted(prior);
    advance(next);
    const current = accepted(next, old, 'in-a');
    expect(old.materials.map(m => m.material.id)).toEqual(['stock-coil', 'in-a', 'in-b']);
    expect(current.materials.map(m => m.material.id)).toEqual(['stock-coil', 'out-a', 'out-b']);
    expect(current.materials.slice(1).map(m => [m.identity[2], m.pose])).toEqual([['out-a', null], ['out-b', null]]);
    expect(current.lineage.selected!.descendant_ids).toEqual(['out-a', 'out-b']);
  });

  it('preserves the actual strict codec rejection codes, references and causes for its negative wire corpus', () => {
    for (const row of corpus.cases.filter(c => c.expected.code !== 'ok')) {
      const raw = row.raw_bytes_hex === null ? row.raw : new Uint8Array(Buffer.from(row.raw_bytes_hex, 'hex'));
      const result = projectFactoryScene(raw);
      expect(result, row.id).toMatchObject({ status: 'rejected', error: { code: row.expected.code, reference: row.expected.reference }, retained: null });
      if (result.status === 'rejected') expect(result.error.cause, row.id).toBeInstanceOf(Error);
    }
  });
});
