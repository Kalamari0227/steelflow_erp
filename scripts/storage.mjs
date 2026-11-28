import * as nativeFs from 'node:fs/promises';
import { constants as fsConstants, writeSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants as osConstants } from 'node:os';
import { HistoricalTrees } from './storage-tree-worker.mjs';

const finalizationScope = new AsyncLocalStorage();
const shutdownObservationScope = new AsyncLocalStorage();
const parentFsRequests = Object.create(null);

function createShutdownMetrics(history) {
  const summary = { version: 1, stages: [], truncated: false,
    parent_fs_scope: 'parent Proxy request intervals; worker filesystem calls are not observed',
    exclusive_fs_scope: 'requests issued in this stage AsyncLocalStorage context, excluding child contexts',
    historical_scope: 'inclusive HistoricalTrees.sequence deltas; nested intervals must not be summed',
    success_snapshot: 'marker write snapshot excludes subsequent publication completion; returned marker remains live' };
  let sequence = 0;
  const begin = stage => {
    const active = shutdownObservationScope.getStore();
    const parent = active?.summary === summary ? active : null;
    const row = { id: ++sequence, parent_id: parent?.row.id ?? null, stage,
      started_monotonic_ms: performance.now(), ended_monotonic_ms: null, elapsed_ms_inclusive: null,
      elapsed_ms_exclusive: null, completed: false, parent_fs_inclusive: {}, parent_fs_exclusive: {},
      historical_sequence_started: history.sequence, historical_sequence_ended: null, historical_requests_inclusive: null };
    const frame = { summary, parent, row, fsStarted: { ...parentFsRequests }, own: Object.create(null), children: [], childrenTruncated: false };
    if (parent) {
      if (parent.children.length < 32) {
        frame.parentInterval = { started: row.started_monotonic_ms, ended: null };
        parent.children.push(frame.parentInterval);
      } else { parent.childrenTruncated = true; summary.truncated = true; }
    }
    if (summary.stages.length < 32) summary.stages.push(row);
    else summary.truncated = true;
    return frame;
  };
  const end = (frame, completed) => {
    const ended = performance.now(), row = frame.row;
    row.ended_monotonic_ms = ended;
    row.elapsed_ms_inclusive = ended - row.started_monotonic_ms;
    row.completed = completed;
    row.parent_fs_inclusive = Object.fromEntries(Object.entries(parentFsRequests)
      .map(([method, count]) => [method, count - (frame.fsStarted[method] ?? 0)]).filter(([, count]) => count !== 0));
    row.parent_fs_exclusive = { ...frame.own };
    row.historical_sequence_ended = history.sequence;
    row.historical_requests_inclusive = history.sequence - row.historical_sequence_started;
    let childTime = 0, cursor = row.started_monotonic_ms;
    for (const child of frame.children.sort((a, b) => a.started - b.started)) {
      const start = Math.max(cursor, child.started), finish = Math.min(ended, child.ended ?? ended);
      if (finish > start) childTime += finish - start;
      cursor = Math.max(cursor, finish);
    }
    if (!frame.childrenTruncated) row.elapsed_ms_exclusive = row.elapsed_ms_inclusive - childTime;
    else row.nested_children_truncated = true;
    if (frame.parentInterval) frame.parentInterval.ended = ended;
  };
  return { summary, begin, end };
}
// Stop late scan continuations at each filesystem request without affecting other runs.
const fs = new Proxy(nativeFs, { get(target, key) {
  const operation = target[key];
  if (typeof operation !== 'function') return operation;
  return (...args) => {
    finalizationScope.getStore()?.();
    parentFsRequests[key] = (parentFsRequests[key] ?? 0) + 1;
    const observation = shutdownObservationScope.getStore();
    if (observation) observation.own[key] = (observation.own[key] ?? 0) + 1;
    return operation(...args);
  };
} });

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = 'storage-run.json';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inside = (base, candidate) => candidate !== base && candidate.startsWith(`${base}${path.sep}`);

export function validatePolicy(value) {
  const fields = ['maxRunBytes', 'maxManagedBytes', 'minFreeBytes', 'legacyEvidenceMaxBytes', 'retainSuccessDays', 'retainSuccessCount', 'pollIntervalMs', 'shutdownGraceMs'];
  if (!value || value.version !== 1 || Object.keys(value).some((key) => !['version', ...fields].includes(key))) throw new Error('Unknown storage policy version or fields');
  for (const key of fields) {
    if (!Number.isSafeInteger(value[key]) || value[key] < (key === 'minFreeBytes' ? 0 : 1)) throw new Error(`Invalid policy ${key}`);
  }
  if (value.maxRunBytes > value.maxManagedBytes || value.pollIntervalMs > 60000 || value.shutdownGraceMs > 60000) throw new Error('Invalid storage policy limits');
  return Object.freeze({ ...value });
}

async function statOrNull(target) {
  try { return await fs.lstat(target); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function approvedNode(root, command, env) {
  const expected = await fs.realpath(process.execPath);
  const candidates = path.isAbsolute(command) ? [command] : command === 'node' ? (env.PATH ?? '').split(path.delimiter).slice(0, 64).map(directory => path.resolve(root, directory || '.', 'node')) : [];
  for (const candidate of candidates) {
    try { await fs.access(candidate, fsConstants.X_OK); return await fs.realpath(candidate) === expected ? expected : null; }
    catch (error) { if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error; }
  }
  return null;
}

function unsafeDiagnostics(root) {
  return { root, entries: [], seen: new Set(), bytes: 0, truncated: false, saturated: false };
}

function appendUnsafe(diagnostics, entry) {
  const key = `${entry.path}:${entry.dev}:${entry.ino}`;
  if (diagnostics.seen.has(key)) return;
  if (diagnostics.saturated || diagnostics.entries.length === 16) { diagnostics.truncated = true; return; }
  diagnostics.truncated ||= entry.link_target_truncated === true;
  const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
  // Four-space formatting conservatively bounds the report, evidence and nested marker payload.
  const candidate = { runId: '00000000-0000-4000-8000-000000000000', captured_at: '2000-01-01T00:00:00.000Z', entries: [...diagnostics.entries, entry], truncated: diagnostics.truncated, recorded_bytes: diagnostics.bytes + bytes };
  if (Buffer.byteLength(JSON.stringify(candidate, null, 4)) > 16 * 1024) { diagnostics.truncated = true; diagnostics.saturated = true; return; }
  diagnostics.seen.add(key); diagnostics.entries.push(entry); diagnostics.bytes += bytes;
}

async function captureUnsafe(diagnostics, target, stat) {
  if (!diagnostics) return;
  const relative = path.relative(diagnostics.root, path.resolve(target));
  const key = `${relative}:${stat.dev}:${stat.ino}`;
  if (diagnostics.seen.has(key)) return;
  if (diagnostics.saturated || diagnostics.entries.length === 16) { diagnostics.truncated = true; return; }
  const type = stat.isSymbolicLink() ? 'symlink' : stat.isSocket() ? 'socket' : stat.isFIFO() ? 'fifo' : stat.isBlockDevice() || stat.isCharacterDevice() ? 'device' : 'other';
  const entry = { path: relative, type, dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, observed_at: new Date().toISOString(), mtime_ms: stat.mtimeMs };
  if (stat.isSymbolicLink()) {
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) entry.readlink_error = 'outside_workspace';
    else {
      try {
        const literal = await fs.readlink(target);
        const bytes = Buffer.from(literal, 'utf8');
        entry.link_target_literal = bytes.subarray(0, 1024).toString('utf8');
        entry.link_target_truncated = bytes.length > 1024;
        if (entry.link_target_truncated) diagnostics.truncated = true;
      } catch (error) {
        entry.readlink_error = error.code ?? error.name;
        entry.disappeared = error.code === 'ENOENT';
      }
    }
  }
  appendUnsafe(diagnostics, entry);
}

async function settleHistorical(items, width, operation) {
  const settled = [];
  let index = 0, failed = false;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (!failed && index < items.length) {
      const position = index++;
      try { settled[position] = { status: 'fulfilled', value: await operation(items[position]) }; }
      catch (reason) { settled[position] = { status: 'rejected', reason }; failed = true; }
    }
  }));
  return settled;
}

async function measureTree(target, diagnostics, ipc, prefetched, width = 4, runObservations = null) {
  const stat = prefetched === undefined ? await statOrNull(target) : prefetched;
  finalizationScope.getStore()?.();
  if (!stat) return { bytes: 0, unsafe: false };
  if (stat.isSymbolicLink()) {
    const qualifiedBytes = ipc ? await ipc.observe(target, stat) : null;
    finalizationScope.getStore()?.();
    if (qualifiedBytes !== null) return { bytes: qualifiedBytes, unsafe: false };
    await captureUnsafe(diagnostics, target, stat); return { bytes: 0, unsafe: true };
  }
  if (stat.isFile()) return { bytes: stat.size, unsafe: false };
  if (!stat.isDirectory()) { await captureUnsafe(diagnostics, target, stat); return { bytes: 0, unsafe: true }; }
  let names;
  try { names = await fs.readdir(target); }
  catch (error) {
    // Only confirmed absence is harmless; any surviving or replaced entry fails closed.
    if (error.code === 'ENOENT' && !await statOrNull(target)) return { bytes: 0, unsafe: false };
    throw error;
  }
  const fresh = await statOrNull(target);
  finalizationScope.getStore()?.();
  if (!fresh) return { bytes: 0, unsafe: false };
  if (fresh.isSymbolicLink() || !fresh.isDirectory() || fresh.dev !== stat.dev || fresh.ino !== stat.ino) throw new Error(`Storage directory changed during measurement: ${target}`);
  let bytes = 0, unsafe = false;
  if (runObservations?.directory === target) {
    for (let index = 0; index < names.length;) {
      finalizationScope.getStore()?.();
      if (names[index] === ipc?.runId) {
        const name = names[index++];
        const result = await measureTree(path.join(target, name), diagnostics, ipc);
        finalizationScope.getStore()?.();
        runObservations.entries.set(name, result);
        bytes += result.bytes; unsafe ||= result.unsafe;
        continue;
      }
      const ids = [];
      while (index < names.length && (runObservations.history || ids.length < runObservations.historicalWidth) && names[index] !== ipc?.runId) ids.push(names[index++]);
      // Each history job starts with a fresh stat and has only one outstanding FS request.
      const batch = await settleHistorical(ids, runObservations.historicalWidth, async name => {
        const local = unsafeDiagnostics(diagnostics.root);
        if (runObservations.history) {
          const measured = await runObservations.history.measure({ target: path.join(target, name), first: false }, finalizationScope.getStore());
          return { result: measured.row, diagnostics: measured.diagnostics };
        }
        return { result: await measureTree(path.join(target, name), local, null, undefined, 1), diagnostics: local };
      });
      finalizationScope.getStore()?.();
      for (let offset = 0; offset < batch.length; offset++) {
        const job = batch[offset];
        if (job.status === 'rejected') throw job.reason;
        const { result, diagnostics: local } = job.value;
        runObservations.entries.set(ids[offset], result);
        bytes += result.bytes; unsafe ||= result.unsafe;
        for (const entry of local.entries) appendUnsafe(diagnostics, entry);
        diagnostics.truncated ||= local.truncated;
        diagnostics.saturated ||= local.saturated;
      }
    }
    return { bytes, unsafe };
  }
  for (let index = 0; index < names.length;) {
    finalizationScope.getStore()?.();
    const batch = await Promise.allSettled(names.slice(index, index + width).map(name => statOrNull(path.join(target, name))));
    finalizationScope.getStore()?.();
    for (const observation of batch) {
      if (observation.status === 'rejected') throw observation.reason;
      const name = names[index++], child = path.join(target, name), sibling = observation.value;
      if (!sibling || sibling.isFile()) {
        const result = { bytes: sibling?.size ?? 0, unsafe: false };
        bytes += result.bytes;
        if (runObservations?.directory === target) runObservations.entries.set(name, result);
        continue;
      }
      const result = await measureTree(child, diagnostics, ipc, sibling, width, runObservations);
      finalizationScope.getStore()?.();
      bytes += result.bytes;
      unsafe ||= result.unsafe;
      if (runObservations?.directory === target) runObservations.entries.set(name, result);
      // Any recursive or special-entry await invalidates the remaining prefetch.
      break;
    }
  }
  return { bytes, unsafe };
}
export async function treeSize(target, diagnostics) { return await measureTree(target, diagnostics, null); }

function validMarker(marker, id) {
  return marker?.version === 1 && ID.test(id) && marker.runId === id
    && Array.isArray(marker.command) && marker.command.length > 0 && marker.command.every((part) => typeof part === 'string' && part.length > 0)
    && ['disposable-test', 'manual'].includes(marker.category)
    && Number.isSafeInteger(marker.ownerPid) && marker.ownerPid > 0
    && Number.isFinite(Date.parse(marker.startedAt))
    && ['running', 'success', 'failed'].includes(marker.status)
    && (marker.status === 'running' ? marker.finishedAt === null : Number.isFinite(Date.parse(marker.finishedAt)) && Date.parse(marker.finishedAt) >= Date.parse(marker.startedAt))
    && (marker.status !== 'success' || marker.exitCode === 0 && marker.signal === null);
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

export async function createStorage(root, policyInput) {
  const policy = validatePolicy(policyInput);
  root = path.resolve(root);
  if (root === path.parse(root).root || ['.artifacts', 'runs', '.git', '.omo'].includes(path.basename(root))) throw new Error('Unsafe project root');
  if ((await fs.realpath(root)) !== root || !(await fs.lstat(root)).isDirectory()) throw new Error('Project root must be a real directory without symlinks');
  const artifacts = path.join(root, '.artifacts');
  const runs = path.join(artifacts, 'runs');

  async function guard(target = runs) {
    if (target !== artifacts && target !== runs && !inside(runs, target)) throw new Error('Unsafe storage path escape');
    if (await fs.realpath(root) !== root) throw new Error('Project root changed');
    let current = root;
    for (const name of path.relative(root, target).split(path.sep)) {
      current = path.join(current, name);
      const stat = await statOrNull(current);
      if (!stat) break;
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unsafe storage directory: ${current}`);
    }
  }

  async function initialize() {
    await guard();
    await fs.mkdir(runs, { recursive: true });
    await guard();
  }

  async function inspect(id, diagnostics, ipc, width = 4, { accountingOnly = false, history = null } = {}) {
    const dir = path.join(runs, id);
    if (accountingOnly && history) {
      const measured = await history.measure({ target: dir, first: true }, finalizationScope.getStore());
      finalizationScope.getStore()?.();
      for (const entry of measured.diagnostics.entries) appendUnsafe(diagnostics, entry);
      diagnostics.truncated ||= measured.diagnostics.truncated;
      diagnostics.saturated ||= measured.diagnostics.saturated;
      return { id, ...measured.row, reason: measured.row.reason ?? (measured.row.unsafe ? 'symlink or special entry' : 'historical accounting only') };
    }
    await guard();
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return { id, bytes: 0, unsafe: stat.isSymbolicLink() || !stat.isFile(), reason: 'unknown or symlink entry' };
    const size = await measureTree(dir, diagnostics, ipc, undefined, width);
    if (ipc?.runId === id) size.bytes += ipc.externalBytes;
    if (size.unsafe) return { id, bytes: size.bytes, unsafe: true, reason: 'symlink or special entry' };
    // Historical monitoring consumes only complete guarded tree accounting, never retention authority.
    if (accountingOnly) return { id, bytes: size.bytes, unsafe: false, reason: 'historical accounting only' };
    let marker;
    try { marker = JSON.parse(await fs.readFile(path.join(dir, MARKER), 'utf8')); } catch { return { id, bytes: size.bytes, unsafe: false, reason: 'unknown marker' }; }
    if (!validMarker(marker, id)) return { id, bytes: size.bytes, unsafe: false, reason: 'malformed marker' };
    const pin = await statOrNull(path.join(dir, '.keep'));
    return { id, bytes: size.bytes, unsafe: false, marker, identity: { ino: stat.ino, dev: stat.dev }, reason: pin ? 'pinned' : alive(marker.ownerPid) ? 'live owner PID' : marker.status !== 'success' ? 'failure or unfinished evidence' : marker.category !== 'disposable-test' ? 'non-disposable category' : null };
  }

  async function reportWithResources({ legacy = true } = {}, ipc = null, observation = null, monitorAccounting = false, history = null, historicalWidth = 4) {
    await guard();
    const entries = await statOrNull(runs) ? await fs.readdir(runs) : [];
    // Small fixtures/trees retain the asynchronous path; clusters amortize persistent worker startup.
    if (!monitorAccounting || entries.length < 16) history = null;
    const results = [];
    const diagnostics = observation ?? unsafeDiagnostics(root);
    if (monitorAccounting) {
      for (let index = 0; index < entries.length;) {
        finalizationScope.getStore()?.();
        if (ipc?.runId === entries[index]) {
          results.push(await inspect(entries[index++], diagnostics, ipc));
          finalizationScope.getStore()?.();
          continue;
        }
        const ids = [];
        while (index < entries.length && (history || ids.length < historicalWidth) && entries[index] !== ipc?.runId) ids.push(entries[index++]);
        const batch = await settleHistorical(ids, historicalWidth, async id => {
          const local = unsafeDiagnostics(root);
          return { row: await inspect(id, local, null, 1, { accountingOnly: true, history }), diagnostics: local };
        });
        finalizationScope.getStore()?.();
        for (const job of batch) {
          if (job.status === 'rejected') throw job.reason;
          results.push(job.value.row);
          for (const entry of job.value.diagnostics.entries) appendUnsafe(diagnostics, entry);
          diagnostics.truncated ||= job.value.diagnostics.truncated;
          diagnostics.saturated ||= job.value.diagnostics.saturated;
        }
      }
    } else for (const id of entries) results.push(await inspect(id, diagnostics, ipc));
    const filesystem = await fs.statfs(root);
    const finalRuns = monitorAccounting ? { directory: runs, entries: new Map(), history, historicalWidth } : null;
    const managed = await measureTree(artifacts, diagnostics, ipc, undefined, 4, finalRuns);
    finalizationScope.getStore()?.();
    const externalBytes = ipc?.externalBytes ?? 0;
    managed.bytes += externalBytes;
    if (finalRuns) {
      const firstRuns = new Map(results.map(run => [run.id, run]));
      for (const [id, latest] of finalRuns.entries) {
        const bytes = latest.bytes + (ipc?.runId === id ? externalBytes : 0), first = firstRuns.get(id);
        if (first) { first.bytes = Math.max(first.bytes, bytes); first.unsafe ||= latest.unsafe; }
        else results.push({ id, bytes, unsafe: latest.unsafe, reason: 'second-pass accounting only' });
      }
    }
    const legacySize = legacy ? await treeSize(path.join(root, '.omo')) : null;
    const legacyRoot = legacy ? await statOrNull(path.join(root, '.omo')) : null;
    const evidenceRoot = legacyRoot?.isDirectory() && !legacyRoot.isSymbolicLink() ? await statOrNull(path.join(root, '.omo', 'evidence')) : null;
    const legacyEvidence = legacyRoot?.isDirectory() && !legacyRoot.isSymbolicLink() ? await treeSize(path.join(root, '.omo', 'evidence')) : null;
    const legacyRootUnsafe = Boolean(legacyRoot && (!legacyRoot.isDirectory() || legacyRoot.isSymbolicLink()) || evidenceRoot && (!evidenceRoot.isDirectory() || evidenceRoot.isSymbolicLink()));
    return { policy, managedLogicalBytes: managed.bytes, managedUnsafe: managed.unsafe || results.some(run => run.unsafe === true), managedUnsafeDiagnostics: { entries: diagnostics.entries, truncated: diagnostics.truncated, recorded_bytes: diagnostics.bytes }, diskFreeBytes: filesystem.bavail * filesystem.bsize, legacyOmoLogicalBytes: legacySize?.bytes, legacyEvidenceLogicalBytes: legacy ? legacyEvidence?.bytes ?? 0 : undefined, legacyUnsafe: legacySize?.unsafe ?? false, legacyRootUnsafe, legacyAdvisoryOnly: true, runs: results };
  }
  async function report(options = {}) { return await reportWithResources(options, null); }

  function violations(result, runBytes = 0, { includeLegacy = false } = {}) {
    const errors = [];
    if (result.managedUnsafe) errors.push('Managed area contains symlinks or special entries');
    if (runBytes > policy.maxRunBytes) errors.push('Run logical byte limit exceeded');
    if (result.runs.some((run) => run.bytes > policy.maxRunBytes)) errors.push('Managed run logical byte limit exceeded');
    if (result.managedLogicalBytes >= policy.maxManagedBytes) errors.push('Managed logical byte limit reached');
    if (result.diskFreeBytes < policy.minFreeBytes) errors.push('Minimum actual disk free space breached');
    if (includeLegacy && result.legacyEvidenceLogicalBytes > policy.legacyEvidenceMaxBytes) errors.push('Legacy .omo/evidence logical byte limit exceeded; archive and verify retained evidence before starting more browser QA');
    if (includeLegacy && result.legacyRootUnsafe) errors.push('Legacy root contains symlinks or special entries; review before browser QA');
    return errors;
  }

  function eligible(result, now) {
    const successes = new Map();
    for (const run of result.runs) {
      if (run.marker?.status !== 'success') continue;
      const key = JSON.stringify(run.marker.command);
      if (!successes.has(key)) successes.set(key, []);
      successes.get(key).push(run);
    }
    const newest = new Set();
    for (const group of successes.values()) {
      group.sort((a, b) => Date.parse(b.marker.finishedAt) - Date.parse(a.marker.finishedAt) || b.id.localeCompare(a.id));
      for (const run of group.slice(0, policy.retainSuccessCount)) newest.add(run.id);
    }
    return result.runs.map((run) => ({ ...run, reason: run.reason ?? (newest.has(run.id) ? 'newest successful runs' : now - Date.parse(run.marker.finishedAt) < policy.retainSuccessDays * 86400000 ? 'minimum age retention' : null) }));
  }

  async function removeTree(target, checkpoint = () => {}) {
    checkpoint();
    if (!inside(runs, target)) throw new Error('Unsafe deletion path');
    await guard(path.dirname(target));
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink()) throw new Error('Refusing deletion through symlink');
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(target)) await removeTree(path.join(target, name), checkpoint);
      await guard(target);
      checkpoint();
      await fs.rmdir(target);
    } else if (stat.isFile()) {
      await guard(path.dirname(target));
      const fresh = await fs.lstat(target);
      if (!fresh.isFile() || fresh.ino !== stat.ino || fresh.dev !== stat.dev) throw new Error('Deletion entry changed');
      checkpoint();
      await fs.unlink(target);
    } else throw new Error('Refusing deletion of special entry');
  }

  async function clean({ apply = false, now = Date.now() } = {}) {
    const candidates = eligible(await report({ legacy: false }), now);
    const output = [];
    for (const candidate of candidates) {
      if (candidate.reason || !apply) { output.push({ id: candidate.id, action: candidate.reason ? 'skip' : 'would-delete', reason: candidate.reason }); continue; }
      const fresh = eligible(await report({ legacy: false }), now).find((run) => run.id === candidate.id);
      if (!fresh || fresh.reason || fresh.identity.ino !== candidate.identity.ino || fresh.identity.dev !== candidate.identity.dev || JSON.stringify(fresh.marker) !== JSON.stringify(candidate.marker)) { output.push({ id: candidate.id, action: 'skip', reason: 'changed during cleanup' }); continue; }
      const dir = path.join(runs, candidate.id);
      await guard(dir);
      await removeTree(dir);
      output.push({ id: candidate.id, action: 'deleted' });
    }
    return { apply, runs: output };
  }

  async function run(command, { category = 'manual', env = process.env } = {}) {
    if (!Array.isArray(command) || !command.length || command.some((part) => typeof part !== 'string' || !part)) throw new Error('Supply an executable after --');
    if (!['manual', 'disposable-test'].includes(category)) throw new Error('Invalid run category');
    let ipcKey, ipcInterpreter;
    if (category === 'manual' && path.resolve(root, command[1] ?? '') === path.join(root, 'tools/qa/run.mjs') && command[2] === 'browser' && (ipcInterpreter = await approvedNode(root, command[0], env))) {
      const runner = await fs.lstat(path.join(root, 'tools/qa/run.mjs'));
      if (!runner.isFile() || await fs.realpath(path.join(root, 'tools/qa/run.mjs')) !== path.join(root, 'tools/qa/run.mjs')) throw new Error('Browser cleanup capability requires the canonical QA runner');
      const keys = command.flatMap((arg, index) => arg === '--evidence' ? [command[index + 1]] : arg.startsWith('--evidence=') ? [arg.slice(11)] : []);
      if (keys.length === 1 && typeof keys[0] === 'string' && keys[0] && !path.isAbsolute(keys[0]) && !keys[0].includes('\\') && keys[0].split('/').every(part => part && part !== '.' && part !== '..')) ipcKey = keys[0];
    }
    const IpcVerifier = ipcKey ? (await import(pathToFileURL(path.join(root, 'tools/qa/owned-chrome-ipc.mjs')).href)).OwnedChromeIpc : null;
    const before = await report({ legacy: false });
    const preflight = violations(before);
    if (preflight.length) throw new Error(`Storage preflight failed: ${preflight.join('; ')}. Run storage:report and storage:clean; archive retained failures manually.`);
    await initialize();
    const id = randomUUID(), dir = path.join(runs, id);
    await fs.mkdir(dir);
    const evidence = path.join(dir, 'evidence'), runtime = path.join(dir, 'runtime');
    const childEnv = { ...env }, relocatedEnvironmentKeys = [];
    const defaults = { ASSET_LOADER_EVIDENCE_ROOT: path.join(evidence, 'asset-loader'), ASSET_PIPELINE_EVIDENCE_ROOT: path.join(evidence, 'asset-pipeline'), TMPDIR: runtime, TMP: runtime, TEMP: runtime, XDG_CACHE_HOME: path.join(runtime, 'cache'), VITE_CACHE_DIR: path.join(runtime, 'vite'), NODE_COMPILE_CACHE: path.join(runtime, 'node-cache'), BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(runtime, 'bun-cache'), npm_config_cache: path.join(runtime, 'npm-cache'), NPM_CONFIG_CACHE: path.join(runtime, 'npm-cache') };
    try {
      for (const [key, defaultValue] of Object.entries(defaults)) {
        const runtimeVariable = !key.startsWith('ASSET_');
        if (runtimeVariable && childEnv[key]) relocatedEnvironmentKeys.push(key);
        const value = childEnv[key] && !runtimeVariable ? path.resolve(root, childEnv[key]) : defaultValue;
        const allowed = key.startsWith('ASSET_') ? evidence : runtime;
        if (value !== allowed && !inside(allowed, value)) throw new Error(`${key} points outside this owned run. Unset ${key} so storage run can assign its ${key.startsWith('ASSET_') ? 'evidence' : 'runtime'} directory; external paths cannot be monitored.`);
        childEnv[key] = value;
      }
      await fs.mkdir(evidence);
      await fs.mkdir(runtime);
    } catch (error) { await fs.rmdir(dir); throw error; }
    const marker = { version: 1, runId: id, command, category, startedAt: new Date().toISOString(), finishedAt: null, ownerPid: process.pid, status: 'running', exitCode: null, signal: null, relocatedEnvironmentKeys };
    if (IpcVerifier) { marker.ipcCleanupDelegation = 'owned-chrome-r7'; marker.ipcInterpreter = ipcInterpreter; }
    let markerIdentity;
    async function writeMarker(finalizing = false) {
      const step = (operation, stage) => finalizing ? withinShutdown(operation, `final marker ${stage}`) : operation();
      const destination = path.join(dir, MARKER), target = finalizing ? path.join(dir, `.${MARKER}-${randomUUID()}.pending`) : destination;
      await step(() => guard(dir), 'guard');
      const handle = await step(() => fs.open(target, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_NOFOLLOW | (finalizing ? fsConstants.O_EXCL : 0), 0o600), 'open');
      let stat;
      try {
        stat = await step(() => handle.stat(), 'stat');
        if (!stat.isFile() || stat.nlink !== 1) throw new Error('Unsafe ownership marker');
        if (!finalizing) markerIdentity = { dev: stat.dev, ino: stat.ino };
        await step(() => handle.truncate(0), 'truncate');
        await step(() => handle.writeFile(`${JSON.stringify(marker, null, 2)}\n`), 'write');
      } finally {
        if (!finalizing || !finalizationUnverified && performance.now() < shutdownDeadline) await step(() => handle.close(), 'close');
      }
      if (finalizing) {
        await step(() => guard(dir), 'publish guard');
        const staged = await step(() => fs.lstat(target), 'staged identity');
        const previous = await step(() => fs.lstat(destination), 'previous identity');
        if (!staged.isFile() || staged.nlink !== 1 || staged.dev !== stat.dev || staged.ino !== stat.ino ||
            !previous.isFile() || previous.nlink !== 1 || previous.dev !== markerIdentity.dev || previous.ino !== markerIdentity.ino) throw new Error('Ownership marker identity changed before publication');
        await step(() => fs.rename(target, destination), 'publish');
      }
    }
    await writeMarker();
    let allocationHandle;
    const witnessPath = path.join(runtime, `.allocation-${randomUUID()}.json`);
    try {
      const writer = await fs.open(witnessPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
      let source;
      try {
        source = await writer.stat();
        if (!source.isFile() || source.nlink !== 1) throw new Error('Unsafe allocation witness source');
        await writer.writeFile(JSON.stringify({ version: 1, allocatedRoot: dir, runId: id, ownerPid: process.pid, ...(IpcVerifier ? { ipcCleanupDelegation: 'owned-chrome-r7' } : {}) }));
      } finally { await writer.close(); }
      allocationHandle = await fs.open(witnessPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
      const opened = await allocationHandle.stat();
      if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== source.ino || opened.dev !== source.dev) throw new Error('Allocation witness identity changed');
      await fs.unlink(witnessPath);
      if ((await allocationHandle.stat()).nlink !== 0) throw new Error('Allocation witness must have no mutable pathname');
      childEnv.STEELFLOW_STORAGE_WITNESS_FD = '3';
    } catch (error) {
      await allocationHandle?.close();
      try { await fs.unlink(witnessPath); } catch (cleanupError) { if (cleanupError.code !== 'ENOENT') throw cleanupError; }
      marker.status = 'failed'; marker.exitCode = 1; marker.finishedAt = new Date().toISOString(); marker.reason = `Allocation witness handoff failed: ${error.message}`;
      await writeMarker();
      return { id, directory: dir, marker, exitCode: 1 };
    }
    console.error(`Storage run ${id}: ${dir}`);
    if (relocatedEnvironmentKeys.length) console.error(`Storage: ${relocatedEnvironmentKeys.join(', ')} reassigned to this run's owned runtime directory.`);
    let child, ipc, shutdownDeadline, ipcCleanupComplete = true, stopped = false, reason = null, forwardedSignal = null, killTimer, monitorTask, monitorStage = 'idle', descendantsTerminated = true;
    let finalizationUnverified = false, failedStage = null, runtimeRemoved = false;
    const history = new HistoricalTrees(root);
    const shutdownMetrics = createShutdownMetrics(history);
    const shutdownError = stage => Object.assign(new Error(`Storage shutdown deadline exceeded during ${stage === 'monitor' ? monitorStage : stage}; finalization unverified`), { code: 'STORAGE_SHUTDOWN_TIMEOUT', stage: stage === 'monitor' ? monitorStage : stage });
    const checkpoint = stage => {
      if (finalizationUnverified || shutdownDeadline !== undefined && performance.now() >= shutdownDeadline) throw shutdownError(stage);
    };
    const withinShutdown = async (operation, stage) => {
      const observation = shutdownMetrics.begin(stage);
      let completed = false;
      try {
        checkpoint(stage);
        let timeout;
        try {
          const value = await Promise.race([
            Promise.resolve().then(() => { checkpoint(stage); return finalizationScope.run(() => checkpoint(stage), () => shutdownObservationScope.run(observation, operation)); }),
            new Promise((_, reject) => {
              const expire = () => {
                const remaining = shutdownDeadline - performance.now();
                if (remaining > 0) { timeout = setTimeout(expire, remaining); return; }
                reject(shutdownError(stage));
              };
              timeout = setTimeout(expire, Math.max(0, shutdownDeadline - performance.now()));
            }),
          ]);
          checkpoint(stage);
          completed = true;
          return value;
        } catch (error) {
          if (error.code === 'STORAGE_SHUTDOWN_TIMEOUT') unverified(error, stage);
          throw error;
        } finally { clearTimeout(timeout); }
      } finally { shutdownMetrics.end(observation, completed); }
    };
    const unverified = (error, stage) => {
      if (finalizationUnverified) return;
      finalizationUnverified = true; failedStage ??= error.stage ?? (stage === 'monitor' ? monitorStage : stage);
      reason = [reason, error.message].filter(Boolean).join('; ');
      void history.close().catch(error => { reason = [reason, error.message].filter(Boolean).join('; '); });
      if (ipc) { ipcCleanupComplete &&= ipc.receipt.cleanup?.complete === true; ipc.cancel('Storage finalization unverified'); }
    };
    const signalOwned = (signal) => {
      if (!child?.pid) return;
      try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    };
    const stop = (message, signal = 'SIGTERM') => {
      if (stopped) return;
      stopped = true; reason = message;
      shutdownDeadline ??= performance.now() + policy.shutdownGraceMs;
      history.setDeadline(shutdownDeadline);
      ipc?.cancel(message);
      signalOwned(signal);
      killTimer = setTimeout(() => signalOwned('SIGKILL'), policy.shutdownGraceMs);
    };
    const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => [signal, () => { forwardedSignal = signal; stop(`Forwarded ${signal}`, signal); }]));
    const scanCurrent = async () => {
      checkpoint('storage scan');
      const diagnostics = unsafeDiagnostics(root);
      // Reserve host capacity for live Chrome censuses; shutdown retains the original full width.
      const current = await reportWithResources({ legacy: false }, ipc, diagnostics, true, history, ipc && shutdownDeadline === undefined ? 2 : 4);
      checkpoint('storage scan');
      const last = await measureTree(dir, diagnostics, ipc);
      checkpoint('storage scan');
      current.managedUnsafe ||= last.unsafe;
      current.managedUnsafeDiagnostics = { entries: diagnostics.entries, truncated: diagnostics.truncated, recorded_bytes: diagnostics.bytes };
      const runBytes = last.bytes + (ipc?.externalBytes ?? 0);
    if (current.managedUnsafe && !marker.unsafeDiagnostics) {
      marker.unsafeDiagnostics = { runId: id, captured_at: new Date().toISOString(), ...current.managedUnsafeDiagnostics };
      console.error(JSON.stringify({ storage_unsafe_first: marker.unsafeDiagnostics }));
      try {
        await guard(evidence);
        const handle = await fs.open(path.join(evidence, 'storage-unsafe-first.json'), fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
        try { checkpoint('unsafe diagnostic write'); await handle.writeFile(`${JSON.stringify(marker.unsafeDiagnostics, null, 2)}\n`); }
        finally {
          if (!finalizationUnverified && (shutdownDeadline === undefined || performance.now() < shutdownDeadline)) { checkpoint('unsafe diagnostic close'); await handle.close(); }
        }
      } catch (error) { marker.unsafeDiagnosticsWriteError = error.code ?? error.name; }
    }
      return { current, runBytes };
    };
    let timer;
    let result;
    try {
      child = spawn(IpcVerifier ? ipcInterpreter : command[0], command.slice(1), { cwd: root, env: childEnv, stdio: ['inherit', 'inherit', 'inherit', allocationHandle.fd], detached: process.platform !== 'win32' });
      const completion = new Promise((resolve) => {
        child.once('error', (error) => resolve({ code: 1, signal: null, error: error.message }));
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
      if (IpcVerifier) ipc = new IpcVerifier({ root, directory: dir, runtime, evidence, qaEvidence: path.join(evidence, ipcKey), runId: id, launcher: child, command, onFailure: stop });
      for (const [signal, handler] of handlers) process.on(signal, handler);
      await allocationHandle.close();
      allocationHandle = null;
      const monitor = () => finalizationScope.run(() => checkpoint('monitor'), () => {
        if (monitorTask) return monitorTask;
        monitorTask = (async () => {
        monitorStage = 'monitor scan';
        const scanStarted = performance.now();
        try {
          const { current, runBytes } = await scanCurrent();
          checkpoint('monitor');
          const errors = violations(current, runBytes);
          ipc?.accounting({ started_ms: scanStarted, finished_ms: performance.now(), run_bytes: runBytes, managed_bytes: current.managedLogicalBytes, disk_free_bytes: current.diskFreeBytes });
          if (errors.length) stop(errors.join('; '));
          if (ipc) { monitorStage = 'monitor persist'; await ipc.persist(() => checkpoint('monitor')); }
        } catch (error) {
          if (error.code === 'STORAGE_SHUTDOWN_TIMEOUT') throw error;
          if (!finalizationUnverified) stop(`Storage monitoring failed: ${error.message}`);
        }
        })().finally(() => { monitorTask = undefined; });
        return monitorTask;
      });
      timer = setInterval(() => { ipc?.pulse(); void monitor().catch(error => { if (!finalizationUnverified) stop(`Storage monitoring failed: ${error.message}`); }); }, policy.pollIntervalMs);
      result = await completion;
      shutdownDeadline ??= performance.now() + policy.shutdownGraceMs;
      history.setDeadline(shutdownDeadline);
      ipc?.cancel('QA launcher exited');
      clearInterval(timer);
      // A command may leave descendants in its process group after its own exit.
      signalOwned('SIGTERM');
      try {
        if (monitorTask) await withinShutdown(() => monitorTask, 'monitor');
        if (ipc || process.platform === 'win32' || !child.pid || alive(-child.pid)) await withinShutdown(monitor, 'monitor');
      } catch (error) { unverified(error, 'monitor'); }
      if (process.platform !== 'win32' && child.pid) {
        const deadline = Math.min(shutdownDeadline, performance.now() + policy.shutdownGraceMs / 2);
        while (alive(-child.pid) && performance.now() < deadline) await delay(Math.min(20, deadline - performance.now()));
        if (alive(-child.pid)) {
          signalOwned('SIGKILL');
          while (alive(-child.pid) && performance.now() < shutdownDeadline) await delay(Math.min(20, shutdownDeadline - performance.now()));
          if (alive(-child.pid)) { descendantsTerminated = false; reason = `${reason ?? ''} Owned process group still exists after SIGKILL; runtime retained`.trim(); }
        }
      }
      if (ipc && !finalizationUnverified) {
        try { ipcCleanupComplete = await withinShutdown(() => ipc.cleanup(shutdownDeadline, async () => {
          checkpoint('IPC tree verification');
          const tree = await measureTree(runtime, null, { observe: (target, stat) => ipc.cleanupMember(target, stat) });
          checkpoint('IPC tree verification');
          if (tree.unsafe) throw new Error('Runtime has unqualified or replaced entries; preserved before IPC deletion');
        }), 'IPC cleanup'); }
        catch (error) { unverified(error, 'IPC cleanup'); }
        if (!ipcCleanupComplete) reason = [reason, 'Owned Chrome IPC cleanup unverified; runtime retained'].filter(Boolean).join('; ');
      }
      if (!finalizationUnverified) try {
        const { current: finalReport, runBytes } = await withinShutdown(scanCurrent, 'final storage scan');
        const finalErrors = violations(finalReport, runBytes);
        if (finalErrors.length) reason = [reason, ...finalErrors].filter(Boolean).join('; ');
      } catch (error) {
        unverified(error, 'final storage scan');
      }
    } finally {
      if (allocationHandle && !finalizationUnverified) {
        try { await withinShutdown(() => allocationHandle.close(), 'allocation close'); }
        catch (error) { unverified(error, 'allocation close'); }
      }
      clearInterval(timer); clearTimeout(killTimer);
      for (const [signal, handler] of handlers) process.off(signal, handler);
    }
    marker.finishedAt = new Date().toISOString();
    marker.exitCode = result.code;
    marker.signal = result.signal ?? forwardedSignal;
    marker.status = !reason && !result.error && result.code === 0 ? 'success' : 'failed';
    marker.reason = reason ?? result.error ?? null;
    try {
      if (finalizationUnverified) throw new Error('Storage monitoring settlement unverified; runtime retained');
      if (!descendantsTerminated) throw new Error('Owned process group termination could not be verified');
      if (!ipcCleanupComplete) throw new Error('Owned Chrome IPC resource cleanup could not be verified');
      if ((await withinShutdown(() => treeSize(runtime), 'runtime scan')).unsafe) throw new Error('Runtime contains symlinks or special files; retained for manual review');
      await withinShutdown(() => removeTree(runtime, () => checkpoint('runtime removal')), 'runtime removal');
      runtimeRemoved = true;
    } catch (error) {
      if (error.code === 'STORAGE_SHUTDOWN_TIMEOUT') unverified(error, 'runtime cleanup');
      marker.status = 'failed'; marker.reason = `${reason ?? marker.reason ?? ''} Runtime cleanup failed: ${error.message}`.trim();
    }
    if (ipc && !finalizationUnverified) {
      marker.runtimeCleanup = { wrapper_group_complete: descendantsTerminated, processes_complete: ipc ? ipc.receipt.cleanup?.processes_complete === true : descendantsTerminated,
        ipc_complete: ipcCleanupComplete, runtime_removed: runtimeRemoved, ...(finalizationUnverified ? { monitoring_complete: false } : {}) };
      try {
        const handle = await withinShutdown(() => fs.open(path.join(evidence, 'storage-final-cleanup.json'), fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600), 'final cleanup receipt open');
        try { await withinShutdown(() => handle.writeFile(`${JSON.stringify(marker.runtimeCleanup, null, 2)}\n`), 'final cleanup receipt write'); }
        finally {
          if (!finalizationUnverified && performance.now() < shutdownDeadline) await withinShutdown(() => handle.close(), 'final cleanup receipt close');
        }
      } catch (error) { unverified(error, 'final cleanup receipt'); }
      if (!finalizationUnverified) try {
        const { current: final, runBytes } = await withinShutdown(scanCurrent, 'post-cleanup storage scan'), errors = violations(final, runBytes);
        if (errors.length) { marker.status = 'failed'; marker.reason = [marker.reason, ...errors].filter(Boolean).join('; '); }
      } catch (error) {
        unverified(error, 'post-cleanup storage scan'); marker.status = 'failed'; marker.reason = reason; marker.runtimeCleanup.monitoring_complete = false;
      }
    }
    try { await withinShutdown(() => history.close(), 'historical workers'); }
    catch (error) { unverified(error, 'historical workers'); marker.status = 'failed'; marker.reason = reason; }
    if (history.slots.length) marker.historicalWorkers = { started: history.slots.length, exited: history.slots.filter(slot => slot.exited).length, pending_jobs: history.slots.filter(slot => slot.pending).length, complete: history.slots.every(slot => slot.exited) };
    marker.shutdownFinalization = { complete: !finalizationUnverified, failed_stage: failedStage, deadline_monotonic_ms: shutdownDeadline, finished_monotonic_ms: performance.now(), observations: shutdownMetrics.summary };
    if (!finalizationUnverified) {
      try { await finalizationScope.run(() => checkpoint('final marker'), () => writeMarker(true)); }
      catch (error) { unverified(error, 'final marker'); }
    }
    if (finalizationUnverified) {
      marker.status = 'failed'; marker.reason = reason;
      marker.shutdownFinalization = { complete: false, failed_stage: failedStage, deadline_monotonic_ms: shutdownDeadline, finished_monotonic_ms: performance.now(), observations: shutdownMetrics.summary };
      marker.runtimeCleanup = { wrapper_group_complete: descendantsTerminated, processes_complete: ipc ? ipc.receipt.cleanup?.processes_complete === true : descendantsTerminated,
        ipc_complete: ipcCleanupComplete, runtime_removed: runtimeRemoved, monitoring_complete: false };
      writeSync(2, `${JSON.stringify({ storage_finalization_unverified: { runId: id, child_exit_code: result.code, child_signal: marker.signal, ...marker.shutdownFinalization, cleanup: marker.runtimeCleanup } })}\n`);
    }
    return { id, directory: dir, marker, exitCode: marker.status === 'success' ? 0 : result.code || (marker.signal ? 128 + (osConstants.signals[marker.signal] ?? 1) : 1), terminalUnverified: finalizationUnverified };
  }
  return { report, clean, run, violations, guard };
}

async function main(args) {
  const usage = 'Usage: node scripts/storage.mjs report|check|clean [--apply] [--include-legacy] [--policy FILE]\n       node scripts/storage.mjs run [--category disposable-test|manual] [--policy FILE] -- EXECUTABLE [ARGS...]\nclean defaults to dry-run. .keep pins a run. Failures require manual archive. External evidence overrides must be unset.\nTemp/cache variables are explicitly reassigned to owned runtime. Only owned .artifacts output is monitored; polling can overshoot byte caps between checks.';
  const separator = args.indexOf('--');
  if (!args.length || args.slice(0, separator < 0 ? args.length : separator).includes('--help')) { console.log(usage); return 0; }
  const action = args.shift();
  let policyFile = path.join(PROJECT_ROOT, 'storage-policy.json'), apply = false, includeLegacy = false, category = 'manual';
  while (args.length && args[0] !== '--') {
    const flag = args.shift();
    if (flag === '--policy' && args.length) policyFile = path.resolve(args.shift());
    else if (flag === '--category' && args.length && action === 'run') category = args.shift();
    else if (flag === '--apply' && action === 'clean') apply = true;
    else if (flag === '--include-legacy' && action === 'check') includeLegacy = true;
    else throw new Error(`Unknown option ${flag}\n${usage}`);
  }
  const storage = await createStorage(PROJECT_ROOT, JSON.parse(await fs.readFile(policyFile, 'utf8')));
  if (action === 'run') {
    if (args.shift() !== '--') throw new Error('Supply an executable after --');
    const result = await storage.run(args, { category });
    if (result.terminalUnverified) {
      // process.exit can wait on stuck native workers; terminate only this CLI.
      process.kill(process.pid, 'SIGKILL');
      process.exit(result.exitCode || 1);
    }
    return result.exitCode;
  }
  if (args.length) throw new Error(`Unexpected arguments\n${usage}`);
  if (action === 'clean') { console.log(JSON.stringify(await storage.clean({ apply }), null, 2)); return 0; }
  if (!['report', 'check'].includes(action)) throw new Error(usage);
  const result = await storage.report();
  if (includeLegacy) result.legacyAdvisoryOnly = false;
  console.log(JSON.stringify(result, null, 2));
  const errors = storage.violations(result, 0, { includeLegacy });
  if (action === 'check' && errors.length) { console.error(errors.join('\n')); return 1; }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
