import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as codec from './sceneFrame';
import { afterEach, describe, expect, it, vi } from 'vitest';
import corpus from '../../shared/fixtures/scene-frame-v1-cases.json';
import { ApiResponseError, CommandConflict, CommandTransportError, SceneFrameUnavailable } from '../api';
import type { CommandEnvelope, SceneCommandReceipt } from '../api';
import { createWorldStore, renderElapsed } from '../store';
import { deferred } from './testWorld';
import { boundaryCase } from './scene/motion/testFixtures';
import type { FactorySceneFrame } from './sceneFrame';

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
function frame(revision = 0, runId = 'factory-contract-run', bundle?: string): string {
  const row = corpus.cases.find(c => c.id === 'real_mobile_authority');
  if (!row) throw new Error('Missing strict fixture');
  const f: Mutable<FactorySceneFrame> = JSON.parse(row.raw.replaceAll('factory-contract-run', runId));
  f.world.run.revision = revision;
  f.world.kpis.revision = revision;
  for (const a of f.authorizations) a.revision = revision;
  if (bundle) {
    const old = f.world.run.bundle_hash;
    return JSON.stringify(f).replaceAll(old, bundle);
  }
  return JSON.stringify(f);
}
function receipt(command: CommandEnvelope, applied_revision = 1, applied_run_id = command.run_id, replayed = false): SceneCommandReceipt {
  return { command_id: command.command_id, applied_run_id, applied_revision, replayed };
}
function evidence(name: string, value: unknown): void {
  const runtime = process.env['TMPDIR'];
  if (!runtime) throw new Error('Managed test runtime is required');
  writeFileSync(join(runtime, '..', 'evidence', `${name}.json`), JSON.stringify(value, null, 2));
}
const hash = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
afterEach(() => {
  const runtime = process.env['TMPDIR'];
  if (!runtime) throw new Error('Managed test runtime is required');
  appendFileSync(join(runtime, '..', 'evidence', 'task23-assertions.jsonl'), JSON.stringify({ name: expect.getState().currentTestName, assertions: expect.getState().assertionCalls }) + '\n');
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('atomic scene frame protocol (command advancement uses an explicit protocol mock)', () => {
  it('atomic_command_refresh_and_reconnect', async () => {
    const next = deferred<string>();
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockReturnValueOnce(next.promise);
    const sendCommandReceipt = vi.fn(async (command: CommandEnvelope) => receipt(command));
    const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
    await store.getState().refresh();
    const first = store.getState();
    expect(first.world).toBe(first.projection?.sourceFrame.world);
    expect(first.sceneFrame).toBe(first.projection?.sourceFrame);
    const updates: number[] = [];
    const release = store.subscribe(s => { if (s.world) { expect(s.world).toBe(s.projection?.sourceFrame.world); updates.push(s.world.run.revision); } });
    const pending = store.getState().command({ action: 'step' });
    await vi.waitFor(() => expect(store.getState().appliedRevision).toBe(1));
    expect(store.getState().world).toBe(first.world);
    expect(store.getState().stale).toBe(true);
    expect(store.getState().busy).toBe(true);
    next.resolve(frame(1));
    await pending;
    expect(store.getState().world?.run.revision).toBe(1);
    expect(store.getState().stale).toBe(false);
    getSceneFrame.mockRejectedValueOnce(new TypeError('offline'));
    await store.getState().refresh();
    const held = store.getState();
    expect(held.stale).toBe(true);
    expect(renderElapsed(held, Date.now() + 10000)).toBe(1000);
    getSceneFrame.mockResolvedValueOnce(frame(2));
    await store.getState().refresh();
    expect(store.getState().world?.run.revision).toBe(2);
    expect(store.getState().error).toBeNull();
    expect(updates).not.toContain(3);
    evidence('atomic_command_refresh_and_reconnect', { source: 'strict corpus + command protocol mock',
      before: { frame: first.projection?.frame, sha256: hash(first.sceneFrame) },
      receipt: store.getState().lastReceipt, after: { frame: store.getState().projection?.frame, sha256: hash(store.getState().sceneFrame) },
      publishedRevisions: updates });
    release();
  });

  it('reject_retired_mixed_partial_or_stale_frame', async () => {
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValue(frame());
    const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c) });
    await store.getState().refresh();
    const baseline = store.getState();
    for (const raw of [
      corpus.cases.find(c => c.id === 'mixed_revision')!.raw,
      '{"schema_version":1,"world":{}}',
      '{"delta":{"from_revision":0,"to_revision":2}}',
      frame(1, 'factory-contract-run', 'a'.repeat(64)),
      frame().replace('"playing":false', '"playing":true'),
    ]) {
      getSceneFrame.mockResolvedValueOnce(raw);
      await store.getState().refresh();
      expect(store.getState().projection).toBe(baseline.projection);
      expect(store.getState().receivedAt).toBe(baseline.receivedAt);
      expect(store.getState().stale).toBe(true);
      expect(store.getState().error).not.toBeNull();
    }
    getSceneFrame.mockRejectedValueOnce(new SceneFrameUnavailable('scene_frame_unavailable', 'projection invalid'));
    await store.getState().refresh();
    expect(store.getState().error).toContain('scene_frame_unavailable');
    expect(store.getState().error).toContain('projection invalid');
    getSceneFrame.mockResolvedValueOnce(frame(0, 'replacement', 'b'.repeat(64)));
    await store.getState().refresh();
    expect(store.getState().world?.run.id).toBe('replacement');
    const replacement = store.getState().projection;
    getSceneFrame.mockResolvedValueOnce(frame(999));
    await store.getState().refresh();
    expect(store.getState().projection).toBe(replacement);
    expect(store.getState().error).toContain('retired_run');
    getSceneFrame.mockResolvedValueOnce(frame(2, 'replacement', 'b'.repeat(64)));
    await store.getState().refresh();
    getSceneFrame.mockResolvedValueOnce(frame(1, 'replacement', 'b'.repeat(64)));
    await store.getState().refresh();
    expect(store.getState().world?.run.revision).toBe(2);
    expect(store.getState().error).toContain('stale_frame');
    evidence('reject_retired_mixed_partial_or_stale_frame', { source: 'strict corpus + transport protocol mock',
      before: { frame: baseline.projection?.frame, sha256: hash(baseline.sceneFrame) },
      after: { frame: store.getState().projection?.frame, sha256: hash(store.getState().sceneFrame) }, reason: store.getState().error });
  });

  it('keeps a lost command envelope intact across retry and a new-run poll', async () => {
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValue(frame());
    const sendCommandReceipt = vi.fn<(c: CommandEnvelope) => Promise<SceneCommandReceipt>>()
      .mockRejectedValueOnce(new CommandTransportError('timeout')).mockRejectedValueOnce(new CommandTransportError('timeout'))
      .mockImplementationOnce(async c => receipt(c, 0, 'replacement', true));
    const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
    await store.getState().refresh();
    await store.getState().command({ action: 'reset' });
    expect(store.getState().stale).toBe(true);
    getSceneFrame.mockResolvedValue(frame(0, 'replacement'));
    await store.getState().refresh();
    await store.getState().command({ action: 'step' });
    expect(sendCommandReceipt).toHaveBeenCalledTimes(2);
    await store.getState().command({ action: 'reset' });
    expect(sendCommandReceipt.mock.calls[2]?.[0]).toEqual(sendCommandReceipt.mock.calls[0]?.[0]);
    expect(store.getState().replayed).toBe(true);
    expect(store.getState().appliedRunId).toBe('replacement');
  });

  it('invalidates late GET success, error and finally while a command refresh is pending', async () => {
    for (const fails of [false, true]) {
      const old = deferred<string>(), fresh = deferred<string>();
      const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
      const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c) });
      await store.getState().refresh();
      const pendingOld = store.getState().refresh();
      const command = store.getState().command({ action: 'step' });
      await vi.waitFor(() => expect(getSceneFrame).toHaveBeenCalledTimes(3));
      if (fails) old.reject(new Error('obsolete error')); else old.resolve(frame(300, 'old-request-run'));
      await pendingOld;
      expect(store.getState().fetching).toBe(true);
      expect(store.getState().world?.run.id).toBe('factory-contract-run');
      expect(store.getState().error).toBeNull();
      fresh.resolve(frame(1)); await command;
      expect(store.getState().world?.run.revision).toBe(1);
      expect(store.getState().fetching).toBe(false);
    }
  });

  it.each([255, 256, 257])('accepts only complete gap %i frames without discarding continuity', async gap => {
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockResolvedValueOnce(frame(gap));
    const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c) });
    await store.getState().refresh(); await store.getState().refresh();
    expect(store.getState().world?.run.revision).toBe(gap);
    expect(store.getState().resyncCount).toBe(gap >= 256 ? 1 : 0);
    expect(getSceneFrame).toHaveBeenCalledTimes(2);
  });

  it('resyncs a 409 without automatically replaying a mutation', async () => {
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockResolvedValueOnce(frame(4));
    const sendCommandReceipt = vi.fn(async () => { throw new CommandConflict('resync_required: cursor lost', 'resync_required'); });
    const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
    await store.getState().refresh(); await store.getState().command({ action: 'step' });
    expect(store.getState().world?.run.revision).toBe(4);
    expect(store.getState().error).toContain('resync_required');
    expect(store.getState().appliedRevision).toBeNull();
    expect(sendCommandReceipt).toHaveBeenCalledTimes(1);
  });
});


it('never turns a repeated confirmation or wall time into schema3 extrapolation', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100);
  const raw = frame().replace('"playing":false', '"playing":true');
  const store = createWorldStore({ getSceneFrame: async () => raw, sendCommandReceipt: async c => receipt(c) });
  await store.getState().refresh();
  const confirmed = store.getState();
  for (const ms of [0, 100, 350, 351, 10000]) expect(renderElapsed(confirmed, 100 + ms)).toBe(1000);
  vi.setSystemTime(1000); await store.getState().refresh();
  expect(store.getState().receivedAt).toBe(100);
  expect(store.getState().projection).toBe(confirmed.projection);
});

it('retains a receipt while a delayed GET is below its barrier and recovers on a later complete GET', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockResolvedValueOnce(frame(1)).mockResolvedValueOnce(frame(2));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c, 2) });
  await store.getState().refresh();
  const confirmed = store.getState().projection;
  await store.getState().command({ action: 'step' });
  expect(store.getState().projection).toBe(confirmed);
  expect(store.getState().lastReceipt?.applied_revision).toBe(2);
  expect(store.getState().error).toContain('receipt_pending');
  await store.getState().refresh();
  expect(store.getState().world?.run.revision).toBe(2);
  expect(store.getState().stale).toBe(false);
});

it('resync never bypasses an unobserved custody boundary', async () => {
  const before: Mutable<FactorySceneFrame> = JSON.parse(frame());
  const next: Mutable<FactorySceneFrame> = JSON.parse(frame(300));
  next.world.attachments[0]!.released_at_ms = 1000;
  next.world.attachments.push({ ...next.world.attachments[0]!, id: 'next-custody', acquired_at_ms: 1000, released_at_ms: null });
  next.authorizations[0]!.attachment_id = 'next-custody';
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(JSON.stringify(before)).mockResolvedValueOnce(JSON.stringify(next));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c) });
  await store.getState().refresh(); const prior = store.getState().projection;
  await store.getState().refresh();
  expect(store.getState().projection).toBe(prior);
  expect(store.getState().error).toContain('unverified_boundary');
});

it('preserves a verified exact boundary, but does not extrapolate through it', async () => {
  const fixture = boundaryCase(0);
  const base: Mutable<FactorySceneFrame> = JSON.parse(frame());
  const next: Mutable<FactorySceneFrame> = JSON.parse(JSON.stringify({ ...base,
    world: { ...fixture.context.snapshot, kpis: base.world.kpis }, layout: fixture.context.world,
    authorizations: [fixture.envelope], asset_bindings: fixture.context.asset_bindings.map(binding => ({ ...base.asset_bindings[0], entity_id: binding.owner_id, binding })),
  }));
  for (const a of next.world.attachments) if (a.material_id !== 'stock-coil') a.acquired_at_ms = 0;
  next.world.run.revision = 1; next.world.kpis.revision = 1;
  next.authorizations[0]!.revision = 1;
  const prior: Mutable<FactorySceneFrame> = JSON.parse(JSON.stringify(next));
  const b = prior.authorizations[0]!.boundary!;
  const version = prior.world.material_versions.find(v => v.id === b.previous_material.material_version_id)!;
  Object.assign(prior.world.materials[0]!, { current_version_id: version.id, form: version.form, dimensions: version.dimensions });
  prior.world.material_versions = prior.world.material_versions.filter(v => v.id !== 'stock-coil-v2');
  for (const io of prior.world.batch_io) if (io.material_version_id === 'stock-coil-v2') io.material_version_id = version.id;
  prior.world.attachments = prior.world.attachments.filter(a => a.id !== b.acquired_attachment_id);
  prior.world.attachments.find(a => a.id === b.released_attachment_id)!.released_at_ms = null;
  Object.assign(prior.authorizations[0]!, { material: b.previous_material, anchor: b.previous_anchor, attachment_id: b.released_attachment_id, boundary: null,
    effective_sim_ms: 999, confirmed_sim_ms: 999, revision: 0 });
  Object.assign(prior.world.run, { revision: 0, elapsed_ms: 999 }); prior.world.kpis.revision = 0;
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(JSON.stringify(prior)).mockResolvedValueOnce(JSON.stringify(next));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c) });
  await store.getState().refresh(); expect(store.getState().error).toBeNull(); expect(store.getState().projection).not.toBeNull();
  await store.getState().refresh();
  expect(store.getState().error).toBeNull();
  expect(store.getState().projection?.materials[0]?.version.id).toBe('stock-coil-v2');
  expect(renderElapsed(store.getState(), Date.now() + 350)).toBe(next.world.run.elapsed_ms);
});

it('coalesces refresh, uses one polling timer, and releases pending reads without recreating timers', async () => {
  vi.useFakeTimers();
  const pending = deferred<string>();
  const getSceneFrame = vi.fn<() => Promise<string>>().mockReturnValueOnce(pending.promise).mockResolvedValue(frame());
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c) });
  const releaseA = store.getState().acquirePolling(), releaseB = store.getState().acquirePolling();
  await store.getState().refresh(); expect(getSceneFrame).toHaveBeenCalledTimes(1);
  releaseA(); releaseB(); releaseB(); pending.resolve(frame());
  await vi.advanceTimersByTimeAsync(1000);
  expect(getSceneFrame).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['stale_run', 'idempotency_conflict', 'scene_schema_unsupported'])('keeps the distinct 409 %s reason after resync', async code => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValue(frame());
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async () => { throw new CommandConflict('specific server detail', code); } });
  await store.getState().refresh(); await store.getState().command({ action: 'step' });
  expect(store.getState().error).toContain(code);
  expect(store.getState().error).toContain('specific server detail');
  expect(store.getState().stale).toBe(true);
});

it('retains authoritative historical replay metadata separately from current run data', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValue(frame(10, 'current'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c, 7, 'earlier', true) });
  await store.getState().refresh(); await store.getState().command({ action: 'pause' });
  expect(store.getState().world?.run.id).toBe('current');
  expect(store.getState().appliedRunId).toBe('earlier');
  expect(store.getState().appliedRevision).toBe(7);
  expect(store.getState().replayed).toBe(true);
  expect(store.getState().stale).toBe(false);
});

it('does not overwrite the last frame or send commands on canonical 503', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockRejectedValueOnce(new SceneFrameUnavailable('canonical_bundle_unavailable', 'bundle not admitted'));
  const sendCommandReceipt = vi.fn(async (c: CommandEnvelope) => receipt(c));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
  await store.getState().refresh(); const prior = store.getState(); await store.getState().refresh();
  await store.getState().command({ action: 'step' });
  expect(store.getState().world).toBe(prior.world);
  expect(store.getState().unavailable).toBe(true);
  expect(store.getState().error).toContain('canonical_bundle_unavailable');
  expect(sendCommandReceipt).not.toHaveBeenCalled();
});

it('freezes faithfully on the sealed preview POST405 (this does not prove dynamic command availability)', async () => {
  const store = createWorldStore({ getSceneFrame: async () => frame(), sendCommandReceipt: async () => { throw new ApiResponseError(405, 'preview_readonly', ''); } });
  await store.getState().refresh(); const prior = store.getState().projection;
  await store.getState().command({ action: 'step' });
  expect(store.getState().projection).toBe(prior);
  expect(store.getState().appliedRevision).toBeNull();
  expect(store.getState().error).toContain('preview_readonly');
});

it('waits for the pause complete frame before reset and replays an uncertain pause with its own ID', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame().replace('"playing":false', '"playing":true'))
    .mockResolvedValueOnce(frame(2)).mockResolvedValueOnce(frame(0, 'reset-result'));
  const sendCommandReceipt = vi.fn<(c: CommandEnvelope) => Promise<SceneCommandReceipt>>()
    .mockRejectedValueOnce(new CommandTransportError('pause timeout')).mockRejectedValueOnce(new CommandTransportError('pause timeout'))
    .mockImplementationOnce(async c => receipt(c, 2)).mockImplementationOnce(async c => receipt(c, 0, 'reset-result'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
  await store.getState().refresh();
  await store.getState().command({ action: 'reset' });
  expect(sendCommandReceipt.mock.calls.map(([c]) => c.action)).toEqual(['pause', 'pause']);
  await store.getState().command({ action: 'reset' });
  expect(sendCommandReceipt.mock.calls.map(([c]) => c.action)).toEqual(['pause', 'pause', 'pause', 'reset']);
  expect(sendCommandReceipt.mock.calls[2]?.[0]).toEqual(sendCommandReceipt.mock.calls[0]?.[0]);
  expect(sendCommandReceipt.mock.calls[3]?.[0]).toMatchObject({ run_id: 'factory-contract-run', expected_revision: 2 });
  expect(store.getState().world?.run.id).toBe('reset-result');
  expect(store.getState().stale).toBe(false);
});

it('keeps 503 availability and reason when the fresh GET after a receipt fails', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockRejectedValueOnce(new SceneFrameUnavailable('scene_frame_unavailable', 'no projection'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c) });
  await store.getState().refresh(); const before = store.getState();
  await store.getState().command({ action: 'step' });
  expect(store.getState().world).toBe(before.world);
  expect(store.getState().lastReceipt?.applied_revision).toBe(1);
  expect(store.getState().unavailable).toBe(true);
  expect(store.getState().error).toContain('no projection');
});

it('withholds reset until the complete pause frame arrives', async () => {
  const paused = deferred<string>();
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame().replace('"playing":false', '"playing":true'))
    .mockReturnValueOnce(paused.promise).mockResolvedValueOnce(frame(0, 'new-run'));
  const sendCommandReceipt = vi.fn(async (c: CommandEnvelope) => receipt(c, c.action === 'pause' ? 2 : 0, c.action === 'pause' ? c.run_id : 'new-run'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
  await store.getState().refresh();
  const pending = store.getState().command({ action: 'reset' });
  await vi.waitFor(() => expect(getSceneFrame).toHaveBeenCalledTimes(2));
  expect(sendCommandReceipt.mock.calls.map(([c]) => c.action)).toEqual(['pause']);
  paused.resolve(frame(2)); await pending;
  expect(sendCommandReceipt.mock.calls.map(([c]) => c.action)).toEqual(['pause', 'reset']);
  expect(store.getState().world?.run.id).toBe('new-run');
});


it('strictly parses and projects a wire response once, rejecting duplicate keys without JSON normalization', async () => {
  const parse = vi.spyOn(codec, 'parseSceneFrame');
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame())
    .mockResolvedValueOnce(frame(1).replace('"schema_version":1', '"schema_version":1,"schema_version":1'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c) });
  await store.getState().refresh(); const before = store.getState().projection;
  expect(parse).toHaveBeenCalledTimes(1);
  await store.getState().refresh();
  expect(parse).toHaveBeenCalledTimes(2);
  expect(store.getState().projection).toBe(before);
  expect(store.getState().error).toContain('duplicate');
});

it.each(['reset-applied', 'other-client-successor'])('retains a reset receipt when its fresh GET observes %s', async runId => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockResolvedValueOnce(frame(0, runId));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c, 0, 'reset-applied') });
  await store.getState().refresh(); await store.getState().command({ action: 'reset' });
  expect(store.getState().world?.run.id).toBe(runId);
  expect(store.getState().appliedRunId).toBe('reset-applied');
  expect(store.getState().stale).toBe(false);
  getSceneFrame.mockResolvedValueOnce(frame(1, runId));
  await store.getState().refresh();
  expect(store.getState().world?.run.id).toBe(runId);
  expect(store.getState().world?.run.revision).toBe(1);
  expect(store.getState().error).toBeNull();
});


it('rejects an unpublished receipt run after another client replaces it before the fresh GET', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame())
    .mockResolvedValueOnce(frame(12, 'current-C')).mockResolvedValueOnce(frame(99, 'receipt-B'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c, 0, 'receipt-B') });
  await store.getState().refresh();
  await store.getState().command({ action: 'reset' });
  const current = store.getState();
  expect(current.world?.run.id).toBe('current-C');
  expect(current.world?.run.revision).toBe(12);
  expect(current.appliedRunId).toBe('receipt-B');
  expect(current.error).toBeNull();
  await store.getState().refresh();
  expect(store.getState().projection).toBe(current.projection);
  expect(store.getState().world).toBe(current.world);
  expect(store.getState().receivedAt).toBe(current.receivedAt);
  expect(store.getState().revision).toBe(current.revision);
  expect(store.getState().world?.run.revision).toBe(12);
  expect(store.getState().error).toContain('retired_run');
});

it('retires an unpublished historical replay run while preserving the current complete frame', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValue(frame(12, 'current-C'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c, 0, 'receipt-B', true) });
  await store.getState().refresh();
  const current = store.getState();
  await store.getState().command({ action: 'pause' });
  const confirmed = store.getState();
  expect(confirmed.projection).toBe(current.projection);
  expect(confirmed.world).toBe(current.world);
  expect(confirmed.receivedAt).toBe(current.receivedAt);
  expect(confirmed.appliedRunId).toBe('receipt-B');
  expect(confirmed.replayed).toBe(true);
  expect(confirmed.error).toBeNull();
  getSceneFrame.mockResolvedValueOnce(frame(99, 'receipt-B'));
  await store.getState().refresh();
  expect(store.getState().projection).toBe(confirmed.projection);
  expect(store.getState().world).toBe(confirmed.world);
  expect(store.getState().receivedAt).toBe(confirmed.receivedAt);
  expect(store.getState().revision).toBe(confirmed.revision);
  expect(store.getState().world?.run.revision).toBe(12);
  expect(store.getState().error).toContain('retired_run');
});

it.each([false, true])('keeps the active receipt run available (replayed=%s)', async replayed => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame(2, 'active-B'))
    .mockResolvedValueOnce(frame(3, 'active-B')).mockResolvedValueOnce(frame(4, 'active-B'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c, 3, 'active-B', replayed) });
  await store.getState().refresh();
  await store.getState().command({ action: 'pause' });
  expect(store.getState().world?.run.id).toBe('active-B');
  expect(store.getState().world?.run.revision).toBe(3);
  expect(store.getState().error).toBeNull();
  await store.getState().refresh();
  expect(store.getState().world?.run.id).toBe('active-B');
  expect(store.getState().world?.run.revision).toBe(4);
  expect(store.getState().stale).toBe(false);
  expect(store.getState().error).toBeNull();
});

it.each([{ action: 'reset' }, { action: 'scenario', scenario: 'NORMAL' }] as const)(
  'confirms a fresh applied run after a timed-out $action is replayed', async intent => {
    const confirmed = deferred<string>();
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame(5, 'origin-A'))
      .mockReturnValueOnce(confirmed.promise);
    const sendCommandReceipt = vi.fn<(c: CommandEnvelope) => Promise<SceneCommandReceipt>>()
      .mockRejectedValueOnce(new CommandTransportError('applied but response lost'))
      .mockImplementationOnce(async c => receipt(c, 0, 'applied-B', true));
    const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
    await store.getState().refresh();
    const before = store.getState().projection;
    const pending = store.getState().command(intent);
    await vi.waitFor(() => expect(store.getState().appliedRunId).toBe('applied-B'));
    expect(store.getState().projection).toBe(before);
    expect(sendCommandReceipt.mock.calls[1]?.[0]).toEqual(sendCommandReceipt.mock.calls[0]?.[0]);
    confirmed.resolve(frame(0, 'applied-B'));
    await pending;
    expect(store.getState().world?.run.id).toBe('applied-B');
    expect(store.getState().stale).toBe(false);
    expect(store.getState().error).toBeNull();
    getSceneFrame.mockResolvedValueOnce(frame(99, 'origin-A'));
    await store.getState().refresh();
    expect(store.getState().world?.run.id).toBe('applied-B');
    expect(store.getState().error).toContain('retired_run');
    getSceneFrame.mockResolvedValueOnce(frame(1, 'applied-B'));
    await store.getState().refresh();
    expect(store.getState().world?.run.revision).toBe(1);
    expect(store.getState().error).toBeNull();
  });

it.each([false, true])('does not let the origin run confirm a reset receipt (replayed=%s)', async replayed => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame(5, 'origin-A'))
    .mockResolvedValueOnce(frame(99, 'origin-A')).mockResolvedValueOnce(frame(0, 'applied-B'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c, 0, 'applied-B', replayed) });
  await store.getState().refresh();
  const before = store.getState().projection;
  await store.getState().command({ action: 'reset' });
  expect(store.getState().projection).toBe(before);
  expect(store.getState().stale).toBe(true);
  expect(store.getState().error).toContain('receipt_pending');
  await store.getState().refresh();
  expect(store.getState().world?.run.id).toBe('applied-B');
  expect(store.getState().error).toBeNull();
});

it('confirms a historical reset replay on a successor without returning to its applied run', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame(5, 'origin-A'))
    .mockResolvedValue(frame(12, 'current-C'));
  const sendCommandReceipt = vi.fn<(c: CommandEnvelope) => Promise<SceneCommandReceipt>>()
    .mockRejectedValueOnce(new CommandTransportError('timeout')).mockRejectedValueOnce(new CommandTransportError('timeout'))
    .mockImplementationOnce(async c => receipt(c, 0, 'applied-B', true));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
  await store.getState().refresh();
  await store.getState().command({ action: 'reset' });
  await store.getState().refresh();
  const current = store.getState();
  await store.getState().command({ action: 'reset' });
  expect(sendCommandReceipt.mock.calls[2]?.[0]).toEqual(sendCommandReceipt.mock.calls[0]?.[0]);
  expect(store.getState().projection).toBe(current.projection);
  expect(store.getState().world?.run.id).toBe('current-C');
  expect(store.getState().appliedRunId).toBe('applied-B');
  expect(store.getState().error).toBeNull();
  getSceneFrame.mockResolvedValueOnce(frame(99, 'applied-B'));
  await store.getState().refresh();
  expect(store.getState().projection).toBe(current.projection);
  expect(store.getState().error).toContain('retired_run');
});

it('does not retire a replay receipt run when its confirming GET fails validation', async () => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame(12, 'current-C'))
    .mockResolvedValueOnce(frame(11, 'current-C')).mockResolvedValueOnce(frame(7, 'receipt-B'));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: async c => receipt(c, 7, 'receipt-B', true) });
  await store.getState().refresh();
  await store.getState().command({ action: 'pause' });
  expect(store.getState().error).toContain('stale_frame');
  await store.getState().refresh();
  expect(store.getState().world?.run.id).toBe('receipt-B');
  expect(store.getState().world?.run.revision).toBe(7);
  expect(store.getState().error).toBeNull();
});


it.each([{ action: 'reset' }, { action: 'scenario', scenario: 'DELAY' }] as const)(
  'attempt2 regression: $action receipt survives GET 409 twice and repeated high revision origin frames', async intent => {
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame(0, 'OLD'))
      .mockRejectedValueOnce(new CommandConflict('cursor lost', 'resync_required'))
      .mockRejectedValueOnce(new CommandConflict('cursor still lost', 'resync_required'))
      .mockResolvedValueOnce(frame(5, 'OLD')).mockResolvedValueOnce(frame(5, 'OLD'))
      .mockResolvedValueOnce(frame(0, 'NEW')).mockResolvedValueOnce(frame(1, 'NEW'));
    const sendCommandReceipt = vi.fn(async (c: CommandEnvelope) => receipt(c, 0, 'NEW'));
    const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
    await store.getState().refresh();
    const before = store.getState();
    const publications: { run: string; revision: number; stale: boolean }[] = [];
    const release = store.subscribe(s => { if (s.world && s.lastReceipt) publications.push({ run: s.world.run.id, revision: s.world.run.revision, stale: s.stale }); });
    await store.getState().command(intent);
    expect(getSceneFrame).toHaveBeenCalledTimes(3);
    expect(sendCommandReceipt).toHaveBeenCalledTimes(1);
    expect(store.getState().lastReceipt).toMatchObject({ applied_run_id: 'NEW' });
    for (let read = 0; read < 2; read += 1) {
      await store.getState().refresh();
      expect(store.getState().world).toBe(before.world);
      expect(store.getState().projection).toBe(before.projection);
      expect(store.getState().receivedAt).toBe(before.receivedAt);
      expect(store.getState().stale).toBe(true);
    }
    expect(publications.filter(p => p.run === 'OLD' && (!p.stale || p.revision > 0))).toEqual([]);
    await store.getState().refresh();
    expect(store.getState().world?.run.id).toBe('NEW');
    expect(store.getState().stale).toBe(false);
    await store.getState().refresh();
    expect(store.getState().world?.run.revision).toBe(1);
    expect(sendCommandReceipt).toHaveBeenCalledTimes(1);
    release();
  });

it.each([
  { first: { action: 'play' }, different: { action: 'play', speed: 2 } },
  { first: { action: 'play', speed: 2 }, different: { action: 'play' } },
  { first: { action: 'speed', speed: 1 }, different: { action: 'speed', speed: 4 } },
  { first: { action: 'scenario', scenario: 'NORMAL' }, different: { action: 'scenario', scenario: 'DELAY' } },
] as const)('attempt2 regression: lost $first intent rejects $different without POST and replays immutable envelope', async ({ first, different }) => {
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValue(frame());
  const sendCommandReceipt = vi.fn<(c: CommandEnvelope) => Promise<SceneCommandReceipt>>()
    .mockRejectedValueOnce(new CommandTransportError('lost')).mockRejectedValueOnce(new CommandTransportError('lost'))
    .mockImplementationOnce(async c => receipt(c, 0, c.action === 'scenario' ? 'NEW' : c.run_id, true));
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
  await store.getState().refresh();
  await store.getState().command(first);
  const original = structuredClone(sendCommandReceipt.mock.calls[0]![0]);
  expect(sendCommandReceipt.mock.calls[1]![0]).toEqual(original);
  await store.getState().command(different);
  expect(sendCommandReceipt).toHaveBeenCalledTimes(2);
  expect(store.getState().stale).toBe(true);
  expect(store.getState().error).toContain('같은 명령');
  getSceneFrame.mockResolvedValue(frame(0, 'NEW'));
  await store.getState().refresh();
  await store.getState().command(first);
  expect(sendCommandReceipt).toHaveBeenCalledTimes(3);
  expect(sendCommandReceipt.mock.calls[2]![0]).toEqual(original);
  expect(store.getState().replayed).toBe(true);
  expect(store.getState().stale).toBe(false);
});

it('attempt2 regression: POST conflict followed by typed GET 503 keeps unavailable and the last complete frame', async () => {
  const unavailable = new SceneFrameUnavailable('scene_frame_unavailable', 'admission absent');
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame())
    .mockRejectedValueOnce(unavailable).mockResolvedValueOnce(frame(1));
  const sendCommandReceipt = vi.fn(async () => { throw new CommandConflict('cursor lost', 'resync_required'); });
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
  await store.getState().refresh();
  const before = store.getState();
  await store.getState().command({ action: 'step' });
  expect(store.getState().unavailable).toBe(true);
  expect(unavailable).toMatchObject({ status: 503, code: 'scene_frame_unavailable', detail: 'admission absent',
    cause: { status: 409, code: 'resync_required', detail: 'cursor lost' } });
  expect(store.getState().error).toContain('scene_frame_unavailable');
  expect(store.getState().error).toContain('admission absent');
  expect(store.getState().world).toBe(before.world);
  expect(store.getState().projection).toBe(before.projection);
  expect(store.getState().receivedAt).toBe(before.receivedAt);
  expect(store.getState().stale).toBe(true);
  await store.getState().command({ action: 'step' });
  expect(sendCommandReceipt).toHaveBeenCalledTimes(1);
  await store.getState().refresh();
  expect(store.getState().unavailable).toBe(false);
  expect(store.getState().error).toBeNull();
  expect(store.getState().world?.run.revision).toBe(1);
});


it.each([{ action: 'reset' }, { action: 'scenario', scenario: 'DELAY' }] as const)(
  '$action receipt barrier survives unavailable malformed and offline reads until a valid successor', async intent => {
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame(0, 'OLD'))
      .mockRejectedValueOnce(new SceneFrameUnavailable('scene_frame_unavailable', 'not ready'))
      .mockResolvedValueOnce('{"schema_version":1,"world":{}}')
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(frame(99, 'OLD')).mockResolvedValueOnce(frame(0, 'successor'));
    const sendCommandReceipt = vi.fn(async (c: CommandEnvelope) => receipt(c, 0, 'NEW'));
    const store = createWorldStore({ source: 'scene', api: { getSceneFrame, sendCommandReceipt } });
    await store.getState().refresh();
    const before = store.getState();
    await store.getState().command(intent);
    expect(store.getState().unavailable).toBe(true);
    const applied = store.getState().lastReceipt;
    for (let read = 0; read < 3; read += 1) {
      await store.getState().refresh();
      expect(store.getState().world).toBe(before.world);
      expect(store.getState().projection).toBe(before.projection);
      expect(store.getState().receivedAt).toBe(before.receivedAt);
      expect(store.getState().lastReceipt).toBe(applied);
      expect(store.getState().stale).toBe(true);
    }
    expect(store.getState().error).toContain('receipt_pending');
    await store.getState().refresh();
    expect(store.getState().world?.run.id).toBe('successor');
    expect(store.getState().unavailable).toBe(false);
    expect(store.getState().stale).toBe(false);
    expect(store.getState().lastReceipt).toBe(applied);
    expect(sendCommandReceipt).toHaveBeenCalledTimes(1);
    getSceneFrame.mockResolvedValueOnce(frame(99, 'NEW'));
    await store.getState().refresh();
    expect(store.getState().world?.run.id).toBe('successor');
    expect(store.getState().error).toContain('retired_run');
  });

it.each([{ action: 'reset' }, { action: 'scenario', scenario: 'DELAY' }] as const)(
  'limits $action POST stale_revision retries to two using fresh full-frame revisions and IDs', async intent => {
    const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame(0))
      .mockResolvedValueOnce(frame(1)).mockResolvedValueOnce(frame(2)).mockResolvedValueOnce(frame(3));
    const sendCommandReceipt = vi.fn(async (_command: CommandEnvelope) => { throw new CommandConflict('revision moved', 'stale_revision'); });
    const store = createWorldStore({ getSceneFrame, sendCommandReceipt });
    await store.getState().refresh();
    await store.getState().command(intent);
    const commands = sendCommandReceipt.mock.calls;
    expect(commands.map(([c]) => c.expected_revision)).toEqual([0, 1, 2]);
    expect(new Set(commands.map(([c]) => c.command_id)).size).toBe(3);
    expect(commands.every(([c]) => c.run_id === 'factory-contract-run' && c.action === intent.action)).toBe(true);
    expect(getSceneFrame).toHaveBeenCalledTimes(4);
    expect(store.getState().world?.run.revision).toBe(3);
    expect(store.getState().lastReceipt).toBeNull();
    expect(store.getState().stale).toBe(true);
    expect(store.getState().error).toContain('stale_revision');
  });

it('does not cancel an accepted command receipt when its final polling owner releases', async () => {
  const reply = deferred<SceneCommandReceipt>();
  const getSceneFrame = vi.fn<() => Promise<string>>().mockResolvedValueOnce(frame()).mockResolvedValueOnce(frame(1));
  let envelope: CommandEnvelope | undefined;
  const store = createWorldStore({ getSceneFrame, sendCommandReceipt: c => { envelope = c; return reply.promise; } });
  const release = store.getState().acquirePolling();
  await vi.waitFor(() => expect(store.getState().world).not.toBeNull());
  const pending = store.getState().command({ action: 'step' });
  release();
  reply.resolve(receipt(envelope!));
  await pending;
  expect(store.getState().world?.run.revision).toBe(1);
  expect(store.getState().stale).toBe(false);
});
