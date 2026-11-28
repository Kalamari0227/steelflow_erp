import test from 'node:test';
import nativeFs from 'node:fs/promises';
import nativeSyncFs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import nativeChildProcess from 'node:child_process';
import { createServer } from 'node:net';
import { createStorage, treeSize, validatePolicy } from './storage.mjs';
import { HistoricalTrees, measureHistorical } from './storage-tree-worker.mjs';
import { verifyAllocationBoundary } from '../tests/helpers/qaAllocation.mjs';
import { verifyProcessIdentityBoundary } from '../tests/helpers/qaProcessOwnership.mjs';
import { ownedUidCensus, uidCensusBoundary } from '../tests/helpers/qaCensusUid.mjs';
import { OwnedChromeIpc } from '../tools/qa/owned-chrome-ipc.mjs';
import { startServices } from '../tools/qa/runtime.mjs';
import { choosePorts, fingerprintDatabase } from '../tools/qa/ownership.mjs';
import { pathToFileURL } from 'node:url';
import { once, EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';

const moduleUrl = new URL('./storage.mjs', import.meta.url).href;
const base = { version: 1, maxRunBytes: 1048576, maxManagedBytes: 10485760, minFreeBytes: 0, legacyEvidenceMaxBytes: 1024, retainSuccessDays: 7, retainSuccessCount: 3, pollIntervalMs: 20, shutdownGraceMs: 100 };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fixtureRoots = new Set();
async function temporaryRoot() {
  // Unsafe fixtures stay outside the outer managed tree; short paths also fit Unix sockets.
  const root = await fs.realpath(await fs.mkdtemp('/tmp/s7-'));
  fixtureRoots.add(root);
  return root;
}
test.after(async () => {
  for (const root of fixtureRoots) assert.equal(await exists(root), false, `owned fixture retained: ${root}`);
  console.log(JSON.stringify({ storage_fixture_cleanup: { roots: [...fixtureRoots], all_absent: true } }));
});
async function fixture(t, overrides = {}) {
  const root = await temporaryRoot();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.copyFile(new URL('./storage-tree-worker.mjs', import.meta.url), path.join(root, 'storage-tree-worker.mjs'));
  const policy = { ...base, ...overrides };
  return { root, policy, storage: await createStorage(root, policy) };
}
async function monitorFixture(t, overrides = {}) {
  const result = await fixture(t, overrides);
  const source = await fs.readFile(new URL('./storage.mjs', import.meta.url), 'utf8');
  const boundary = 'return { report, clean, run, violations, guard };';
  assert.equal(source.split(boundary).length, 2);
  const exposed = source.replace(boundary, 'return { report, clean, run, violations, guard, monitorAccounting: (ipc = null, authorize = () => {}, history = null, historicalWidth = 4) => finalizationScope.run(authorize, () => reportWithResources({ legacy: false }, ipc, null, true, history, historicalWidth)) };');
  const file = path.join(result.root, 'monitor-exposed.mjs');
  await fs.writeFile(file, exposed);
  result.storage = await (await import(pathToFileURL(file))).createStorage(result.root, result.policy);
  return result;
}
async function marker(root, changes = {}, age = 10) {
  const id = randomUUID(), dir = path.join(root, '.artifacts', 'runs', id);
  await fs.mkdir(dir, { recursive: true });
  const finished = new Date(Date.now() - age * 86400000).toISOString();
  await fs.writeFile(path.join(dir, 'storage-run.json'), JSON.stringify({ version: 1, runId: id, command: ['test'], category: 'disposable-test', ownerPid: 1073741823, status: 'success', startedAt: finished, finishedAt: finished, exitCode: 0, signal: null, ...changes }));
  await fs.writeFile(path.join(dir, 'data'), 'preserve or delete by policy');
  return { id, dir };
}
async function exists(target) { try { await fs.lstat(target); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
function finalizationDiagnostic(stderr) {
  return stderr.split('\n').filter(Boolean).map(line => { try { return JSON.parse(line).storage_finalization_unverified; } catch { return null; } }).find(Boolean);
}
async function waitFor(check) {
  const deadline = Date.now() + 5000;
  while (!await check()) { if (Date.now() >= deadline) throw new Error('Timed out waiting for fixture'); await delay(20); }
}

test('monitor accounting omits historical retention reads after measuring malformed, live and kept trees', async (t) => {
  const { root, storage } = await monitorFixture(t);
  const cases = [];
  for (const kind of ['malformed', 'live', 'kept']) for (const unsafe of [false, true]) {
    const row = await marker(root, kind === 'live' ? { ownerPid: process.pid } : {});
    if (kind === 'malformed') await fs.writeFile(path.join(row.dir, 'storage-run.json'), '{invalid');
    if (kind === 'kept') await fs.writeFile(path.join(row.dir, '.keep'), 'keep');
    if (unsafe) await fs.symlink('missing-target', path.join(row.dir, 'unsafe-link'));
    cases.push({ ...row, kind, unsafe });
  }
  const disposable = await marker(root, { command: ['eligible'] });
  for (let index = 0; index < 3; index++) await marker(root, { command: ['eligible'] }, 1);
  const before = await storage.report({ legacy: false }), cleanBefore = await storage.clean();
  assert.equal(cleanBefore.runs.find(row => row.id === disposable.id).action, 'would-delete');
  const readFile = nativeFs.readFile, reads = [];
  nativeFs.readFile = async (...args) => { reads.push(String(args[0])); return readFile(...args); };
  syncBuiltinESMExports();
  let accounting;
  try { accounting = await storage.monitorAccounting(); }
  finally { nativeFs.readFile = readFile; syncBuiltinESMExports(); }
  assert.deepEqual(reads, [], 'historical accounting must not decode retention markers');
  nativeFs.readFile = async (...args) => { reads.push(String(args[0])); return readFile(...args); };
  syncBuiltinESMExports();
  let active;
  try { active = await storage.monitorAccounting({ runId: disposable.id, externalBytes: 0, observe: async () => null }); }
  finally { nativeFs.readFile = readFile; syncBuiltinESMExports(); }
  assert.deepEqual(reads, [path.join(disposable.dir, 'storage-run.json')]);
  assert.deepEqual(active.runs.find(row => row.id === disposable.id), before.runs.find(row => row.id === disposable.id));
  assert.equal(accounting.managedLogicalBytes, before.managedLogicalBytes);
  assert.equal(accounting.managedUnsafe, true);
  for (const item of cases) {
    const measured = accounting.runs.find(row => row.id === item.id), ordinary = before.runs.find(row => row.id === item.id);
    assert.equal(measured.bytes, ordinary.bytes);
    assert.equal(measured.unsafe, item.unsafe);
    assert.equal(measured.marker, undefined);
    assert.equal(cleanBefore.runs.find(row => row.id === item.id).action, 'skip');
    if (!item.unsafe) assert.equal(ordinary.reason, { malformed: 'unknown marker', live: 'live owner PID', kept: 'pinned' }[item.kind]);
  }
  const after = await storage.report({ legacy: false });
  assert.deepEqual(after.runs, before.runs);
  assert.equal(after.managedLogicalBytes, before.managedLogicalBytes);
  assert.equal(after.managedUnsafe, before.managedUnsafe);
  assert.deepEqual(await storage.clean(), cleanBefore);
});

for (const historicalWidth of [4, 2]) for (const pass of ['first', 'second']) test(`monitor accounting ${pass} pass overlaps historical jobs with a global FS bound of ${historicalWidth} while public report stays serial`, async (t) => {
  const { root, storage } = await monitorFixture(t);
  const runs = [];
  for (let index = 0; index < 8; index++) {
    const run = await marker(root); runs.push(run);
    await fs.mkdir(path.join(run.dir, 'nested/deep'), { recursive: true });
    for (const name of ['a', 'b', 'c', 'd']) await fs.writeFile(path.join(run.dir, 'nested/deep', name), '1');
  }
  const real = Object.fromEntries(['realpath', 'lstat', 'readdir', 'readFile', 'statfs'].map(name => [name, nativeFs[name]]));
  let active = 0, maximum = 0, maximumRuns = 0, firstPass = true;
  const owners = new Map();
  for (const name of Object.keys(real)) nativeFs[name] = async (...args) => {
    if (name === 'statfs') firstPass = false;
    const owner = (pass === 'first' ? firstPass : !firstPass) && runs.find(run => String(args[0]).startsWith(path.join(run.dir, 'nested') + path.sep))?.id;
    active++; maximum = Math.max(maximum, active);
    if (owner) { owners.set(owner, (owners.get(owner) ?? 0) + 1); maximumRuns = Math.max(maximumRuns, owners.size); }
    try { const value = await real[name](...args); await new Promise(resolve => setImmediate(resolve)); return value; }
    finally { active--; if (owner) { const count = owners.get(owner) - 1; if (count) owners.set(owner, count); else owners.delete(owner); } }
  };
  syncBuiltinESMExports();
  let accounting, ordinary, monitorMaximum;
  try {
    accounting = await storage.monitorAccounting(null, () => {}, null, historicalWidth); monitorMaximum = maximumRuns;
    assert.equal(maximumRuns, historicalWidth);
    if (historicalWidth === 4) assert.equal(maximum, 4); else assert.ok(maximum <= 4);
    maximum = 0; maximumRuns = 0; firstPass = true;
    ordinary = await storage.report({ legacy: false, monitorAccounting: true });
    assert.equal(maximumRuns, 1); assert.ok(maximum <= 4); assert.equal(active, 0);
    maximum = 0; maximumRuns = 0; firstPass = true;
    const cleanup = await storage.clean();
    assert.equal(maximumRuns, 1); assert.ok(maximum <= 4);
    assert.equal(cleanup.runs.filter(run => run.action === 'would-delete').length, 5);
  } finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); }
  assert.equal(accounting.managedLogicalBytes, ordinary.managedLogicalBytes);
  const measurements = rows => rows.map(({ id, bytes, unsafe }) => ({ id, bytes, unsafe }));
  assert.deepEqual(measurements(accounting.runs), measurements(ordinary.runs));
  console.log(JSON.stringify({ monitor_accounting: 'concurrency', maximum_fs_bound: 4, historical_width: historicalWidth, monitor_jobs: monitorMaximum, public_jobs: maximumRuns }));
});

for (const mode of ['growth', 'symlink', 'fifo', 'new-run', 'new-file', 'new-symlink', 'peak-shrink', 'peak-delete', 'unsafe-delete', 'below-delete', 'same-id-replace', 'lookalike']) test(`monitor accounting preserves cross-run ${mode} observations across both mandatory passes`, { timeout: 5000 }, async (t) => {
  const { root, storage } = await monitorFixture(t, { maxRunBytes: 4096, maxManagedBytes: 1048576 });
  const earlier = await marker(root), later = await marker(root), runs = path.join(root, '.artifacts/runs');
  const hold = path.join(earlier.dir, 'hold'), data = path.join(later.dir, 'data');
  await fs.mkdir(hold); await fs.writeFile(data, Buffer.alloc(mode.startsWith('peak-') || mode === 'same-id-replace' ? 8192 : 1));
  if (mode === 'unsafe-delete') { await fs.unlink(data); await fs.symlink('first-unsafe', data); }
  const real = { readdir: nativeFs.readdir, lstat: nativeFs.lstat, readlink: nativeFs.readlink };
  let entered, sampled, release, paused = false;
  const order = new Map([[earlier.id, 0], [later.id, 1]]);
  const held = new Promise(resolve => { entered = resolve; }), observed = new Promise(resolve => { sampled = resolve; }), barrier = new Promise(resolve => { release = resolve; });
  nativeFs.readdir = async (directory, ...args) => {
    if (directory === hold && !paused) { paused = true; entered(); await barrier; }
    const names = await real.readdir(directory, ...args);
    return directory === runs ? names.sort((a, b) => (order.get(a) ?? 2) - (order.get(b) ?? 2) || a.localeCompare(b)) : names;
  };
  nativeFs.lstat = async (file, ...args) => { const stat = await real.lstat(file, ...args); if (file === data && mode !== 'unsafe-delete') sampled(); return stat; };
  nativeFs.readlink = async (file, ...args) => { const value = await real.readlink(file, ...args); if (file === data) sampled(); return value; };
  syncBuiltinESMExports();
  let report, added;
  try {
    const pending = storage.monitorAccounting();
    await Promise.all([held, observed]);
    if (mode === 'growth') await fs.writeFile(data, Buffer.alloc(8192));
    if (mode === 'symlink') { await fs.unlink(data); await fs.symlink('late-unsafe', data); }
    if (mode === 'fifo') { await fs.unlink(data); await promisify(execFile)('/usr/bin/mkfifo', [data]); }
    if (mode === 'new-run') { added = await marker(root); await fs.writeFile(path.join(added.dir, 'data'), Buffer.alloc(8192)); }
    if (mode === 'new-file') { added = { id: 'final-file' }; await fs.writeFile(path.join(runs, added.id), Buffer.alloc(8192)); }
    if (mode === 'new-symlink') { added = { id: 'final-link' }; await fs.symlink('never-follow', path.join(runs, added.id)); }
    if (mode === 'peak-shrink') await fs.writeFile(data, '1');
    if (['peak-delete', 'unsafe-delete', 'below-delete', 'same-id-replace'].includes(mode)) await fs.rm(later.dir, { recursive: true });
    if (mode === 'same-id-replace') { await fs.mkdir(later.dir); await fs.writeFile(data, '1'); }
    if (mode === 'lookalike') { const wrong = path.join(root, '.artifacts/other/runs/pretend'); await fs.mkdir(path.dirname(wrong), { recursive: true }); await fs.writeFile(wrong, Buffer.alloc(8192)); }
    release(); report = await pending;
  } finally { release(); Object.assign(nativeFs, real); syncBuiltinESMExports(); }
  const row = report.runs.find(run => run.id === (added?.id ?? later.id)), errors = storage.violations(report);
  assert.deepEqual(report.runs.slice(0, 2).map(run => run.id), [earlier.id, later.id]);
  const unsafe = ['symlink', 'fifo', 'new-symlink', 'unsafe-delete'].includes(mode), overQuota = ['growth', 'new-run', 'new-file', 'peak-shrink', 'peak-delete', 'same-id-replace'].includes(mode);
  assert.ok(report.managedLogicalBytes < 1048576);
  assert.equal(errors.some(error => error === 'Managed run logical byte limit exceeded'), overQuota);
  assert.equal(report.managedUnsafe, unsafe);
  if (unsafe) assert.equal(row.unsafe, true);
  if (overQuota) assert.ok(row.bytes >= 8192);
  if (added) { assert.equal(row.marker, undefined); assert.equal(row.identity, undefined); assert.equal(row.reason, 'second-pass accounting only'); }
  if (mode.startsWith('peak-') || mode === 'same-id-replace') assert.ok(row.bytes > report.managedLogicalBytes, 'the first observation peak must survive shrinking or disappearing data');
  if (mode === 'lookalike') assert.equal(report.runs.some(run => run.id === 'pretend'), false);
  if (mode === 'unsafe-delete') assert.ok(report.managedUnsafeDiagnostics.entries.some(entry => entry.path.endsWith(`${later.id}/data`)));
  console.log(JSON.stringify({ monitor_accounting: mode, row_bytes: row.bytes, managed_bytes: report.managedLogicalBytes, unsafe: report.managedUnsafe, errors }));
});

for (const pass of ['first', 'second']) for (const literal of ['literal', 'x'.repeat(900)]) test(`monitor accounting ${pass} pass merges ordered local diagnostics under the serial ${literal.length}-byte literal bounds`, async (t) => {
  const { root, storage } = await monitorFixture(t);
  const ids = [];
  for (let index = 0; index < 6; index++) {
    const run = await marker(root); ids.push(run.id);
    if (pass === 'first') for (let link = 0; link < 12; link++) await fs.symlink(literal, path.join(run.dir, `link-${String(link).padStart(2, '0')}`));
  }
  const realStatfs = nativeFs.statfs;
  let injected = false;
  nativeFs.statfs = async (...args) => {
    if (pass === 'second' && !injected) {
      injected = true;
      for (const id of ids) for (let link = 0; link < 12; link++) await fs.symlink(literal, path.join(root, '.artifacts/runs', id, `link-${String(link).padStart(2, '0')}`));
    }
    return realStatfs(...args);
  };
  const real = nativeFs.readdir, runs = path.join(root, '.artifacts/runs');
  nativeFs.readdir = async (directory, ...args) => { const names = await real(directory, ...args); return directory === runs ? names.sort((a, b) => ids.indexOf(a) - ids.indexOf(b)) : names.sort(); };
  syncBuiltinESMExports();
  let monitor, serial;
  try { monitor = await storage.monitorAccounting(); serial = await storage.report({ legacy: false }); }
  finally { nativeFs.readdir = real; nativeFs.statfs = realStatfs; syncBuiltinESMExports(); }
  const normalized = diagnostics => ({ ...diagnostics, entries: diagnostics.entries.map(({ observed_at, ...entry }) => entry) });
  assert.deepEqual(normalized(monitor.managedUnsafeDiagnostics), normalized(serial.managedUnsafeDiagnostics));
  assert.equal(monitor.managedUnsafe, true); assert.equal(monitor.managedUnsafeDiagnostics.truncated, true);
  assert.ok(monitor.managedUnsafeDiagnostics.entries.length <= 16);
  assert.ok(Buffer.byteLength(JSON.stringify({ runId: randomUUID(), captured_at: new Date().toISOString(), ...monitor.managedUnsafeDiagnostics }, null, 4)) <= 16 * 1024);
});

for (const pass of ['first', 'second']) test(`monitor accounting ${pass} pass settles historical errors before propagating the first original-order failure`, { timeout: 5000 }, async (t) => {
  const { root, storage } = await monitorFixture(t), rows = [];
  for (let index = 0; index < 4; index++) rows.push(await marker(root));
  const real = { lstat: nativeFs.lstat, readdir: nativeFs.readdir, statfs: nativeFs.statfs }, completed = [];
  let firstPass = true;
  nativeFs.statfs = async (...args) => { firstPass = false; return real.statfs(...args); };
  const first = Object.assign(new Error('first historical EPERM'), { code: 'EPERM' }), later = Object.assign(new Error('later historical EIO'), { code: 'EIO' });
  let releaseFirst;
  const laterCompleted = new Promise(resolve => { releaseFirst = resolve; });
  nativeFs.readdir = async (directory, ...args) => { const names = await real.readdir(directory, ...args); return directory === path.join(root, '.artifacts/runs') ? names.sort((a, b) => rows.findIndex(row => row.id === a) - rows.findIndex(row => row.id === b)) : names; };
  nativeFs.lstat = async (file, ...args) => {
    const index = (pass === 'first' ? firstPass : !firstPass) ? rows.findIndex(row => file === path.join(row.dir, 'data')) : -1;
    if (index === 0) { await laterCompleted; completed.push(index); throw first; }
    if (index === 1) { completed.push(index); releaseFirst(); throw later; }
    const stat = await real.lstat(file, ...args); if (index >= 0) completed.push(index); return stat;
  };
  syncBuiltinESMExports();
  try { await assert.rejects(storage.monitorAccounting(), error => error === first); assert.equal(completed.length, 4); assert.ok(completed.indexOf(1) < completed.indexOf(0)); }
  finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); }
});

for (const pass of ['first', 'second']) test(`monitor accounting ${pass} pass drains historical jobs around the original active IPC position and counts external bytes once`, async (t) => {
  const { root, storage } = await monitorFixture(t), rows = [];
  for (let index = 0; index < 9; index++) {
    const row = await marker(root); rows.push(row);
    await fs.mkdir(path.join(row.dir, 'nested/deep'), { recursive: true });
    for (const name of ['a', 'b', 'c', 'd']) await fs.writeFile(path.join(row.dir, 'nested/deep', name), '1');
    await fs.symlink('unqualified-cookie', path.join(row.dir, 'SingletonCookie'));
  }
  const real = Object.fromEntries(['realpath', 'lstat', 'readdir', 'readFile', 'readlink', 'statfs'].map(name => [name, nativeFs[name]]));
  const activeRow = rows[4], events = [], started = new Set();
  let phase = 'first', activeFs = 0, maximumFs = 0, observers = 0, maximumObservers = 0;
  for (const name of Object.keys(real)) nativeFs[name] = async (...args) => {
    if (name === 'statfs') phase = 'second';
    if (phase === pass) {
      assert.equal(observers, 0, 'history work must be drained while IPC observes');
      const row = rows.find(row => args[0] === row.dir);
      if (row && !started.has(row.id)) { started.add(row.id); events.push(row.id); }
    }
    activeFs++; maximumFs = Math.max(maximumFs, activeFs);
    try {
      const value = await real[name](...args); await new Promise(resolve => setImmediate(resolve));
      return name === 'readdir' && args[0] === path.join(root, '.artifacts/runs') ? value.sort((a, b) => rows.findIndex(row => row.id === a) - rows.findIndex(row => row.id === b)) : value;
    } finally { activeFs--; }
  };
  const ipc = { runId: activeRow.id, externalBytes: 123, observe: async target => {
    observers++; maximumObservers = Math.max(maximumObservers, observers);
    try {
      if (phase === pass) { assert.ok(target.startsWith(activeRow.dir + path.sep)); assert.equal(activeFs, 0); events.push('IPC-start'); }
      await new Promise(resolve => setImmediate(resolve));
      if (phase === pass) { assert.equal(activeFs, 0); events.push('IPC-end'); }
      return null;
    } finally { observers--; }
  } };
  syncBuiltinESMExports();
  let report;
  try { report = await storage.monitorAccounting(ipc); }
  finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); }
  const start = events.indexOf('IPC-start'), end = events.indexOf('IPC-end');
  assert.equal(maximumFs, 4); assert.equal(maximumObservers, 1);
  assert.deepEqual(events.slice(0, start), rows.slice(0, 5).map(row => row.id));
  assert.deepEqual(events.slice(end + 1), rows.slice(5).map(row => row.id));
  const ordinary = await storage.report({ legacy: false });
  assert.equal(report.managedLogicalBytes, ordinary.managedLogicalBytes + 123);
  for (const row of report.runs) assert.equal(row.bytes, ordinary.runs.find(other => other.id === row.id).bytes + (row.id === activeRow.id ? 123 : 0));
  assert.equal(report.managedUnsafe, true, 'historical IPC-looking links remain unsafe');
  console.log(JSON.stringify({ monitor_accounting: 'IPC-barrier', maximum_fs: maximumFs, maximum_observers: maximumObservers, events, external_bytes: 123 }));
});

for (const pass of ['first', 'second']) for (const side of ['before', 'after']) test(`monitor accounting ${pass} pass revocation ${side} IPC prevents later FS and publication`, { timeout: 5000 }, async (t) => {
  const { root, storage } = await monitorFixture(t), rows = [];
  for (let index = 0; index < 10; index++) rows.push(await marker(root));
  await fs.symlink('qualified-fixture', path.join(rows[4].dir, 'SingletonCookie'));
  const real = Object.fromEntries(['realpath', 'lstat', 'readdir', 'readFile', 'readlink', 'statfs'].map(name => [name, nativeFs[name]]));
  let entered, release, revoked = false, blocked = false, lateRequests = 0, observed = 0, published = false, firstPass = true, active = 0;
  const ready = new Promise(resolve => { entered = resolve; }), barrier = new Promise(resolve => { release = resolve; });
  const failure = Object.assign(new Error('accounting authorization expired'), { code: 'STORAGE_SHUTDOWN_TIMEOUT' });
  for (const name of Object.keys(real)) nativeFs[name] = async (...args) => {
    if (name === 'statfs') { firstPass = false; observed = 0; }
    if (revoked) lateRequests++;
    active++;
    try {
      const value = await real[name](...args);
      if ((pass === 'first' ? firstPass : !firstPass) && name === 'lstat' && args[0] === path.join(rows[side === 'before' ? 0 : 5].dir, 'data') && !blocked) { blocked = true; entered(); await barrier; }
      return name === 'readdir' && args[0] === path.join(root, '.artifacts/runs') ? value.sort((a, b) => rows.findIndex(row => row.id === a) - rows.findIndex(row => row.id === b)) : value;
    } finally { active--; }
  };
  syncBuiltinESMExports();
  try {
    const pending = storage.monitorAccounting({ runId: rows[4].id, externalBytes: 0, observe: async () => { observed++; return 0; } }, () => { if (revoked) throw failure; });
    pending.then(() => { published = true; }, () => {});
    const rejected = assert.rejects(pending, error => error === failure);
    await ready; assert.equal(observed, side === 'before' ? 0 : 1);
    revoked = true; release(); await rejected;
    assert.equal(lateRequests, 0); assert.equal(observed, side === 'before' ? 0 : 1); assert.equal(published, false); assert.equal(active, 0);
  } finally { release(); Object.assign(nativeFs, real); syncBuiltinESMExports(); }
});

for (const historicalWidth of [4, 2]) for (const mode of ['normal', 'growth', 'new-run', 'symlink', 'fifo', 'replace', 'unsafe-delete', 'peak-shrink', 'diagnostics-short', 'diagnostics-long']) test(`historical workers preserve fresh two-pass ${mode} accounting against public reports at width ${historicalWidth}`, async t => {
  const { root, storage } = await monitorFixture(t), rows = [];
  for (let index = 0; index < 17; index++) {
    const row = await marker(root); rows.push(row);
    await fs.mkdir(path.join(row.dir, 'nested/deep'), { recursive: true });
    await fs.writeFile(path.join(row.dir, 'nested/deep/file'), Buffer.alloc(17 + index));
  }
  const target = path.join(rows[0].dir, 'data');
  if (mode === 'peak-shrink') await fs.writeFile(target, Buffer.alloc(8192));
  if (mode === 'unsafe-delete') { await fs.unlink(target); await fs.symlink('historical-unsafe', target); }
  const before = await storage.report({ legacy: false }), realStatfs = nativeFs.statfs;
  let injected = false;
  nativeFs.statfs = async (...args) => {
    if (!injected) {
      injected = true;
      if (mode === 'growth') await fs.writeFile(target, Buffer.alloc(8192));
      if (mode === 'new-run') await marker(root);
      if (['symlink', 'fifo', 'unsafe-delete'].includes(mode)) await fs.unlink(target);
      if (mode === 'symlink') await fs.symlink('late-unsafe', target);
      if (mode === 'fifo') await promisify(execFile)('/usr/bin/mkfifo', [target]);
      if (mode === 'replace') { await fs.rm(rows[0].dir, { recursive: true }); await fs.mkdir(rows[0].dir); await fs.writeFile(target, 'replacement'); }
      if (mode === 'peak-shrink') await fs.writeFile(target, '1');
      if (mode.startsWith('diagnostics-')) for (const row of rows) for (let index = 0; index < 12; index++) await fs.symlink(mode === 'diagnostics-long' ? 'x'.repeat(900) : 'literal', path.join(row.dir, `link-${index}`));
    }
    return realStatfs(...args);
  };
  syncBuiltinESMExports();
  const pool = new HistoricalTrees(root);
  let report;
  try { report = await storage.monitorAccounting(null, () => {}, pool, historicalWidth); }
  finally { nativeFs.statfs = realStatfs; syncBuiltinESMExports(); await pool.close(); }
  assert.equal(pool.slots.length, historicalWidth); assert.ok(pool.slots.every(slot => slot.exited));
  const after = await storage.report({ legacy: false }), expected = new Map(before.runs.map(row => [row.id, { bytes: row.bytes, unsafe: row.unsafe }]));
  for (const row of after.runs) {
    const first = expected.get(row.id);
    expected.set(row.id, { bytes: Math.max(first?.bytes ?? 0, row.bytes), unsafe: Boolean(first?.unsafe || row.unsafe) });
  }
  assert.deepEqual(report.runs.map(({ id, bytes, unsafe }) => [id, { bytes, unsafe }]), [...expected]);
  assert.equal(report.managedLogicalBytes, after.managedLogicalBytes);
  assert.equal(report.managedUnsafe, before.managedUnsafe || after.managedUnsafe);
  if (mode === 'unsafe-delete') assert.equal(report.managedUnsafeDiagnostics.entries.some(entry => entry.path.endsWith(`${rows[0].id}/data`)), true);
  if (mode.startsWith('diagnostics-')) {
    const normalized = diagnostics => ({ ...diagnostics, entries: diagnostics.entries.map(({ observed_at, ...entry }) => entry) });
    assert.deepEqual(normalized(report.managedUnsafeDiagnostics), normalized(after.managedUnsafeDiagnostics));
    assert.equal(report.managedUnsafeDiagnostics.truncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify({ runId: randomUUID(), captured_at: new Date().toISOString(), ...report.managedUnsafeDiagnostics }, null, 4)) <= 16 * 1024);
  }
  console.log(JSON.stringify({ historical_workers: mode, workers: pool.slots.length, reaped: true, first_rows: before.runs.length, second_rows: after.runs.length }));
});

for (const mode of ['missing', 'confirmed-ENOENT', 'unconfirmed-ENOENT', 'EPERM', 'EIO', 'replaced-directory', 'replaced-symlink', 'cancelled', 'deadline', 'generation']) test(`historical synchronous traversal fails closed for ${mode} with per-request authorization`, async t => {
  const { root } = await fixture(t), row = await marker(root), control = new SharedArrayBuffer(16), flags = new Int32Array(control, 0, 2);
  Atomics.store(flags, 1, 1);
  const job = { root, target: row.dir, generation: mode === 'generation' ? 2 : 1, first: false };
  const real = { lstatSync: nativeSyncFs.lstatSync, readdirSync: nativeSyncFs.readdirSync }, calls = [];
  const failure = Object.assign(new Error(mode), { code: mode.includes('ENOENT') || mode === 'missing' ? 'ENOENT' : mode });
  nativeSyncFs.lstatSync = (...args) => {
    calls.push('lstat');
    if (mode === 'missing' && args[0] === row.dir) throw failure;
    const stat = real.lstatSync(...args);
    if (mode === 'cancelled') Atomics.store(flags, 0, 1);
    return stat;
  };
  nativeSyncFs.readdirSync = (...args) => {
    calls.push('readdir');
    if (args[0] === row.dir) {
      if (mode === 'confirmed-ENOENT') nativeSyncFs.rmSync(row.dir, { recursive: true });
      if (['confirmed-ENOENT', 'unconfirmed-ENOENT', 'EPERM', 'EIO'].includes(mode)) throw failure;
      const names = real.readdirSync(...args);
      if (mode.startsWith('replaced-')) {
        nativeSyncFs.renameSync(row.dir, row.dir + '-original');
        if (mode === 'replaced-symlink') nativeSyncFs.symlinkSync('never-follow', row.dir);
        else nativeSyncFs.mkdirSync(row.dir);
      }
      return names;
    }
    return real.readdirSync(...args);
  };
  if (mode === 'deadline') Atomics.store(new BigInt64Array(control, 8, 1), 0, process.hrtime.bigint() - 1n);
  syncBuiltinESMExports();
  try {
    if (['missing', 'confirmed-ENOENT'].includes(mode)) assert.deepEqual(measureHistorical(job, control).row, { bytes: 0, unsafe: false });
    else if (mode.startsWith('replaced-')) assert.throws(() => measureHistorical(job, control), /Storage directory changed during measurement/);
    else if (['cancelled', 'deadline', 'generation'].includes(mode)) {
      assert.throws(() => measureHistorical(job, control), { code: 'STORAGE_SHUTDOWN_TIMEOUT' });
      assert.deepEqual(calls, mode === 'cancelled' ? ['lstat'] : []);
    } else assert.throws(() => measureHistorical(job, control), error => error === failure);
  } finally { Object.assign(nativeSyncFs, real); syncBuiltinESMExports(); }
});

for (const mode of ['id', 'generation', 'target', 'exit', 'cancel', 'deadline']) test(`historical worker transport ${mode} rejects stale results and reaps every owned thread`, { timeout: 5000 }, async t => {
  const { root } = await fixture(t), row = await marker(root);
  let source = await fs.readFile(new URL('./storage-tree-worker.mjs', import.meta.url), 'utf8');
  if (['id', 'generation', 'target'].includes(mode)) {
    // The message binds all three fields; change only the result message, never its job.
    const message = 'parentPort.postMessage({ id: job.id, generation: job.generation, target: job.target, result });';
    const changed = message.replace(`${mode}: job.${mode}`, `${mode}: ${mode === 'target' ? "job.target + '-stale'" : `job.${mode} + 1`}`);
    assert.notEqual(changed, message); source = source.replace(message, changed);
  }
  if (mode === 'exit') source = source.replace('const result = measureHistorical(job, workerData.control);', 'process.exit(9);');
  if (['cancel', 'deadline'].includes(mode)) source = source.replace('new SharedArrayBuffer(16)', 'new SharedArrayBuffer(32)').replace(
    "const call = (name, ...args) => { check(); return fs[name](...args); };",
    "const call = (name, ...args) => { check(); const probe = new Int32Array(control, 16, 3); Atomics.add(probe, 2, 1); Atomics.store(probe, 0, 1); Atomics.notify(probe, 0); Atomics.wait(probe, 1, 0); check(); return fs[name](...args); };",
  );
  const file = path.join(root, `worker-${mode}.mjs`); await fs.writeFile(file, source);
  const { HistoricalTrees: InjectedPool } = await import(pathToFileURL(file));
  const pool = new InjectedPool(root); let published = false;
  try {
    const pending = pool.measure({ target: row.dir, first: false });
    pending.then(() => { published = true; }, () => {});
    const rejected = assert.rejects(pending, ['cancel', 'deadline'].includes(mode) ? { code: 'STORAGE_SHUTDOWN_TIMEOUT' } : mode === 'exit' ? /exited before settlement/ : /result identity changed/);
    if (['cancel', 'deadline'].includes(mode)) {
      const probe = new Int32Array(pool.control, 16, 3);
      const entered = Atomics.waitAsync(probe, 0, 0); if (entered.async) await entered.value;
      assert.equal(Atomics.load(probe, 0), 1);
      if (mode === 'cancel') await pool.close();
      else { pool.setDeadline(performance.now() - 1); Atomics.store(probe, 1, 1); Atomics.notify(probe, 1); }
      await rejected;
      assert.equal(Atomics.load(probe, 2), 1, 'no next syscall may start after cancellation or deadline');
    } else await rejected;
    assert.equal(published, false);
  } finally { await pool.close(); }
  assert.ok(pool.slots.every(slot => slot.exited));
  await assert.rejects(pool.measure({ target: row.dir, first: false }), { code: 'STORAGE_SHUTDOWN_TIMEOUT' });
  console.log(JSON.stringify({ historical_worker_transport: mode, threads: pool.slots.length, reaped: true, publication: false }));
});

for (const historicalWidth of [4, 2]) test(`historical worker batches drain around active IPC in both passes at width ${historicalWidth} with global FS at most four`, async t => {
  const { root, storage } = await monitorFixture(t), rows = [];
  for (let index = 0; index < 17; index++) {
    const row = await marker(root); rows.push(row);
    await fs.mkdir(path.join(row.dir, 'nested/deep'), { recursive: true });
    await fs.writeFile(path.join(row.dir, 'nested/deep/data'), 'payload');
    await fs.symlink('unqualified-cookie', path.join(row.dir, 'SingletonCookie'));
  }
  const ordinary = await storage.report({ legacy: false }), activeRow = rows[8], pool = new HistoricalTrees(root);
  const real = Object.fromEntries(['realpath', 'lstat', 'readdir', 'readFile', 'readlink', 'statfs'].map(name => [name, nativeFs[name]]));
  const measure = pool.measure.bind(pool), events = { first: [], second: [] };
  let phase = 'first', jobs = 0, requests = 0, maximum = 0, maximumHistorical = 0, observed = 0;
  const account = () => { maximum = Math.max(maximum, jobs + requests); assert.ok(jobs + requests <= 4); };
  pool.measure = async (...args) => {
    events[phase].push(path.basename(args[0].target)); jobs++; maximumHistorical = Math.max(maximumHistorical, jobs); account();
    try { return await measure(...args); } finally { jobs--; }
  };
  for (const name of Object.keys(real)) nativeFs[name] = async (...args) => {
    if (name === 'statfs') { assert.equal(jobs, 0); phase = 'second'; }
    requests++; account();
    try {
      const value = await real[name](...args);
      return name === 'readdir' && args[0] === path.join(root, '.artifacts/runs') ? value.sort((a, b) => rows.findIndex(row => row.id === a) - rows.findIndex(row => row.id === b)) : value;
    } finally { requests--; }
  };
  syncBuiltinESMExports();
  let report;
  try {
    report = await storage.monitorAccounting({ runId: activeRow.id, externalBytes: 123, observe: async target => {
      assert.ok(target.startsWith(activeRow.dir + path.sep)); assert.equal(jobs, 0); assert.equal(requests, 0);
      events[phase].push('IPC-start'); observed++;
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(jobs, 0); assert.equal(requests, 0); events[phase].push('IPC-end'); return null;
    } }, () => {}, pool, historicalWidth);
  } finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); await pool.close(); }
  const expected = [...rows.slice(0, 8).map(row => row.id), 'IPC-start', 'IPC-end', ...rows.slice(9).map(row => row.id)];
  assert.deepEqual(events, { first: expected, second: expected });
  assert.equal(maximum, 4); assert.equal(maximumHistorical, historicalWidth);
  assert.equal(observed, 2); assert.equal(jobs, 0); assert.equal(requests, 0);
  assert.ok(pool.slots.every(slot => slot.exited)); assert.equal(pool.slots.length, historicalWidth);
  assert.equal(report.managedLogicalBytes, ordinary.managedLogicalBytes + 123);
  for (const row of report.runs) assert.equal(row.bytes, ordinary.runs.find(other => other.id === row.id).bytes + (row.id === activeRow.id ? 123 : 0));
  assert.deepEqual(report.managedUnsafeDiagnostics.entries.map(entry => entry.path), rows.slice(0, 16).map(row => `.artifacts/runs/${row.id}/SingletonCookie`));
  console.log(JSON.stringify({ historical_workers: 'IPC-both-passes', maximum_conservative_fs: maximum, maximum_historical: maximumHistorical, observed, threads_reaped: pool.slots.length, events }));
});

test('headed wrapper uses two historical jobs while active and retains four for strict finalization', { timeout: 5000 }, async t => {
  const { root, storage } = await monitorFixture(t, { shutdownGraceMs: 2000, pollIntervalMs: 50 });
  for (let index = 0; index < 18; index++) await marker(root);
  await fs.mkdir(path.join(root, 'tools/qa'), { recursive: true });
  await fs.writeFile(path.join(root, 'tools/qa/run.mjs'), 'setTimeout(() => {}, 700);');
  // Browser-free transport stub has no exemption authority: every observe returns null.
  await fs.writeFile(path.join(root, 'tools/qa/owned-chrome-ipc.mjs'), `export class OwnedChromeIpc {
    constructor({runId}) { this.runId=runId; this.externalBytes=0; this.receipt={cleanup:{complete:true,processes_complete:true}}; }
    async observe() { return null; } async cleanupMember() { return null; }
    pulse() {} cancel() {} accounting() {} async persist() {}
    async cleanup(deadline,verify) { await verify(); return true; }
  }`);
  const { HistoricalTrees: Pool } = await import(pathToFileURL(path.join(root, 'storage-tree-worker.mjs')));
  const measure = Pool.prototype.measure, setDeadline = Pool.prototype.setDeadline;
  let phase = 'active', inFlight = 0;
  const maximum = { active: 0, final: 0 }, jobs = { active: 0, final: 0 };
  Pool.prototype.setDeadline = function (...args) { phase = 'final'; return setDeadline.apply(this, args); };
  Pool.prototype.measure = async function (...args) {
    const atDispatch = phase; jobs[atDispatch]++; inFlight++;
    maximum[atDispatch] = Math.max(maximum[atDispatch], inFlight);
    try { return await measure.apply(this, args); } finally { inFlight--; }
  };
  let result;
  try { result = await storage.run([process.execPath, 'tools/qa/run.mjs', 'browser', '--evidence', 'probe'], { category: 'manual', env: {} }); }
  finally { Pool.prototype.measure = measure; Pool.prototype.setDeadline = setDeadline; }
  assert.equal(maximum.active, 2); assert.equal(maximum.final, 4); assert.equal(inFlight, 0);
  assert.ok(jobs.active >= 36); assert.ok(jobs.final >= 36);
  assert.equal(result.exitCode, 0); assert.equal(result.marker.shutdownFinalization.complete, true);
  assert.deepEqual(result.marker.historicalWorkers, { started: 4, exited: 4, pending_jobs: 0, complete: true });
  assert.equal(result.marker.runtimeCleanup.runtime_removed, true);
  console.log(JSON.stringify({ historical_wrapper_width: maximum, jobs, workers: result.marker.historicalWorkers, shutdown: result.marker.shutdownFinalization, browser_run: false }));
});

for (const historicalWidth of [4, 2]) for (const pass of ['first', 'second']) test(`historical worker ${pass} pass settles out-of-order failures before propagating the original-order error at width ${historicalWidth}`, { timeout: 5000 }, async t => {
  const { root, storage } = await monitorFixture(t), rows = [];
  for (let index = 0; index < 17; index++) rows.push(await marker(root));
  let source = await fs.readFile(new URL('./storage-tree-worker.mjs', import.meta.url), 'utf8');
  source = source.replace('new SharedArrayBuffer(16)', 'new SharedArrayBuffer(32)').replace(
    'check(); return fs[name](...args);',
    `check(); if (job.first === ${pass === 'first'} && name === 'lstatSync') {
      const probe = new Int32Array(control, 16, 3), paths = ${JSON.stringify(rows.slice(0, 4).map(row => path.join(row.dir, 'data')))}, index = paths.indexOf(args[0]);
      if (index === 0) { while (Atomics.load(probe, 0) === 0) Atomics.wait(probe, 0, 0); throw Object.assign(new Error('first-original-error'), {code:'EPERM'}); }
      if (index === 1) { Atomics.store(probe, 0, 1); Atomics.notify(probe, 0); throw Object.assign(new Error('later-completes-first'), {code:'EIO'}); }
      if (index >= 2) Atomics.add(probe, index - 1, 1);
    } return fs[name](...args);`,
  );
  const file = path.join(root, 'ordered-worker.mjs'); await fs.writeFile(file, source);
  const { HistoricalTrees: OrderedPool } = await import(pathToFileURL(file));
  const pool = new OrderedPool(root), realReaddir = nativeFs.readdir;
  nativeFs.readdir = async (directory, ...args) => {
    const names = await realReaddir(directory, ...args);
    return directory === path.join(root, '.artifacts/runs') ? names.sort((a, b) => rows.findIndex(row => row.id === a) - rows.findIndex(row => row.id === b)) : names;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(storage.monitorAccounting(null, () => {}, pool, historicalWidth), { code: 'EPERM', message: 'first-original-error' });
    assert.deepEqual([...new Int32Array(pool.control, 16, 3)], historicalWidth === 4 ? [1, 1, 1] : [1, 0, 0]);
    const earlierPass = pass === 'first' ? 0 : 17;
    assert.ok(pool.sequence >= earlierPass + historicalWidth && pool.sequence <= earlierPass + 17);
    assert.ok(pool.slots.every(slot => slot.pending === null));
  } finally { nativeFs.readdir = realReaddir; syncBuiltinESMExports(); await pool.close(); }
  assert.ok(pool.slots.every(slot => slot.exited));
});

test('historical worker native filesystem errors preserve code, syscall, errno and exact path', async t => {
  const { root } = await fixture(t), row = await marker(root), pool = new HistoricalTrees(root);
  const target = path.join(path.dirname(row.dir), 'missing-run');
  try {
    await assert.rejects(pool.measure({ target, first: true }), error => {
      assert.equal(error.code, 'ENOENT'); assert.equal(error.syscall, 'lstat'); assert.equal(error.path, target);
      assert.equal(typeof error.errno, 'number'); return true;
    });
  } finally { await pool.close(); }
  assert.ok(pool.slots.every(slot => slot.exited));
});

for (const historicalWidth of [4, 2]) for (const pass of ['first', 'second']) test(`historical worker ${pass} refill stops on a known error, drains pending work and preserves the earlier error at width ${historicalWidth}`, { timeout: 5000 }, async t => {
  const { root, storage } = await monitorFixture(t), rows = [];
  for (let index = 0; index < 17; index++) rows.push(await marker(root));
  await fs.symlink('qualified-cookie', path.join(rows[8].dir, 'SingletonCookie'));
  const pool = new HistoricalTrees(root), measure = pool.measure.bind(pool), realReaddir = nativeFs.readdir;
  const earlier = new Error('earlier pending failure'), later = new Error('later refill failure');
  let release, failed = false, settled = 0, observed = 0, published = false;
  const gate = new Promise(resolve => { release = resolve; });
  nativeFs.readdir = async (directory, ...args) => {
    const names = await realReaddir(directory, ...args);
    return directory === path.join(root, '.artifacts/runs') ? names.sort((a, b) => rows.findIndex(row => row.id === a) - rows.findIndex(row => row.id === b)) : names;
  };
  syncBuiltinESMExports();
  pool.measure = async (request, authorize) => {
    if (request.first !== (pass === 'first')) return await measure(request, authorize);
    authorize(); pool.sequence++;
    const position = rows.findIndex(row => row.dir === request.target);
    try {
      if (position === historicalWidth + 1) { failed = true; throw later; }
      if (position === 0 || position > 1 && position < historicalWidth) {
        await gate;
        if (position === 0) throw earlier;
      }
      return { row: { bytes: 0, unsafe: false }, diagnostics: { entries: [], truncated: false, saturated: false } };
    } finally { settled++; }
  };
  const pending = storage.monitorAccounting({ runId: rows[8].id, externalBytes: 0, observe: async () => { observed++; return 0; } }, () => {}, pool, historicalWidth);
  pending.then(() => { published = true; }, () => {});
  const rejected = assert.rejects(pending, error => error === earlier);
  try {
    for (let attempts = 0; !failed && attempts < 100; attempts++) await delay(5);
    assert.equal(failed, true, 'successful historical jobs must refill while the earliest job remains pending');
    await delay(10);
    const dispatched = pool.sequence, previousPass = pass === 'first' ? 0 : 16;
    assert.equal(dispatched, previousPass + historicalWidth + 2);
    assert.equal(observed, pass === 'first' ? 0 : 1);
    release(); await rejected;
    assert.equal(pool.sequence, dispatched, 'a known failure forbids further dispatch even as pending work settles');
    assert.equal(settled, historicalWidth + 2, 'every dispatched operation settles before propagating the original-order error');
    assert.equal(observed, pass === 'first' ? 0 : 1, 'failed historical work cannot cross the active IPC barrier');
    assert.equal(published, false);
  } finally {
    release(); await rejected; nativeFs.readdir = realReaddir; syncBuiltinESMExports(); await pool.close();
  }
});

for (const historicalWidth of [4, 2]) for (const pass of ['first', 'second']) for (const side of ['before', 'after']) test(`historical worker ${pass} pass cancellation ${side} IPC drains its batch and prevents later dispatch and publication at width ${historicalWidth}`, { timeout: 5000 }, async t => {
  const { root, storage } = await monitorFixture(t), rows = [];
  for (let index = 0; index < 17; index++) rows.push(await marker(root));
  await fs.symlink('qualified-cookie', path.join(rows[8].dir, 'SingletonCookie'));
  const block = path.join(rows[side === 'before' ? 0 : 9].dir, 'data');
  let source = await fs.readFile(new URL('./storage-tree-worker.mjs', import.meta.url), 'utf8');
  source = source.replace('new SharedArrayBuffer(16)', 'new SharedArrayBuffer(32)').replace('check(); return fs[name](...args);',
    `check(); if (job.first === ${pass === 'first'} && name === 'lstatSync' && args[0] === ${JSON.stringify(block)}) {
      const probe = new Int32Array(control, 16, 1); Atomics.store(probe, 0, 1); Atomics.notify(probe, 0); Atomics.wait(probe, 0, 1); check();
    } return fs[name](...args);`);
  const file = path.join(root, 'cancel-worker.mjs'); await fs.writeFile(file, source);
  const { HistoricalTrees: CancelPool } = await import(pathToFileURL(file));
  const pool = new CancelPool(root), real = Object.fromEntries(['realpath', 'lstat', 'readdir', 'readFile', 'readlink', 'statfs'].map(name => [name, nativeFs[name]]));
  let revoked = false, observed = 0, lateFs = 0, published = false;
  for (const name of Object.keys(real)) nativeFs[name] = async (...args) => {
    if (revoked) lateFs++;
    if (name === 'statfs') observed = 0;
    const value = await real[name](...args);
    return name === 'readdir' && args[0] === path.join(root, '.artifacts/runs') ? value.sort((a, b) => rows.findIndex(row => row.id === a) - rows.findIndex(row => row.id === b)) : value;
  };
  syncBuiltinESMExports();
  const failure = Object.assign(new Error('worker batch authorizer revoked'), { code: 'STORAGE_SHUTDOWN_TIMEOUT' });
  try {
    const pending = storage.monitorAccounting({runId:rows[8].id, externalBytes:0, observe:async()=>{observed++;return 0;}}, () => { if (revoked) throw failure; }, pool, historicalWidth);
    pending.then(() => { published = true; }, () => {});
    const rejected = assert.rejects(pending, error => error === failure);
    const probe = new Int32Array(pool.control, 16, 1), entered = Atomics.waitAsync(probe, 0, 0); if (entered.async) await entered.value;
    assert.equal(Atomics.load(probe, 0), 1); assert.equal(observed, side === 'before' ? 0 : 1);
    const earlierSegments = (pass === 'first' ? 0 : 16) + (side === 'before' ? 0 : 8), dispatched = pool.sequence;
    assert.ok(dispatched >= earlierSegments + historicalWidth && dispatched <= earlierSegments + 8);
    revoked = true; await pool.close(); await rejected;
    assert.equal(pool.sequence, dispatched); assert.equal(lateFs, 0); assert.equal(published, false);
    assert.equal(observed, side === 'before' ? 0 : 1); assert.ok(pool.slots.every(slot => slot.exited && slot.pending === null));
    console.log(JSON.stringify({historical_worker_cancellation:pass+'-'+side,historical_width:historicalWidth,dispatched,late_fs:lateFs,publication:published,reaped:pool.slots.length}));
  } finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); await pool.close(); }
});

test('sibling lstat batches settle before serial mixed-tree traversal with at most four requests', async (t) => {
  const { root, storage } = await fixture(t);
  const target = path.join(root, '.artifacts'), outside = path.join(root, 'outside');
  await fs.mkdir(path.join(target, 'a/inner'), { recursive: true });
  await fs.mkdir(path.join(target, 'b-empty')); await fs.mkdir(outside);
  await fs.writeFile(path.join(target, 'a/three'), Buffer.alloc(3));
  await fs.writeFile(path.join(target, 'a/inner/nine'), Buffer.alloc(9));
  await fs.writeFile(path.join(target, 'regular'), Buffer.alloc(7));
  await fs.writeFile(path.join(outside, 'must-not-read'), Buffer.alloc(1000));
  await fs.symlink(outside, path.join(target, 'a/inner/link'));
  await fs.symlink(outside, path.join(target, 'link'));
  await promisify(execFile)('/usr/bin/mkfifo', [path.join(target, 'fifo')]);
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path.join(target, 'socket'), resolve); });
  const real = { lstat: nativeFs.lstat, readdir: nativeFs.readdir };
  let active = 0, maximum = 0, outsideReads = 0;
  nativeFs.lstat = async (file, ...args) => {
    active++; maximum = Math.max(maximum, active);
    if (file.startsWith(outside + path.sep)) outsideReads++;
    try { const stat = await real.lstat(file, ...args); await new Promise(resolve => setImmediate(resolve)); return stat; }
    finally { active--; }
  };
  nativeFs.readdir = async (directory, ...args) => {
    assert.equal(active, 0, 'every sibling request must settle before directory descent');
    return (await real.readdir(directory, ...args)).sort();
  };
  syncBuiltinESMExports();
  let report;
  try { report = await storage.report({ legacy: false }); }
  finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); await new Promise(resolve => server.close(resolve)); }
  assert.equal(maximum, 4); assert.equal(active, 0); assert.equal(outsideReads, 0);
  assert.equal(report.managedLogicalBytes, 19); assert.equal(report.managedUnsafe, true);
  assert.deepEqual(report.managedUnsafeDiagnostics.entries.map(entry => [entry.path, entry.type]), [
    ['.artifacts/a/inner/link', 'symlink'], ['.artifacts/fifo', 'fifo'], ['.artifacts/link', 'symlink'], ['.artifacts/socket', 'socket'],
  ]);
  console.log(JSON.stringify({ sibling_lstat: 'mixed', maximum, bytes: report.managedLogicalBytes, diagnostics: report.managedUnsafeDiagnostics.entries.map(entry => entry.path) }));
});

for (const mode of ['symlink', 'growth', 'stale-error', 'new-error']) test(`sibling lstat discards prefetched ${mode} observations after directory recursion`, async (t) => {
  const { root } = await fixture(t);
  const target = path.join(root, 'watched'), first = path.join(target, 'a-directory'), later = path.join(target, 'b-file');
  await fs.mkdir(first, { recursive: true }); await fs.writeFile(path.join(first, 'leaf'), Buffer.alloc(3));
  await fs.writeFile(later, '1');
  const real = { lstat: nativeFs.lstat, readdir: nativeFs.readdir };
  const staleError = Object.assign(new Error('speculative EIO'), { code: 'EIO' }), freshError = Object.assign(new Error('fresh EPERM'), { code: 'EPERM' });
  let entered, release, reads = 0, changed = false, paused = false;
  const inside = new Promise(resolve => { entered = resolve; }), barrier = new Promise(resolve => { release = resolve; });
  nativeFs.lstat = async (file, ...args) => {
    if (file === later) { reads++; if (mode === 'stale-error' && reads === 1) throw staleError; if (mode === 'new-error' && changed) throw freshError; }
    return await real.lstat(file, ...args);
  };
  nativeFs.readdir = async (directory, ...args) => {
    if (directory === first && !paused) { paused = true; entered(); await barrier; }
    return (await real.readdir(directory, ...args)).sort();
  };
  syncBuiltinESMExports();
  let result;
  try {
    const pending = treeSize(target);
    const settled = mode === 'new-error' ? assert.rejects(pending, error => error === freshError) : pending;
    await inside;
    assert.equal(reads, 1, 'the later sibling must have been speculatively observed before recursion');
    if (mode === 'symlink') { await fs.unlink(later); await fs.symlink('never-follow-this-target', later); }
    if (mode === 'growth') await fs.writeFile(later, Buffer.alloc(8192));
    changed = true; release(); result = await settled;
    if (mode !== 'new-error') assert.deepEqual(result, { bytes: mode === 'growth' ? 8195 : mode === 'symlink' ? 3 : 4, unsafe: mode === 'symlink' });
    assert.equal(reads, 2, 'a recursive await must discard old stats and old errors');
  } finally { release(); Object.assign(nativeFs, real); syncBuiltinESMExports(); }
  console.log(JSON.stringify({ sibling_lstat: mode, rechecks: reads }));
});

for (const code of ['ENOENT', 'EPERM', 'EIO']) test(`sibling lstat settles out-of-order ${code} and later errors before rejecting in directory order`, async (t) => {
  const { root } = await fixture(t);
  const target = path.join(root, 'watched'); await fs.mkdir(target);
  for (const name of ['a', 'b', 'c', 'd']) await fs.writeFile(path.join(target, name), '1');
  const real = { lstat: nativeFs.lstat, readdir: nativeFs.readdir };
  const firstError = Object.assign(new Error('first sibling failed'), { code }), laterError = Object.assign(new Error('later sibling failed'), { code: 'EACCES' });
  let active = 0; const completed = [];
  nativeFs.readdir = async (...args) => (await real.readdir(...args)).sort();
  nativeFs.lstat = async (file, ...args) => {
    if (path.dirname(file) !== target) return await real.lstat(file, ...args);
    active++;
    try {
      const name = path.basename(file);
      if (name === 'a') { await new Promise(resolve => setImmediate(resolve)); throw firstError; }
      if (name === 'b') throw laterError;
      return await real.lstat(file, ...args);
    } finally { completed.push(path.basename(file)); active--; }
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(treeSize(target), error => error === (code === 'ENOENT' ? laterError : firstError));
    assert.equal(active, 0); assert.equal(completed.length, 4);
    assert.ok(completed.indexOf('b') < completed.indexOf('a'));
  } finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); }
});

test('tree measurement accepts a directory removed between lstat and readdir', async (t) => {
  const { root, storage } = await fixture(t);
  const artifacts = path.join(root, '.artifacts'), target = path.join(artifacts, 'traces/screencast');
  await fs.mkdir(target, { recursive: true });
  await fs.writeFile(path.join(target, 'frame'), 'transient');
  await fs.writeFile(path.join(artifacts, 'survivor'), 'keep');
  const readdir = nativeFs.readdir;
  let removals = 0;
  nativeFs.readdir = async (directory, ...args) => {
    if (directory === target) { removals += 1; await fs.rm(target, { recursive: true }); }
    return await readdir(directory, ...args);
  };
  syncBuiltinESMExports();
  try {
    const report = await storage.report({ legacy: false });
    assert.equal(removals, 1);
    assert.equal(report.managedLogicalBytes, 4);
    assert.equal(report.managedUnsafe, false);
  } finally { nativeFs.readdir = readdir; syncBuiltinESMExports(); }
});

for (const mode of ['unchanged', 'initially-absent', 'absent-after-read', 'symlink', 'directory', 'file', 'fifo', 'confirmation-EACCES', 'confirmation-EIO']) test(`tree measurement verifies directory identity after successful readdir for ${mode}`, async (t) => {
  const { root } = await fixture(t);
  const target = path.join(root, 'watched'), outside = path.join(root, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'must-not-traverse'), Buffer.alloc(987));
  if (mode !== 'initially-absent') {
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, 'original'), '1234567');
  }
  const real = { readdir: nativeFs.readdir, lstat: nativeFs.lstat };
  const failure = Object.assign(new Error('fixture confirmation failed'), { code: mode.slice('confirmation-'.length) });
  let names, childStats = 0;
  nativeFs.readdir = async (directory, ...args) => {
    if (directory !== target) return await real.readdir(directory, ...args);
    if (mode === 'symlink') { await fs.rename(target, target + '-retained'); await fs.symlink(outside, target); }
    names = await real.readdir(directory, ...args);
    if (['absent-after-read', 'directory', 'file', 'fifo'].includes(mode)) {
      await fs.rename(target, target + '-retained');
      if (mode === 'directory') await fs.mkdir(target);
      else if (mode === 'file') await fs.writeFile(target, 'replacement');
      else if (mode === 'fifo') await promisify(execFile)('/usr/bin/mkfifo', [target]);
    }
    return names;
  };
  nativeFs.lstat = async (file, ...args) => {
    if (file.startsWith(target + path.sep)) childStats += 1;
    if (file === target && names && mode.startsWith('confirmation-')) throw failure;
    return await real.lstat(file, ...args);
  };
  syncBuiltinESMExports();
  try {
    if (mode.startsWith('confirmation-')) await assert.rejects(treeSize(target), error => error === failure);
    else if (['symlink', 'directory', 'file', 'fifo'].includes(mode)) await assert.rejects(treeSize(target), /Storage directory changed during measurement/);
    else assert.deepEqual(await treeSize(target), { bytes: mode === 'unchanged' ? 7 : 0, unsafe: false });
    assert.equal(childStats, mode === 'unchanged' ? 1 : 0);
    if (mode === 'symlink') assert.deepEqual(names, ['must-not-traverse'], 'native readdir must succeed through the replacement symlink');
  } finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); }
});

for (const mode of ['unchanged', 'directory', 'file', 'dangling-symlink', 'directory-symlink', 'fifo', 'EACCES', 'EIO', 'ENOTDIR', 'confirmation-EACCES', 'confirmation-EIO']) test(`tree measurement propagates readdir failure for ${mode}`, async (t) => {
  const { root, storage } = await fixture(t);
  const target = path.join(root, '.artifacts/traces'), outside = path.join(root, 'outside');
  await fs.mkdir(target, { recursive: true });
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'private'), 'must not be traversed');
  const real = { readdir: nativeFs.readdir, lstat: nativeFs.lstat };
  const failure = Object.assign(new Error(`fixture readdir ${mode}`), { code: ['EACCES', 'EIO', 'ENOTDIR'].includes(mode) ? mode : 'ENOENT' });
  const confirmationFailure = Object.assign(new Error('fixture confirmation failed'), { code: mode.slice('confirmation-'.length) });
  let injected = false, outsideReads = 0;
  nativeFs.readdir = async (directory, ...args) => {
    if (directory === outside) outsideReads += 1;
    if (directory !== target) return await real.readdir(directory, ...args);
    assert.equal(injected, false, 'a failed scan must not retry traversal');
    injected = true;
    if (['directory', 'file', 'dangling-symlink', 'directory-symlink', 'fifo'].includes(mode)) {
      await fs.rename(target, target + '-retained');
      if (mode === 'directory') await fs.mkdir(target);
      else if (mode === 'file') await fs.writeFile(target, 'replacement');
      else if (mode.endsWith('symlink')) await fs.symlink(mode === 'directory-symlink' ? outside : path.join(outside, 'absent'), target);
      else assert.equal((await promisify(execFile)('/usr/bin/mkfifo', [target])).stderr, '');
    }
    throw failure;
  };
  nativeFs.lstat = async (file, ...args) => {
    if (file === target && injected && mode.startsWith('confirmation-')) throw confirmationFailure;
    return await real.lstat(file, ...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(storage.report({ legacy: false }), error => error === (mode.startsWith('confirmation-') ? confirmationFailure : failure));
    assert.equal(injected, true);
    assert.equal(outsideReads, 0);
  } finally { Object.assign(nativeFs, real); syncBuiltinESMExports(); }
});

for (const mode of ['symlink', 'growth', 'expired-batch']) test(`sibling lstat ${mode} preserves serial IPC observation and fresh authorization`, { timeout: 5000 }, async (t) => {
  const { root, storage } = await fixture(t, { maxRunBytes: 65536, pollIntervalMs: 60000, shutdownGraceMs: 200 });
  const helper = path.join(root, 'tools/qa/owned-chrome-ipc.mjs'), runner = path.join(root, 'tools/qa/run.mjs');
  await fs.mkdir(path.dirname(helper), { recursive: true });
  await fs.copyFile(new URL('../tools/qa/owned-chrome-ipc.mjs', import.meta.url), helper);
  await fs.writeFile(runner, `import fs from'node:fs';import path from'node:path';
    fs.symlinkSync('unqualified-link',path.join(process.env.TMPDIR,'a-link'));
    for(const name of ['b-file','c-file','d-file','e-file'])fs.writeFileSync(path.join(process.env.TMPDIR,name),name==='b-file'?'1':'');`);
  const { OwnedChromeIpc: FixtureIpc } = await import(pathToFileURL(helper));
  const observe = FixtureIpc.prototype.observe, real = { lstat: nativeFs.lstat, statfs: nativeFs.statfs };
  let entered, release, blocked = false, active = 0, maximum = 0, late = false, lateRequests = 0, later;
  const ready = new Promise(resolve => { entered = resolve; }), barrier = new Promise(resolve => { release = resolve; });
  const events = [], observed = [];
  nativeFs.lstat = async (file, ...args) => {
    if (late) lateRequests++;
    const stat = await real.lstat(file, ...args);
    if (path.basename(file) === 'b-file') {
      later = file; events.push(stat.isSymbolicLink() ? 'b-symlink' : `b-file:${stat.size}`);
      if (mode === 'expired-batch' && !blocked) { blocked = true; entered(); await barrier; }
    }
    return stat;
  };
  nativeFs.statfs = async (...args) => { if (late) lateRequests++; events.push('statfs'); return await real.statfs(...args); };
  FixtureIpc.prototype.observe = async function(target, stat) {
    active++; maximum = Math.max(maximum, active); observed.push(path.basename(target));
    try {
      if (path.basename(target) === 'a-link' && mode !== 'expired-batch' && !blocked) { blocked = true; entered(); await barrier; }
      return await observe.call(this, target, stat);
    } finally { events.push(`observe-done:${path.basename(target)}`); active--; }
  };
  syncBuiltinESMExports();
  let result;
  try {
    const pending = storage.run([process.execPath, runner, 'browser', '--evidence', 'probe'], { env: {} });
    await ready;
    assert.ok(events.includes('b-file:1'), 'the later ordinary file must be prefetched before IPC observation');
    if (mode === 'expired-batch') {
      result = await pending;
      assert.equal(result.terminalUnverified, true); assert.equal(result.exitCode, 1);
      assert.deepEqual(observed, []);
      late = true; release(); await new Promise(resolve => setImmediate(resolve)); late = false;
      assert.deepEqual(observed, []); assert.equal(lateRequests, 0);
    } else {
      if (mode === 'symlink') { await fs.unlink(later); await fs.symlink('second-unqualified-link', later); }
      else await fs.writeFile(later, Buffer.alloc(131072));
      release(); result = await pending;
      const finished = events.indexOf('observe-done:a-link'), fresh = events.indexOf(mode === 'symlink' ? 'b-symlink' : 'b-file:131072', finished);
      assert.ok(fresh > finished && fresh < events.indexOf('statfs', finished), 'fresh later metadata must be consumed before this report advances to its next stage');
      assert.equal(maximum, 1, 'IPC authority observers must remain serial');
      if (mode === 'symlink') assert.deepEqual(observed.slice(0, 2), ['a-link', 'b-file']);
      else assert.match(result.marker.reason, /Run logical byte limit exceeded/);
      assert.equal(result.marker.status, 'failed'); assert.equal(result.marker.exitCode, 0);
    }
  } finally { release(); FixtureIpc.prototype.observe = observe; Object.assign(nativeFs, real); syncBuiltinESMExports(); }
  if (mode === 'expired-batch') assert.equal(JSON.parse(await fs.readFile(path.join(result.directory, 'storage-run.json'))).status, 'running');
  console.log(JSON.stringify({ sibling_lstat: 'IPC-' + mode, maximum_observers: maximum, late_requests: lateRequests, observed, events }));
});

async function chromeIpcFixture(t, mode = 'normal') {
  const root = await temporaryRoot();
  let wrapper, foreign, foreignCreation;
  t.after(async () => {
    if (wrapper?.exitCode === null && wrapper.signalCode === null) { const closed = once(wrapper, 'close'); wrapper.kill('SIGTERM'); await closed; }
    const journalPath = path.join(root, 'actors.json');
    if (await exists(journalPath)) {
      const journal = JSON.parse(await fs.readFile(journalPath, 'utf8'));
      let absent = false;
      try { await promisify(execFile)('/bin/ps', ['-p', String(journal.pid), '-o', 'pid='], { timeout: 500, detached: true }); }
      catch (error) { if (error.code === 1) absent = true; else throw error; }
      assert.equal(absent, true, 'fixture actor must be absent before exact IPC teardown');
      const removals = [];
      if (await exists(journal.directory)) {
        const dir = await fs.lstat(journal.directory);
        assert.equal(dir.dev, journal.directory_identity.dev); assert.equal(dir.ino, journal.directory_identity.ino); assert.equal(dir.uid, journal.directory_identity.uid);
        const names = await fs.readdir(journal.directory);
        assert.ok(names.every(name => Object.hasOwn(journal.members, name)), 'unrecorded external fixture entries are preserved');
        for (const name of names) {
          const target = path.join(journal.directory, name), stat = await fs.lstat(target), pin = journal.members[name];
          assert.equal(stat.dev, pin.dev); assert.equal(stat.ino, pin.ino); assert.equal(stat.uid, pin.uid);
          assert.equal(stat.mode, pin.mode);
          if (pin.literal !== undefined) assert.equal(await fs.readlink(target), pin.literal);
          removals.push(target);
        }
        for (const target of removals) await fs.unlink(target);
        await fs.rmdir(journal.directory);
      }
      console.log(JSON.stringify({ ipc_fixture_teardown: mode, creation: journal, actor_absent: true, exact_fixture_unlinked: removals, external_absent: !await exists(journal.directory), authority: 'direct fixture creation journal and matching original inodes, not a production IPC lease' }));
    }
    if (foreign) {
      if (foreign.exitCode === null && foreign.signalCode === null) { const closed = once(foreign, 'close'); foreign.kill('SIGTERM'); await closed; }
      assert.equal(await exists(foreignCreation.directory), false);
      console.log(JSON.stringify({ ipc_foreign_fixture_teardown: mode, creation: foreignCreation, closed: true, external_absent: true, authority: 'exact directly spawned foreign-fixture ChildProcess handle' }));
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.mkdir(path.join(root, 'tools/qa'), { recursive: true });
  await fs.mkdir(path.join(root, 'node_modules/@playwright/test'), { recursive: true });
  let storageSource = await fs.readFile(new URL('./storage.mjs', import.meta.url), 'utf8');
  if (mode === 'free-space') storageSource = storageSource.replace('const filesystem = await fs.statfs(root);', "const filesystem = await fs.statfs(root); if (await statOrNull(path.join(root, 'space-depleted'))) filesystem.bavail = 0;");
  await fs.writeFile(path.join(root, 'scripts/storage.mjs'), storageSource);
  await fs.copyFile(new URL('./storage-tree-worker.mjs', import.meta.url), path.join(root, 'scripts/storage-tree-worker.mjs'));
  await fs.copyFile(new URL('../tools/qa/ownership.mjs', import.meta.url), path.join(root, 'tools/qa/ownership.mjs'));
  const policy = { ...base, pollIntervalMs: 250, shutdownGraceMs: 2000, minFreeBytes: mode === 'free-space' ? 1 : 0, maxRunBytes: mode === 'quota' ? 128 * 1024 : 2 * 1024 * 1024 };
  await fs.writeFile(path.join(root, 'storage-policy.json'), JSON.stringify(policy));
  const control = path.join(root, 'actors.json'), nonce = randomUUID();
  const bundleXml = await fs.readFile('/Applications/Google Chrome.app/Contents/Info.plist', 'utf8');
  let versionLiteral = bundleXml.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)[1] + ':1';
  const metadataModes = ['version-bundle', 'version-nested-bundle', 'version-malformed-bundle', 'version-overflow'];
  if (metadataModes.includes(mode)) {
    let xml = bundleXml;
    if (mode === 'version-bundle') xml = xml.replace('<string>com.google.Chrome</string>', '<string>com.foreign.Browser</string>');
    if (mode === 'version-nested-bundle') xml = xml.replace(/(<key>CFBundleIdentifier<\/key>\s*<string>com.google.Chrome<\/string>)/, '<key>Nested</key><dict>$1</dict>');
    if (mode === 'version-malformed-bundle') xml = xml.replace('</array>', '</dict>');
    if (mode === 'version-overflow') { const largeVersion = '1'.repeat(1002) + '.2.3.4'; xml = xml.replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+/, '$1' + largeVersion); versionLiteral = largeVersion + ':1'; }
    await fs.writeFile(path.join(root, 'Info.plist'), xml);
  }
  let psAdapter = `const fs=require('node:fs'),phase=process.argv[1],mode=${JSON.stringify(mode)};setTimeout(()=>require('node:child_process').execFile('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,lstart=,uid=,command='],(error,out)=>{if(fs.existsSync(${JSON.stringify(control)})){const actor=JSON.parse(fs.readFileSync(${JSON.stringify(control)},'utf8'));out=out.split('\\n').map(line=>{const m=line.trim().match(/^(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(\\S+\\s+\\S+\\s+\\d+\\s+\\S+\\s+\\d+)\\s+(\\d+)\\s+(.*)$/);if(!m||Number(m[1])!==actor.pid||m[4].startsWith('Z')||!m[7].includes(${JSON.stringify(nonce)}))return line;const fields=m.slice(1,7);if(mode==='wrong-ancestry')fields[1]='1';if(mode==='wrong-birth'&&phase==='enroll-after')fields[4]='Fri Nov 6 01:00:00 2000';return fields.join(' ')+' /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir='+actor.profile}).join('\\n')}process.stdout.write(out);process.exitCode=error?1:0}),phase==='enroll-before'?180:['late-watch','version-stale'].includes(mode)&&phase==='lease-watch'?550:0)`;
  const placeholderFixture = mode.startsWith('exit-placeholder-');
  const watchDiagnostic = mode.startsWith('watch-diagnostic-') || placeholderFixture;
  if (watchDiagnostic) psAdapter = psAdapter
    .replace("phase==='enroll-before'?180:['late-watch','version-stale'].includes(mode)&&phase==='lease-watch'?550:0", '0')
    .replace("const fields=m.slice(1,7);", `const fields=m.slice(1,7);if(phase==='lease-watch'){if(mode==='watch-diagnostic-absent')return '';if(mode==='watch-diagnostic-changed-zombie'){fields[3]='Z';fields[4]='Fri Nov 6 01:00:00 2000';return fields.join(' ')+' foreign-private-argument-canary';}if(mode==='watch-diagnostic-bad-prefix')return fields.join(' ')+' (Google Chrome) extra';if(mode==='watch-diagnostic-equal-zombie')fields[3]='Z';}`)
    .replace("}).join('\\n')", "}).filter(Boolean).join('\\n')");
  if (placeholderFixture) {
    psAdapter = psAdapter.replace(';setTimeout(', `;const countPath=${JSON.stringify(path.join(root, 'watch-count.json'))};const index=phase==='lease-watch'?(fs.existsSync(countPath)?JSON.parse(fs.readFileSync(countPath))+1:1):0;if(index)fs.writeFileSync(countPath,JSON.stringify(index));setTimeout(`)
      .replace('const fields=m.slice(1,7);', `const fields=m.slice(1,7);if(mode==='exit-placeholder-enrollment'||phase==='lease-watch'){if(mode==='exit-placeholder-absent'&&index===2)return '';if(mode==='exit-placeholder-zombie'&&index===2){fields[3]='Z';}else if(mode==='exit-placeholder-full-return'&&index===2){}else{if(mode==='exit-placeholder-parent')fields[1]='1';if(mode==='exit-placeholder-birth')fields[4]='Fri Nov 6 01:00:00 2000';if(mode==='exit-placeholder-group')fields[2]='1';return fields.join(' ')+(mode==='exit-placeholder-similar'?' (Google Chrome) extra':' (Google Chrome)');}}`);
  }
  if (placeholderFixture) psAdapter = psAdapter
    .replace("out=out.split('\\n').map", "const parent=out.split('\\n').map(line=>line.trim().match(/^(\\d+)\\s+(\\d+)/)).find(m=>m&&Number(m[1])===actor.pid)?.[2];out=out.split('\\n').map")
    .replace('if(!m||Number(m[1])!==actor.pid', `if(m&&phase==='lease-watch'&&Number(m[1])===Number(parent)){if(mode==='exit-placeholder-ancestor-missing')return '';if(mode==='exit-placeholder-ancestor-zombie')return [m[1],m[2],m[3],'Z',m[5],m[6],m[7]].join(' ');if(mode==='exit-placeholder-headed-command')return m.slice(1,7).join(' ')+' foreign-private-headed-canary';}if(!m||Number(m[1])!==actor.pid`);
  if (mode === 'exit-placeholder-final-residual') psAdapter = psAdapter
    .replace("return fields.join(' ')+(mode==='exit-placeholder-similar'?", `fs.writeFileSync(${JSON.stringify(path.join(root, 'pinned-browser-row'))},fields.join(' ')+' /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir='+actor.profile);return fields.join(' ')+(mode==='exit-placeholder-similar'?`)
    .replace('process.stdout.write(out);', `if(phase==='cleanup-absence')out+='\\n'+fs.readFileSync(${JSON.stringify(path.join(root, 'pinned-browser-row'))},'utf8');process.stdout.write(out);`);
  if (mode === 'version-stale') psAdapter = psAdapter
    .replace("phase==='enroll-before'?180:['late-watch','version-stale'].includes(mode)&&phase==='lease-watch'?550:0", '0')
    .replace('process.stdout.write(out);', `if(process.argv[2]==='hold-watch'){fs.writeFileSync(${JSON.stringify(path.join(root, 'version-stale-watch-ready.json'))},JSON.stringify({pid:process.pid,phase,observed_at:new Date().toISOString(),output_bytes:Buffer.byteLength(out)}));fs.watch(${JSON.stringify(root)},()=>{});return;}process.stdout.write(out);`);
  const lsofAdapter = mode === 'kernel-denied' ? "console.error('fixture permission denied');process.exitCode=1" : mode === 'kernel-missing' ? "const args=process.argv.slice(1);console.log('p'+args[args.indexOf('-p')+1]+'\\0f1\\0tunix\\0n->fixture\\0')" : `const args=process.argv.slice(1);setTimeout(()=>require('node:child_process').execFile('/usr/sbin/lsof',args,(error,out,err)=>{process.stdout.write(out);process.stderr.write(err);process.exitCode=error?1:0}),180)`;
  const source = await fs.readFile(new URL('../tools/qa/owned-chrome-ipc.mjs', import.meta.url), 'utf8');
  const spawnBoundary = "const child = spawn(command, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });";
  assert.equal(source.split(spawnBoundary).length, 2);
  let adapted = source.replace(spawnBoundary, `const child = spawn(command === '/bin/ps' || command === '/usr/sbin/lsof' ? process.execPath : command, command === '/bin/ps' ? ['-e', ${JSON.stringify(psAdapter)}, phase] : command === '/usr/sbin/lsof' ? ['-e', ${JSON.stringify(lsofAdapter)}, '--', ...args] : args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });`);
  if (mode.startsWith('version-scan-') || mode.startsWith('version-readlink-')) {
    adapted = 'let fixtureLinkRace = false, fixtureAbsenceChecks = null;\n' + adapted;
    if (mode === 'version-readlink-reappears') adapted = adapted.replace('async function statOrNull(target) {', `async function statOrNull(target) {
      if (fixtureAbsenceChecks !== null && path.basename(target) === VERSION_NAME && ++fixtureAbsenceChecks === 2) await fs.rename(${JSON.stringify(path.join(root, 'version-retained'))}, target);`);
    adapted = adapted.replace('const firstObserved = performance.now(), isVersion = path.basename(target) === VERSION_NAME;', `const firstObserved = performance.now(), isVersion = path.basename(target) === VERSION_NAME;
      if (isVersion && this.state === 'enrolled' && this.versionPin && !this.receipt.fixture_link_race) {
        this.receipt.fixture_link_race = { path: target, scanned: identity(stat), pinned: this.versionPin, state: this.state, generation: this.generation };
        if (${JSON.stringify(mode)}.startsWith('version-scan-')) { await fs.rename(target, ${JSON.stringify(path.join(root, 'version-retained'))}); if (${JSON.stringify(mode)} === 'version-scan-wrong-inode') stat.ino += 1; }
        else fixtureLinkRace = true;
      }`);
    adapted = adapted.replace('const literal = await fs.readlink(target);', `if (fixtureLinkRace && path.basename(target) === VERSION_NAME) {
      fixtureLinkRace = false;
      if (${JSON.stringify(mode)} !== 'version-readlink-survives') await fs.rename(target, ${JSON.stringify(path.join(root, 'version-retained'))});
      if (${JSON.stringify(mode)} === 'version-readlink-reappears') fixtureAbsenceChecks = 0;
      if (${JSON.stringify(mode)} === 'version-readlink-replaced') await fs.symlink(await fs.readlink(${JSON.stringify(path.join(root, 'version-retained'))}), target);
      throw Object.assign(new Error('deterministic enrolled-link read race'), { code: 'ENOENT' });
    }
    const literal = await fs.readlink(target);`);
  }
  if (watchDiagnostic) adapted = source.replace(spawnBoundary, `const child = spawn(command === '/bin/ps' ? process.execPath : command, command === '/bin/ps' ? ['-e', ${JSON.stringify(psAdapter)}, phase] : args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });`);
  if (mode === 'exit-placeholder-late-callback') adapted = adapted.replace("sample.error = failure?.code ?? null;", "sample.error = failure?.code ?? null; if (phase === 'lease-watch') this.cancel('fixture original reply crosses actual revoke');");
  if (mode === 'oversized-literal') adapted = adapted.replace('const literal = await fs.readlink(target);', "const literal = path.basename(target) === 'SingletonCookie' ? '9'.repeat(1025) : await fs.readlink(target);");
  if (mode === 'foreign-uid') adapted = adapted.replace('const pins = await components(directory), stat = await fs.lstat(directory);', 'const pins = await components(directory), stat = await fs.lstat(directory); stat.uid = 0;');
  if (mode === 'stale-commit') adapted = adapted.replace('await checkComponents(this.candidate.pins);\n    const current = await this.profileMembers(this.candidate.profile);', 'await new Promise(resolve => setTimeout(resolve, 550)); await checkComponents(this.candidate.pins);\n    const current = await this.profileMembers(this.candidate.profile);');
  if (metadataModes.includes(mode)) adapted = adapted.replace("path.join(path.dirname(CHROME), '..', 'Info.plist')", JSON.stringify(path.join(root, 'Info.plist')));
  if (mode === 'version-stale') {
    adapted = source.replace(spawnBoundary, `const hold = phase === 'lease-watch' && this.receipt.fixture_stale?.stage === 'read-held' && !this.fixtureHeldWatchPid;
      const child = spawn(command === '/bin/ps' ? process.execPath : command, command === '/bin/ps' ? ['-e', ${JSON.stringify(psAdapter)}, phase, ...(hold ? ['hold-watch'] : [])] : args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      if (hold) { this.fixtureHeldWatchPid = child.pid; this.receipt.fixture_stale.watch_pid = child.pid; }`);
    adapted = adapted.replace("this.state = 'enrolled'; clearTimeout(this.expiry); await this.persist();", "this.state = 'enrolled'; this.receipt.fixture_stale = { run_id: this.runId, generation: this.generation, stage: 'enrolled', profile: this.candidate.profile, profile_identity: this.candidate.profileIdentity }; clearTimeout(this.expiry); await this.persist();");
    adapted = adapted.replace('const checked = await link(target);', `if (!this.versionPin) {
      this.receipt.fixture_stale = { ...this.receipt.fixture_stale, stage: 'read-held', generation, entered_ms: performance.now(), current };
      await this.persist();
      await new Promise(resolve => { this.fixtureReadRelease = resolve; if (this.failure) resolve(); });
      this.receipt.fixture_stale.resumed = { failure: this.failure?.code, at_ms: performance.now(), generation: this.generation };
    }
    const checked = await link(target);
    if (this.fixtureReadRelease) { this.fixtureReadRelease = null; this.receipt.fixture_stale.checked = checked; await this.persist(); }`);
    adapted = adapted.replace('clearTimeout(this.expiry); this.wake?.(); this.active?.cancel();', 'clearTimeout(this.expiry); this.wake?.(); this.active?.cancel(); this.fixtureReadRelease?.();');
    adapted = adapted.replace('  cancel(reason) {', '  cancel(reason) { this.fixtureReadRelease?.();');
  }
  const revokeModes = ['version-revoke-known', 'version-revoke-missing', 'version-revoke-profile-absent', 'version-revoke-changed', 'version-revoke-profile', 'version-new-revoke', 'version-pending-revoke'];
  if (revokeModes.includes(mode)) adapted = adapted.replace('const literal = await fs.readlink(target);', `if (path.basename(target) === VERSION_NAME && await statOrNull(${JSON.stringify(path.join(root, 'version-delay-enabled'))}) && !await statOrNull(${JSON.stringify(path.join(root, 'version-read-pending'))})) { await fs.writeFile(${JSON.stringify(path.join(root, 'version-read-pending'))}, 'fixture'); await new Promise(resolve => setTimeout(resolve, 150)); } const literal = await fs.readlink(target);`);
  await fs.writeFile(path.join(root, 'tools/qa/owned-chrome-ipc.mjs'), adapted);
  await fs.writeFile(path.join(root, 'socket-actor.mjs'), `import fs from'node:fs';import net from'node:net';import os from'node:os';import path from'node:path';import{execFileSync}from'node:child_process';
const[profile,mode,nonce]=process.argv.slice(2),base=execFileSync('/usr/bin/getconf',['DARWIN_USER_TEMP_DIR'],{encoding:'utf8',timeout:500}).trim(),dir=fs.mkdtempSync(path.join(base,'com.google.Chrome.')),socket=path.join(dir,'SingletonSocket'),cookie='1827364512345';
fs.symlinkSync(cookie,path.join(dir,'SingletonCookie'));const server=net.createServer();
const meta=p=>{const s=fs.lstatSync(p);return{dev:s.dev,ino:s.ino,uid:s.uid,mode:s.mode,...(s.isSymbolicLink()?{literal:fs.readlinkSync(p)}:{})}};
const publish=()=>{const members={};for(const name of fs.readdirSync(dir))members[name]=meta(path.join(dir,name));console.log(JSON.stringify({pid:process.pid,profile,directory:dir,socket,nonce,directory_identity:meta(dir),members}));};
server.listen(socket,()=>{if(!['no-candidate-missing-proof','version-alone'].includes(mode)){fs.symlinkSync((mode==='bad-lock'?'foreign-host':os.hostname())+'-'+(mode==='wrong-pid'?process.pid+1:process.pid),path.join(profile,'SingletonLock'));const add=()=>{fs.symlinkSync(mode==='bad-cookie'?'invalid-cookie':mode==='wrong-cookie'?'999':cookie,path.join(profile,'SingletonCookie'));const target=mode==='foreign-copy'?JSON.parse(fs.readFileSync(path.join(process.cwd(),'foreign.json'),'utf8')).socket:socket;fs.symlinkSync(target,path.join(profile,'SingletonSocket'));};if(mode==='subset')setTimeout(add,550);else if(!['partial','version-first-partial'].includes(mode))add();}if(mode==='regular-endpoint'||mode==='symlink-endpoint'){fs.unlinkSync(socket);if(mode==='regular-endpoint')fs.writeFileSync(socket,'fixture');else fs.symlinkSync('/never-open-target',socket)}if(mode==='unknown-external')fs.writeFileSync(path.join(dir,'ExtraFixture'),'fixture');publish();});
process.on('SIGTERM',()=>{if(mode.startsWith('version-')||mode.startsWith('d2-'))process.exit(0);server.close(()=>{for(const name of ['SingletonLock','SingletonCookie','SingletonSocket'])try{fs.unlinkSync(path.join(profile,name))}catch(e){if(e.code!=='ENOENT')throw e}fs.unlinkSync(path.join(dir,'SingletonCookie'));fs.rmdirSync(dir);process.exit(0)})});`);
  await fs.writeFile(path.join(root, 'node_modules/@playwright/test/cli.js'), `const{spawn}=require('node:child_process');const path=require('node:path');const[runtime,mode,nonce]=process.argv.slice(4),fs=require('node:fs'),profile=fs.mkdtempSync(path.join(runtime,'qa-'));const realProfile=fs.mkdtempSync(path.join(profile,'playwright_chromiumdev_profile-'));
const child=spawn(process.execPath,[path.join(process.cwd(),'socket-actor.mjs'),realProfile,mode,nonce],{detached:true,stdio:['ignore','pipe','inherit']});child.stdout.on('data',data=>process.stdout.write(data));let ending=false;
process.on('SIGTERM',()=>{if(ending)return;ending=true;child.once('close',(code,signal)=>{console.log(JSON.stringify({closed_pid:child.pid,code,signal}));process.exit(0)});child.kill(['forced','regular-endpoint','symlink-endpoint','unknown-external','external-replacement','version-forced'].includes(mode)?'SIGKILL':'SIGTERM')});`);
  await fs.writeFile(path.join(root, 'tools/qa/run.mjs'), `import fs from'node:fs';import path from'node:path';import{spawn}from'node:child_process';import{managedStorageRun}from'./ownership.mjs';
const storage=managedStorageRun(process.cwd()),evidence=path.join(storage.evidence,'ipc-case'),mode=${JSON.stringify(mode)},nonce=${JSON.stringify(nonce)},versionLiteral=${JSON.stringify(versionLiteral)};fs.mkdirSync(evidence);let actor,ending=false,poll,versionStage=0,receiptWatcher;
const versionPath=()=>path.join(actor.profile,'RunningChromeVersion');const makeVersion=(value=versionLiteral)=>fs.symlinkSync(value,versionPath());
fs.writeFileSync(path.join(evidence,'.qa-owner.json'),JSON.stringify({pid:process.pid,token:nonce}));
const args=[path.join(process.cwd(),'node_modules/@playwright/test/cli.js'),'--headed','--workers=1',storage.runtime,mode,nonce],headed=spawn(process.execPath,args,{detached:true,stdio:['ignore','pipe','inherit']}),launch={pid:headed.pid,command:process.execPath,args,started_at:new Date().toISOString()};
fs.writeFileSync(path.join(evidence,'processes.json'),JSON.stringify([launch]));let buffer='';headed.stdout.on('data',data=>{buffer+=data;for(;;){const at=buffer.indexOf('\\n');if(at<0)break;const row=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);if(row.pid){actor=row;fs.writeFileSync(${JSON.stringify(control)},JSON.stringify(row));let setupComplete=false;try{if(mode==='version-setup-error')throw new Error('intentional version fixture setup error');if(mode==='version-first-no-cookie')fs.unlinkSync(path.join(actor.profile,'SingletonCookie'));if(mode==='version-first-no-socket')fs.unlinkSync(path.join(actor.profile,'SingletonSocket'));if(mode==='version-first-invalid-lock'){fs.unlinkSync(path.join(actor.profile,'SingletonLock'));fs.symlinkSync('foreign-123',path.join(actor.profile,'SingletonLock'))}if(mode==='version-overflow'){fs.unlinkSync(path.join(actor.profile,'SingletonSocket'));fs.symlinkSync('/'+'X'.repeat(983)+'/SingletonSocket',path.join(actor.profile,'SingletonSocket'))}if(['version-first','version-alone','version-first-partial','version-first-no-cookie','version-first-no-socket','version-first-invalid-lock','version-overflow'].includes(mode))makeVersion();fs.writeFileSync(path.join(evidence,'resources.json'),JSON.stringify({runtime:path.dirname(row.profile),storage_run_id:storage.id}));if(mode==='forged-phase')fs.writeFileSync(path.join(evidence,'processes.json'),JSON.stringify([{...launch,pid:row.pid}]));if(mode==='no-candidate-missing-proof')setTimeout(()=>void end(0),350);setupComplete=true;}finally{if(!setupComplete)void end(9)}}}});
async function end(code){if(ending)return;ending=true;clearInterval(poll);receiptWatcher?.close();headed.once('close',async()=>{if(mode==='version-revoked'){const until=performance.now()+500;let revoked=false;while(performance.now()<until){const receipt=JSON.parse(fs.readFileSync(path.join(storage.evidence,'owned-chrome-ipc.json'),'utf8'));if(receipt.state==='cleanup-only'){revoked=true;break}await new Promise(resolve=>setTimeout(resolve,10))}if(!revoked)process.exit(9);const before=JSON.parse(fs.readFileSync(path.join(storage.evidence,'owned-chrome-ipc.json'),'utf8'));if(before.run_id!==storage.id||before.state!=='cleanup-only'||before.lease?.revoked!==true||!before.browser_exit_observed_at)process.exit(9);makeVersion();const created=fs.lstatSync(versionPath());fs.writeFileSync(path.join(process.cwd(),'version-revoked-injection.json'),JSON.stringify({run_id:storage.id,precondition:before,created_at:new Date().toISOString(),created:{path:versionPath(),dev:created.dev,ino:created.ino,uid:created.uid,symlink:created.isSymbolicLink(),literal:fs.readlinkSync(versionPath())}}));}const stopped=[{pid:headed.pid,group:headed.pid,owned:true,terminated:true,state:'absent'},...(actor?[{pid:actor.pid,group:actor.pid,owned:true,terminated:true,state:'absent'}]:[])];fs.writeFileSync(path.join(evidence,'descendants.json'),JSON.stringify({complete:true,owner_pid:process.pid,storage_run_id:storage.id,evidence_root:evidence,stopped}));if(mode!=='no-candidate-missing-proof')fs.writeFileSync(path.join(evidence,'cleanup.json'),JSON.stringify({storage_run_id:mode==='wrong-run-proof'?'00000000-0000-4000-8000-000000000000':storage.id,storage_root:storage.directory,launcher_pid:process.pid,evidence_root:evidence,runtime_root:actor?path.dirname(actor.profile):storage.runtime,complete:true,processes_complete:true,runtime_cleanup_delegated:storage.ipcCleanupDelegated,runtime_removed:false,stopped:mode==='omitted-root'?[]:stopped}));process.exit(code)});headed.kill('SIGTERM')}
process.on('uncaughtException',error=>{console.error(error);void end(9)});process.on('SIGTERM',()=>void end(0));process.on('SIGINT',()=>void end(0));const deadline=setTimeout(()=>void end(7),8000);deadline.unref();let scheduled=false;
if(mode.startsWith('watch-diagnostic-')||mode.startsWith('exit-placeholder-')){const observe=()=>{let receipt;try{receipt=JSON.parse(fs.readFileSync(path.join(storage.evidence,'owned-chrome-ipc.json'),'utf8'))}catch(error){if(error.code==='ENOENT'||error instanceof SyntaxError)return;throw error}if(mode==='exit-placeholder-late-callback'&&receipt.state==='cleanup-only'&&receipt.lease?.revoked){fs.writeFileSync(path.join(process.cwd(),'watch-transition.json'),JSON.stringify(receipt));void end(0)}if(['exit-placeholder-final-absence','exit-placeholder-final-residual'].includes(mode)&&receipt.state==='exit-pending'){fs.writeFileSync(path.join(process.cwd(),'watch-transition.json'),JSON.stringify(receipt));void end(0)}if(receipt.state==='cleanup-only'&&receipt.browser_exit_observed_at){fs.writeFileSync(path.join(process.cwd(),'watch-transition.json'),JSON.stringify({run_id:storage.id,state:receipt.state,lease:receipt.lease,browser_exit_observed_at:receipt.browser_exit_observed_at}));void end(0)}};receiptWatcher=fs.watch(storage.evidence,(_event,name)=>{if(name==='owned-chrome-ipc.json')observe()});observe();}
poll=setInterval(()=>{let receipt;try{receipt=JSON.parse(fs.readFileSync(path.join(storage.evidence,'owned-chrome-ipc.json'),'utf8'))}catch(e){if(e.code==='ENOENT'||e instanceof SyntaxError)return;throw e}if(mode.startsWith('watch-diagnostic-')||mode.startsWith('exit-placeholder-'))return;if(mode==='version-stale'){if(actor&&!scheduled&&receipt.state==='enrolled'){const setup=receipt.fixture_stale,profile=fs.lstatSync(actor.profile);if(receipt.run_id!==storage.id||receipt.version_pin!==null||!setup||setup.stage!=='enrolled'||setup.run_id!==storage.id||receipt.lease?.browser.pid!==actor.pid||receipt.lease.kernel.pid!==actor.pid||receipt.lease.profile.ino!==profile.ino||setup.profile_identity.ino!==profile.ino)throw new Error('VERSION_STALE_SETUP');makeVersion();const created=fs.lstatSync(versionPath());fs.writeFileSync(path.join(process.cwd(),'version-stale-injection.json'),JSON.stringify({run_id:storage.id,generation:setup.generation,lease:receipt.lease,version_pin_before:receipt.version_pin,created:{path:versionPath(),dev:created.dev,ino:created.ino,literal:fs.readlinkSync(versionPath())}}));scheduled=true;}return;}if(['version-revoke-known','version-revoke-missing','version-revoke-profile-absent','version-revoke-changed','version-revoke-profile'].includes(mode)&&receipt.version_pin&&versionStage===0){versionStage=1;fs.writeFileSync(path.join(process.cwd(),'version-delay-enabled'),'fixture');}if(['version-revoke-known','version-revoke-missing','version-revoke-profile-absent','version-revoke-changed','version-revoke-profile','version-new-revoke','version-pending-revoke'].includes(mode)&&versionStage!==2&&fs.existsSync(path.join(process.cwd(),'version-read-pending'))){versionStage=2;if(mode==='version-revoke-missing')fs.unlinkSync(versionPath());if(mode==='version-revoke-profile-absent'){for(const name of ['SingletonLock','SingletonCookie','SingletonSocket','RunningChromeVersion'])fs.unlinkSync(path.join(actor.profile,name));fs.rmdirSync(actor.profile);}if(mode==='version-revoke-changed'){fs.renameSync(versionPath(),path.join(process.cwd(),'version-retained'));makeVersion('0.0.0.0:1')}if(mode==='version-revoke-profile'){fs.renameSync(actor.profile,actor.profile+'-retained');fs.mkdirSync(actor.profile,{mode:0o700});for(const name of ['SingletonLock','SingletonCookie','SingletonSocket','RunningChromeVersion'])fs.symlinkSync(fs.readlinkSync(path.join(actor.profile+'-retained',name)),path.join(actor.profile,name));}void end(0);}if(actor&&!scheduled&&mode.startsWith('version-')&&!['version-first','version-alone','version-first-partial','version-first-no-cookie','version-first-no-socket','version-first-invalid-lock','version-overflow'].includes(mode)&&receipt.state===(['version-pending','version-pending-revoke'].includes(mode)?'pending':'enrolled')){scheduled=true;if(['version-new-revoke','version-pending-revoke'].includes(mode)){versionStage=1;fs.writeFileSync(path.join(process.cwd(),'version-delay-enabled'),'fixture');}if(mode!=='version-revoked'){if(mode==='version-extra'){makeVersion();fs.symlinkSync(versionLiteral,path.join(actor.profile,'UnknownVersionMetadata'))}else if(mode==='version-type')fs.writeFileSync(versionPath(),versionLiteral);else if(mode==='version-foreign')fs.symlinkSync(versionLiteral,path.join(storage.runtime,'RunningChromeVersion'));else makeVersion(mode==='version-wrong'?'0.0.0.0:1':mode==='version-suffix'?versionLiteral.slice(0,-1)+'0':mode==='version-path'?'../'+versionLiteral:mode==='version-shape'?versionLiteral+' ':versionLiteral);}setTimeout(()=>void end(0),['version-replaced','version-reappear','version-absent','version-copied'].includes(mode)?1700:900)}if(receipt.version_pin&&versionStage===0&&['version-replaced','version-reappear','version-absent','version-copied'].includes(mode)){versionStage=1;if(mode==='version-copied'){const destination=fs.mkdtempSync(path.join(path.dirname(actor.profile),'playwright_chromiumdev_profile-'));for(const name of ['SingletonLock','SingletonCookie','SingletonSocket','RunningChromeVersion'])fs.symlinkSync(fs.readlinkSync(path.join(actor.profile,name)),path.join(destination,name));fs.writeFileSync(path.join(process.cwd(),'copied-profile.json'),JSON.stringify({destination}));}else if(mode==='version-replaced'){fs.renameSync(versionPath(),path.join(process.cwd(),'version-retained'));makeVersion()}else fs.renameSync(versionPath(),path.join(process.cwd(),'version-retained'));}if(mode==='version-reappear'&&versionStage===1&&receipt.version_absent===true){versionStage=2;fs.renameSync(path.join(process.cwd(),'version-retained'),versionPath());}if(actor&&!scheduled&&['outside-profile','evidence-link'].includes(mode)){scheduled=true;fs.symlinkSync('/never-follow-fixture',path.join(mode==='evidence-link'?evidence:storage.runtime,'SingletonCookie'));}if(receipt.state==='pending'&&!scheduled&&['quota','unsafe','exit-pending','free-space'].includes(mode)){scheduled=true;setTimeout(()=>{if(mode==='quota')fs.writeFileSync(path.join(evidence,'oversize'),Buffer.alloc(256*1024));else if(mode==='unsafe')fs.symlinkSync('/never-follow-fixture',path.join(storage.runtime,'unknown-link'));else if(mode==='free-space')fs.writeFileSync(path.join(process.cwd(),'space-depleted'),'fixture');else void end(0)},50)}if(receipt.state==='enrolled'&&!scheduled){scheduled=true;if(mode==='external-replacement'){const target=path.join(actor.directory,'SingletonCookie'),original=actor.members.SingletonCookie;fs.unlinkSync(target);fs.symlinkSync(original.literal,target);const stat=fs.lstatSync(target),replacement={dev:stat.dev,ino:stat.ino,uid:stat.uid,mode:stat.mode,literal:fs.readlinkSync(target)};actor.original_members={...actor.members};actor.members.SingletonCookie=replacement;fs.writeFileSync(path.join(process.cwd(),'actors.json'),JSON.stringify(actor));fs.writeFileSync(path.join(process.cwd(),'external-replacement.json'),JSON.stringify({target,original,replacement}));}else if(['copied-profile','profile-inode','copied-run'].includes(mode)){let destination;if(mode==='copied-run'){destination=path.join(process.cwd(),'.artifacts/runs','11111111-1111-4111-8111-111111111111/runtime/qa-copied/playwright_chromiumdev_profile-copy');fs.mkdirSync(destination,{recursive:true,mode:0o700})}else if(mode==='profile-inode'){fs.renameSync(actor.profile,actor.profile+'-retained');fs.mkdirSync(actor.profile,{mode:0o700});destination=actor.profile}else destination=fs.mkdtempSync(path.join(path.dirname(actor.profile),'playwright_chromiumdev_profile-'));const original=mode==='profile-inode'?actor.profile+'-retained':actor.profile;for(const name of ['SingletonLock','SingletonCookie','SingletonSocket'])fs.symlinkSync(fs.readlinkSync(path.join(original,name)),path.join(destination,name));fs.writeFileSync(path.join(process.cwd(),'copied-profile.json'),JSON.stringify({destination}));}else setTimeout(()=>void end(0),mode==='late-watch'?1500:350)}},20);`);
  if (mode.startsWith('d2-')) {
    const runner = path.join(root, 'tools/qa/run.mjs');
    const pollBoundary = "if(mode.startsWith('watch-diagnostic-')||mode.startsWith('exit-placeholder-'))return;";
    const runnerSource = await fs.readFile(runner, 'utf8');
    assert.equal(runnerSource.split(pollBoundary).length, 2);
    const journaledRunner = runnerSource
      .replace("if(row.pid){actor=row;", "if(row.closed_pid)fs.writeFileSync(path.join(process.cwd(),'d2-child-close.json'),JSON.stringify(row));if(row.pid){actor=row;")
      .replace("headed.once('close',async()=>{", "headed.once('close',async(code,signal)=>{fs.writeFileSync(path.join(process.cwd(),'d2-headed-close.json'),JSON.stringify({pid:headed.pid,code,signal}));");
    await fs.writeFile(runner, journaledRunner.replace(pollBoundary, `if(mode.startsWith('d2-')){
      if(mode==='d2-unowned'&&actor&&!scheduled&&receipt.state==='enrolled'){
        scheduled=true;const dir=path.join(storage.runtime,'unowned');fs.mkdirSync(dir);
        fs.symlinkSync(fs.readlinkSync(path.join(actor.profile,'SingletonLock')),path.join(dir,'SingletonLock'));
        fs.symlinkSync('/never-follow-d2-sentinel',path.join(dir,'preserve-link'));
      }
      if(fs.existsSync(path.join(process.cwd(),'d2-observation.json')))void end(0);
      return;
    }` + pollBoundary));
  }
  if (mode === 'foreign-copy') {
    const profile = path.join(root, 'foreign-profile'); await fs.mkdir(profile, { mode: 0o700 });
    foreign = spawn(process.execPath, [path.join(root, 'socket-actor.mjs'), profile, 'foreign', `foreign-${nonce}`], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let buffer = ''; foreign.stdout.on('data', chunk => { buffer += chunk; }); await waitFor(() => buffer.includes('\n'));
    foreignCreation = JSON.parse(buffer.split('\n')[0]); await fs.writeFile(path.join(root, 'foreign.json'), JSON.stringify(foreignCreation));
  }
  // The selected executable is modelled only at the OS census boundary; lsof and process liveness are real.
  const preloadArgs = [];
  if (mode.startsWith('version-cleanup-')) {
    const preload = path.join(root, 'cleanup-preload.mjs');
    await fs.writeFile(preload, `import fs from'node:fs/promises';import sync from'node:fs';import path from'node:path';import{createHash}from'node:crypto';import{syncBuiltinESMExports}from'node:module';import{OwnedChromeIpc}from'./tools/qa/owned-chrome-ipc.mjs';
      const mode=${JSON.stringify(mode)},root=${JSON.stringify(root)},native={lstat:fs.lstat,unlink:fs.unlink,rmdir:fs.rmdir,writeFile:fs.writeFile},cleanup=OwnedChromeIpc.prototype.cleanup;
      let armed=false,owner,deadline,target,hits=0,objects=new Set();const trace={deleted:[],directories:[],late_success:[]};
      const digest=file=>createHash('sha256').update(sync.readFileSync(file)).digest('hex');const save=()=>sync.writeFileSync(path.join(root,'cleanup-race.json'),JSON.stringify(trace));
      OwnedChromeIpc.prototype.cleanup=async function(until,verify){owner=this;deadline=until;let result;try{result=await cleanup.call(this,until,async()=>{await verify();armed=true;target=this.localPins()[0].path;objects=new Set([...this.localPins().map(p=>p.path),this.endpoint.socket.path,this.endpoint.cookie.path]);trace.verified_at=performance.now();trace.deadline=until;trace.proof_before=digest(path.join(this.qaEvidence,'cleanup.json'));save()});return result}finally{trace.result=result;trace.final_state=this.state;trace.cleanup=this.receipt.cleanup;trace.proof_after=digest(path.join(this.qaEvidence,'cleanup.json'));save()}};
      fs.lstat=async(file,...args)=>{const stat=await native.lstat(file,...args);if(armed&&file===target&&++hits===5&&mode!=='version-cleanup-normal'){trace.paused_at=performance.now();save();await new Promise(resolve=>{const release=()=>{if(mode==='version-cleanup-cancel')owner.cancel('fixture external revocation');trace.released_at=performance.now();if(mode==='version-cleanup-deadline'){const marker=JSON.parse(sync.readFileSync(path.join(owner.directory,'storage-run.json')));trace.wrapper_status_at_release=marker.status;trace.wrapper_runtime_at_release=marker.runtimeCleanup}save();resolve()};if(mode==='version-cleanup-deadline')setTimeout(release,Math.max(0,deadline-performance.now()+30));else setImmediate(release)})}return stat};
      fs.unlink=async(file,...args)=>{if(armed&&objects.has(file)){trace.deleted.push(file);save()}return await native.unlink(file,...args)};
      fs.rmdir=async(file,...args)=>{if(armed&&file===owner.endpoint.directory){trace.directories.push(file);save()}return await native.rmdir(file,...args)};
      fs.writeFile=async(file,value,...args)=>{if(armed&&String(file).includes('/owned-chrome-ipc.json.')&&JSON.parse(String(value)).cleanup?.complete===true&&performance.now()>=deadline){trace.late_success.push(file);save()}return await native.writeFile(file,value,...args)};syncBuiltinESMExports();`);
    preloadArgs.push('--import', preload);
  }
  if (mode.startsWith('d2-')) {
    const preload = path.join(root, 'd2-preload.mjs');
    // Inject filesystem transitions only in the copied fixture; the classifier and wrapper stay real.
    await fs.writeFile(preload, `import fs from'node:fs/promises';import sync from'node:fs';import path from'node:path';import{syncBuiltinESMExports}from'node:module';import{OwnedChromeIpc}from'./tools/qa/owned-chrome-ipc.mjs';
      const mode=${JSON.stringify(mode)},root=${JSON.stringify(root)},native={lstat:fs.lstat,readlink:fs.readlink},observe=OwnedChromeIpc.prototype.observe;
      const meta=s=>({dev:s.dev,ino:s.ino,uid:s.uid,mode:s.mode,type:s.isSymbolicLink()?'symlink':'other'});
      let active=null,trace=null;
      const retain=file=>{const saved=path.join(root,'d2-retained-'+path.basename(file));sync.renameSync(file,saved);trace.retained.push({path:saved,...meta(sync.lstatSync(saved)),literal:sync.readlinkSync(saved)});return saved};
      OwnedChromeIpc.prototype.observe=async function(target,stat){
        const name=mode==='d2-target-cookie'?'SingletonCookie':'SingletonLock';
        const eligible=mode==='d2-unowned'?target===path.join(this.runtime,'unowned/SingletonLock'):target===path.join(this.candidate?.profile??'',name);
        if(trace||!eligible||this.state!=='enrolled'||!this.lease||this.lease.revoked||performance.now()-this.lastFresh.started_ms>=500)return await observe.call(this,target,stat);
        const pin=this.candidate.members.get(path.basename(target));
        trace={mode,run_id:this.runId,state:this.state,generation:this.generation,lease_generation:this.lease.generation,lease_revoked:this.lease.revoked??false,
          age_ms:performance.now()-this.lastFresh.started_ms,scanned:{path:target,...meta(stat)},pin,profile:this.candidate.profile,profile_identity:this.candidate.profileIdentity,
          browser_pid:this.lease.browser.pid,kernel:this.lease.kernel,retained:[],events:[]};
        active={owner:this,target,member:path.join(this.candidate.profile,'SingletonCookie')};
        if(['d2-target-lock','d2-target-cookie','d2-unowned'].includes(mode)){active.member=target;retain(target);active.injected=true;trace.events.push('removed-before-profile-read')}
        try{return await observe.call(this,target,stat)}finally{
          trace.failure=this.failure?{code:this.failure.code,message:this.failure.message}:null;
          trace.finished_state=this.state;active=null;
          sync.writeFileSync(path.join(root,'d2-observation.json'),JSON.stringify(trace));
        }
      };
      fs.lstat=async(file,...args)=>{
        if(active&&!active.injected&&file===active.member&&mode!=='d2-unconfirmed'){
          active.injected=true;const saved=retain(file);trace.events.push('removed-during-sibling-read');
          if(mode==='d2-sibling'){retain(active.target);trace.events.push('scanned-lock-removed-after-link-read')}
          if(mode==='d2-replaced'){sync.symlinkSync(sync.readlinkSync(saved),file);trace.replacement={path:file,...meta(sync.lstatSync(file)),literal:sync.readlinkSync(file)}}
          if(mode==='d2-reappears'){
            try{await native.lstat(file,...args)}catch(error){
              if(error.code!=='ENOENT')throw error;
              trace.events.push('native-ENOENT');sync.renameSync(saved,file);trace.events.push('original-reappeared');throw error;
            }
            throw new Error('D2 fixture expected native absence');
          }
        }
        return await native.lstat(file,...args);
      };
      fs.readlink=async(file,...args)=>{
        if(active&&mode==='d2-unconfirmed'&&file===active.member&&!active.injected){active.injected=true;trace.surviving={path:file,...meta(await native.lstat(file)),literal:await native.readlink(file)};trace.events.push('readlink-ENOENT-without-confirmed-absence');throw Object.assign(new Error('fixture transient readlink ENOENT'),{code:'ENOENT'})}
        return await native.readlink(file,...args);
      };syncBuiltinESMExports();`);
    preloadArgs.push('--import', preload);
  }
  if (mode === 'normal') {
    const preload = path.join(root, 'postchild-preload.mjs');
    await fs.writeFile(preload, `import fs from'node:fs/promises';import sync from'node:fs';import cp from'node:child_process';import{syncBuiltinESMExports}from'node:module';import{OwnedChromeIpc}from'./tools/qa/owned-chrome-ipc.mjs';
      const events=[],save=()=>sync.writeFileSync(${JSON.stringify(path.join(root, 'postchild-trace.json'))},JSON.stringify(events)),real={spawn:cp.spawn,statfs:fs.statfs,rmdir:fs.rmdir,cleanup:OwnedChromeIpc.prototype.cleanup};let closed=false;
      cp.spawn=(...args)=>{const child=real.spawn(...args);if(args[2]?.env?.STEELFLOW_STORAGE_WITNESS_FD==='3')child.once('close',()=>{closed=true;events.push('close');save()});return child};
      fs.statfs=async(...args)=>{if(closed){events.push('report');save()}return await real.statfs(...args)};
      fs.rmdir=async(target,...args)=>{if(closed&&String(target).endsWith('/runtime')){events.push('runtime-removal');save()}return await real.rmdir(target,...args)};
      OwnedChromeIpc.prototype.cleanup=async function(...args){events.push('cleanup-start');save();const result=await real.cleanup.apply(this,args);events.push('cleanup-end');save();return result};syncBuiltinESMExports();`);
    preloadArgs.push('--import', preload);
  }
  const command = [process.execPath, ...preloadArgs, path.join(root, 'scripts/storage.mjs'), 'run', '--category', 'manual', '--', mode === 'wrong-executable' ? '/usr/bin/true' : process.execPath, 'tools/qa/run.mjs', 'browser', '--evidence', 'ipc-case'];
  wrapper = spawn(command[0], command.slice(1), { cwd: root, env: { ...process.env, ASSET_LOADER_EVIDENCE_ROOT: undefined, ASSET_PIPELINE_EVIDENCE_ROOT: undefined }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  wrapper.stdout.on('data', data => { stdout += data; }); wrapper.stderr.on('data', data => { stderr += data; });
  const completed = once(wrapper, 'close');
  await waitFor(async () => (await fs.readdir(path.join(root, '.artifacts/runs')).catch(error => { if (error.code === 'ENOENT') return []; throw error; })).length > 0);
  const [id] = await fs.readdir(path.join(root, '.artifacts/runs')), directory = path.join(root, '.artifacts/runs', id);
  await waitFor(async () => await exists(path.join(directory, 'evidence/owned-chrome-ipc.json')) || wrapper.exitCode !== null);
  let strict;
  if (wrapper.exitCode === null) strict = await (await createStorage(root, policy)).report({ legacy: false });
  if (mode === 'interrupt' && wrapper.exitCode === null) wrapper.kill('SIGTERM');
  const [code, signal] = await completed;
  const marker = JSON.parse(await fs.readFile(path.join(directory, 'storage-run.json'), 'utf8'));
  const receiptPath = path.join(directory, 'evidence/owned-chrome-ipc.json');
  const receipt = await exists(receiptPath) ? JSON.parse(await fs.readFile(receiptPath, 'utf8')) : null;
  const foreignSurvived = foreign ? foreign.exitCode === null && foreign.signalCode === null : null;
  if (foreign) { const stat = await fs.lstat(foreignCreation.socket); assert.equal(stat.ino, foreignCreation.members.SingletonSocket.ino); }
  const handshake = mode === 'version-stale' ? { injection: await exists(path.join(root, 'version-stale-injection.json')) ? JSON.parse(await fs.readFile(path.join(root, 'version-stale-injection.json'), 'utf8')) : null, watch_ready: await exists(path.join(root, 'version-stale-watch-ready.json')) ? JSON.parse(await fs.readFile(path.join(root, 'version-stale-watch-ready.json'), 'utf8')) : null } : null;
  console.log(JSON.stringify({ ipc_fixture: mode, fixture_handshake: handshake, qualification: 'Selected Chrome row and negative OS syscall inputs use a test adapter; actual Unix sockets, successful kernel/PID queries, timers, accounting and cleanup are real. Not actual Chrome acceptance.', root, code, signal, marker, receipt, foreign_survived: foreignSurvived, foreign_creation: foreignCreation, stderr, stdout }));
  return { root, directory, marker, receipt, code, signal, strict, policy, foreignSurvived, handshake, stderr };
}

for (const mode of ['absent', 'zombie', 'final-absence', 'persistent', 'full-return', 'parent', 'birth', 'group', 'similar', 'enrollment', 'ancestor-missing', 'ancestor-zombie', 'headed-command']) test(`Chrome exit placeholder ${mode} only revokes pending authority`, { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, `exit-placeholder-${mode}`), receipt = result.receipt;
  if (mode === 'enrollment') { assert.equal(receipt.lease, null); assert.equal(receipt.failures[0].code, 'CHROME_IDENTITY'); return; }
  assert.ok(receipt.lease, 'SETUP: actual kernel enrollment required');
  assert.equal(receipt.lease.kernel.pid, receipt.lease.browser.pid);
  assert.equal(receipt.lease.revoked, true);
  assert.ok(receipt.helpers.every(row => row.reaped));
  const positive = ['absent', 'zombie', 'final-absence'].includes(mode);
  if (positive) {
    assert.equal(result.code, 0); assert.deepEqual(receipt.failures, []);
    assert.ok(receipt.placeholder_observation, 'original exact placeholder revocation is recorded');
    assert.equal(receipt.placeholder_observation.authority, 'revoked_pending_exit');
    assert.equal(receipt.placeholder_observation.exit_confirmed, false);
    assert.equal(receipt.placeholder_observation.last_full_query_started_ms, receipt.helpers.find(h => h.phase === 'enroll-after').started_ms);
    assert.equal(receipt.cleanup.complete, true); assert.equal(receipt.cleanup.external_directory_absent, true);
    assert.ok(receipt.placeholder_resolution); assert.equal(receipt.placeholder_resolution.kind, mode === 'final-absence' ? 'final-absence' : mode);
    if (mode !== 'final-absence') assert.equal(receipt.helpers.filter(h => h.phase === 'lease-watch').length, 2);
    return;
  }
  assert.notEqual(result.code, 0); assert.equal(receipt.failures[0].code, 'CHROME_IDENTITY');
  if (['persistent', 'full-return'].includes(mode)) {
    assert.ok(receipt.placeholder_observation); assert.equal(receipt.browser_exit_observed_at, undefined);
    assert.equal(receipt.helpers.filter(h => h.phase === 'lease-watch').length, 2);
  } else assert.equal(receipt.placeholder_observation, undefined);
});

test('Chrome exit placeholder late callback cannot restore revoked lease', { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, 'exit-placeholder-late-callback');
  assert.equal(result.code, 0); assert.ok(result.receipt.lease); assert.equal(result.receipt.lease.revoked, true);
  assert.equal(result.receipt.placeholder_observation, undefined, 'old-generation helper result is discarded');
  assert.equal(result.receipt.browser_exit_observed_at, undefined, 'discarded callback is not an exit confirmation');
  assert.equal(result.receipt.cleanup.complete, true); assert.ok(result.receipt.helpers.every(h => h.reaped));
});

test('Chrome exit placeholder final residual forbids deletion even after launcher exit', { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, 'exit-placeholder-final-residual');
  assert.ok(result.receipt.placeholder_observation); assert.notEqual(result.code, 0);
  assert.equal(result.receipt.cleanup.complete, false); assert.equal(result.receipt.cleanup.reason, 'CLEANUP_OWNER_PRESENT');
  assert.equal(await exists(path.join(result.directory, 'runtime')), true);
  assert.equal(result.receipt.placeholder_resolution, undefined);
});

test('Chrome exit placeholder stale observation fails without an extra query', () => {
  const verifier = new OwnedChromeIpc({ onFailure: () => {} });
  verifier.state = 'exit-pending'; verifier.lease = { revoked: true }; verifier.exitPending = { started_ms: performance.now() - 501 };
  verifier.query = () => { assert.fail('stale pending must not start another query'); };
  verifier.pulse(); assert.equal(verifier.failure.code, 'LEASE_STALE'); assert.equal(verifier.lease.revoked, true);
});

test('Chrome exit placeholder pending rejects stale generations and new or replaced version pins', async t => {
  const root = await temporaryRoot();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile'); await fs.mkdir(profile);
  const target = path.join(profile, 'RunningChromeVersion'); await fs.symlink('157.0.8103.38:1', target);
  const stat = await fs.lstat(target), directory = await fs.lstat(profile), pin = { path: target, dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode, type: 'symlink', literal: await fs.readlink(target), generation: 1 };
  const candidate = { profile, profileIdentity: { dev: directory.dev, ino: directory.ino, uid: directory.uid, mode: directory.mode, type: 'directory' }, pins: [{path:profile,dev:directory.dev,ino:directory.ino,uid:directory.uid,mode:directory.mode,type:'directory'}], members: new Map() };
  const verifier = new OwnedChromeIpc({ evidence: root, runId: randomUUID(), launcher: { exitCode: null, signalCode: null } });
  verifier.candidate = candidate; verifier.lease = { generation: 1, revoked: true }; verifier.generation = 1; verifier.state = 'exit-pending';
  verifier.exitPending = { candidate, lease: verifier.lease, generation: 1, started_ms: performance.now() };
  await assert.rejects(verifier.observeVersion({ members: new Map() }), { code: 'REVOKED_NEW_MEMBER' });
  assert.equal(verifier.versionPin, undefined);
  verifier.versionPin = pin;
  const known = { candidate, lease: verifier.lease, pin };
  assert.equal((await verifier.knownVersion(known)).ino, pin.ino, 'only a precommitted unchanged pin is readable');
  verifier.generation = 2;
  await assert.rejects(verifier.knownVersion(known), { code: 'CHROME_VERSION_REVOKED' });
  verifier.generation = 1;
  await fs.rename(target, path.join(root, 'retained-original')); await fs.symlink(pin.literal, target);
  await assert.rejects(verifier.knownVersion(known), { code: 'CHROME_VERSION_CHANGED' });
  assert.equal(verifier.lease.revoked, true); assert.equal(verifier.state, 'exit-pending'); assert.equal(verifier.versionPin, pin);
  verifier.versionPin = undefined; verifier.state = 'enrolled'; verifier.lease.revoked = false; verifier.lastFresh = { started_ms: performance.now() };
  const version = await verifier.selectedVersion(); await fs.unlink(target); await fs.symlink(version + ':1', target);
  const originalReadlink = nativeFs.readlink; let release, reached, failed;
  const entered = new Promise((resolve, reject) => { reached = resolve; failed = reject; });
  const held = new Promise(resolve => { release = resolve; });
  nativeFs.readlink = async (...args) => { const literal = await originalReadlink(...args); if (args[0] === target) { reached(); await held; } return literal; };
  syncBuiltinESMExports();
  try {
    const observing = verifier.observeVersion({ members: new Map(['a', 'b', 'c'].map(name => [name, {literal:'1'}])) });
    observing.catch(failed); await entered;
    verifier.state = 'exit-pending'; verifier.lease.revoked = true; release();
    await assert.rejects(observing, { code: 'CHROME_VERSION_REVOKED' });
    assert.equal(verifier.versionPin, undefined, 'a read started live cannot commit after exact pending revocation');
  } finally { release(); nativeFs.readlink = originalReadlink; syncBuiltinESMExports(); }
});

for (const mode of ['changed-zombie', 'bad-prefix', 'absent', 'equal-zombie']) test(`IPC watch diagnostic ${mode} preserves original identity decision`, { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, `watch-diagnostic-${mode}`), receipt = result.receipt;
  assert.ok(receipt.lease, 'SETUP: a genuine kernel-enrolled lease is required');
  assert.equal(receipt.lease.kernel.pid, receipt.lease.browser.pid);
  assert.ok(receipt.helpers.find(row => row.phase === 'enroll-kernel' && row.reaped && row.exit_code === 0));
  assert.equal(receipt.lease.revoked, true);
  assert.ok(receipt.helpers.every(row => row.reaped));
  if (mode === 'absent' || mode === 'equal-zombie') {
    assert.equal(result.code, 0); assert.equal(receipt.failures.length, 0);
    assert.ok(receipt.browser_exit_observed_at); assert.equal(receipt.watch_identity_first, undefined);
    assert.equal(receipt.cleanup.complete, true);
    return;
  }
  assert.notEqual(result.code, 0); assert.equal(receipt.failures[0].code, 'CHROME_IDENTITY');
  const first = receipt.watch_identity_first;
  assert.ok(first, 'first original watch identity row must survive final cleanup');
  assert.equal(first.run_id, receipt.run_id); assert.equal(first.state, 'enrolled');
  assert.equal(first.lease.revoked, false); assert.equal(first.helper.phase, 'lease-watch');
  assert.equal(first.helper.reaped, true); assert.equal(first.helper.exit_code, 0);
  assert.equal(first.expected.pid, receipt.lease.browser.pid);
  assert.equal(first.actual.zombie, mode === 'changed-zombie');
  assert.equal(first.matches.all, mode === 'bad-prefix');
  assert.equal(first.actual.executable_prefix, false);
  assert.equal(first.actual.command_bytes !== undefined, mode === 'bad-prefix');
  assert.equal(first.actual.safe_placeholder, undefined);
  assert.equal(JSON.stringify(first).includes('foreign-private-argument-canary'), false);
  assert.equal(JSON.stringify(first).includes('--user-data-dir'), false);
  assert.ok(Buffer.byteLength(JSON.stringify(first, null, 2)) <= 4096);
});

test('IPC watch diagnostic is immutable first-wins and optional under receipt/write failure', async t => {
  const root = await temporaryRoot();
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const verifier = new OwnedChromeIpc({ evidence: root, runId: randomUUID(), launcher: { pid: 21, exitCode: null, signalCode: null } });
  const browser = { pid: 23, parent: 22, group: 23, started: 'Mon Nov  9 22:00:00 2026', command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --private-pin' };
  verifier.lease = { browser, enrolledAt: new Date().toISOString(), generation: 1 }; verifier.state = 'enrolled'; verifier.generation = 1;
  const row = { ...browser, state: 'S', command: '(Google Chrome)' }, sample = { phase: 'lease-watch', pid: 24, started_at: new Date().toISOString(), started_ms: performance.now(), duration_ms: 1, reaped: true, exit_code: 0, signal: null };
  verifier.captureWatchIdentity({ sample }, new Map([[23, row]]), 1);
  const first = verifier.receipt.watch_identity_first, original = JSON.stringify(first);
  row.command = 'foreign-secret'; sample.pid = 999; verifier.lease.revoked = true; verifier.state = 'cleanup-only';
  verifier.captureWatchIdentity({ sample }, new Map(), 2);
  assert.equal(JSON.stringify(first), original); assert.ok(Object.isFrozen(first)); assert.ok(Object.isFrozen(first.actual));
  assert.equal(verifier.receipt.watch_identity_first, first);
  await verifier.persist();
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'owned-chrome-ipc.json'), 'utf8')).watch_identity_first, first);
  verifier.evidence = path.join(root, 'missing');
  await assert.rejects(verifier.persist(), { code: 'ENOENT' });
  assert.equal(verifier.receipt.watch_identity_first, first); assert.equal(JSON.stringify(first), original);
  verifier.persisting = undefined; verifier.evidence = root;
  verifier.receipt.padding = 'x'.repeat(128 * 1024 - Buffer.byteLength(JSON.stringify(verifier.receipt, null, 2)) + 100);
  await verifier.persist();
  const saved = JSON.parse(await fs.readFile(path.join(root, 'owned-chrome-ipc.json'), 'utf8'));
  assert.equal(saved.watch_identity_first, undefined); assert.equal(saved.watch_identity_omitted, 'receipt_limit');
  assert.equal(verifier.receipt.watch_identity_first, first);
  verifier.receipt.padding = 'x'.repeat(128 * 1024);
  await assert.rejects(verifier.persist(), { code: 'RECEIPT_LIMIT' });
});

test('caller-authorized IPC persist preserves its temporary file after late revocation', async (t) => {
  const { root } = await fixture(t);
  const verifier = new OwnedChromeIpc({ root, directory: root, runtime: path.join(root, 'runtime'), evidence: root, qaEvidence: root, runId: randomUUID(), launcher: { pid: process.pid }, command: [], onFailure: message => assert.fail(message) });
  const real = { writeFile: nativeFs.writeFile, rename: nativeFs.rename, rm: nativeFs.rm };
  const revokedError = Object.assign(new Error('Caller finalization revoked'), { code: 'TEST_REVOKED' });
  const lateRequests = [];
  let entered, release, revoked = false, temporary;
  const written = new Promise(resolve => { entered = resolve; }), barrier = new Promise(resolve => { release = resolve; });
  nativeFs.writeFile = async (target, ...args) => {
    await real.writeFile(target, ...args);
    if (String(target).startsWith(path.join(root, 'owned-chrome-ipc.json.')) && String(target).endsWith('.tmp')) {
      temporary = target; entered(); await barrier;
    }
  };
  for (const name of ['rename', 'rm']) nativeFs[name] = async (...args) => {
    if (revoked) lateRequests.push(name);
    return await real[name](...args);
  };
  syncBuiltinESMExports();
  try {
    const pending = verifier.persist(() => { if (revoked) throw revokedError; });
    const rejected = assert.rejects(pending, error => error === revokedError);
    await written; revoked = true; release(); await rejected;
    assert.deepEqual(lateRequests, [], 'revocation must block both publication and finally cleanup');
  } finally { release(); Object.assign(nativeFs, real); syncBuiltinESMExports(); }
  assert.equal(JSON.parse(await fs.readFile(temporary, 'utf8')).run_id, verifier.runId);
  assert.equal(await exists(path.join(root, 'owned-chrome-ipc.json')), false);
  console.log(JSON.stringify({ late_persist: 'caller-authorized', post_revocation_requests: lateRequests.length, temporary_retained: true, published: false }));
});

test('owned IPC enrollment keeps real accounting ticks active and generic reports strict', { timeout: 20000 }, async (t) => {
  const result = await chromeIpcFixture(t);
  assert.equal(result.code, 0);
  assert.equal(result.marker.status, 'success');
  assert.equal(result.receipt.browser_enrollment_observation.uid, process.getuid());
  assert.equal(result.receipt.lease.browser.uid, process.getuid());
  assert.equal(result.strict.managedUnsafe, true);
  assert.equal(result.receipt.cleanup.complete, true);
  const ticks = result.receipt.enrollment_accounting.filter(row => row.started_ms >= result.receipt.candidate.first_observed_ms);
  assert.ok(ticks.length >= 2, 'two actual 250ms accounting opportunities occur while proof is pending');
  assert.ok(ticks[1].started_ms - ticks[0].started_ms >= 200);
  assert.ok(ticks.every(row => row.run_bytes > 0 && row.disk_free_bytes > 0));
  assert.equal(result.receipt.helpers.filter(row => row.phase === 'enroll-kernel').length, 1);
  assert.ok(result.receipt.helpers.every(row => row.reaped));
  assert.equal(await exists(path.join(result.directory, 'runtime')), false);
  const events = JSON.parse(await fs.readFile(path.join(result.root, 'postchild-trace.json')));
  assert.deepEqual(events, ['close', 'report', 'cleanup-start', 'cleanup-end', 'report', 'runtime-removal', 'report']);
  console.log(JSON.stringify({ postchild_monitor: 'IPC', events }));
});

for (const mode of ['deadline', 'cancel', 'normal', 'missing']) test(`IPC cleanup deadline guard ${mode} preserves cleanup authority`, { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, mode === 'missing' ? 'normal' : `version-cleanup-${mode}`);
  if (mode === 'missing') {
    assert.equal(result.code, 0); assert.equal(result.receipt.cleanup.complete, true);
    assert.deepEqual(result.receipt.cleanup.exact_unlinked, []);
    return;
  }
  const trace = JSON.parse(await fs.readFile(path.join(result.root, 'cleanup-race.json')));
  if (mode === 'deadline') {
    assert.ok(trace.paused_at >= trace.verified_at);
    assert.equal(trace.released_at, undefined, 'the CLI must exit before the late continuation can run');
    assert.equal(trace.result, undefined);
    assert.equal(createHash('sha256').update(await fs.readFile(path.join(result.directory, 'evidence/ipc-case/cleanup.json'))).digest('hex'), trace.proof_before);
    assert.notEqual(result.code, 0); assert.equal(result.marker.status, 'running');
    const diagnostic = finalizationDiagnostic(result.stderr);
    assert.equal(diagnostic.failed_stage, 'IPC cleanup');
    assert.equal(diagnostic.cleanup.runtime_removed, false);
    assert.notEqual(result.receipt.cleanup?.complete, true);
    assert.deepEqual(trace.deleted, []); assert.deepEqual(trace.directories, []); assert.deepEqual(trace.late_success, []);
    assert.equal(await exists(path.join(result.directory, 'runtime')), true);
    return;
  }
  assert.equal(trace.proof_before, trace.proof_after);
  if (mode === 'normal') {
    assert.equal(result.code, 0); assert.equal(trace.result, true);
    assert.equal(result.receipt.cleanup.complete, true);
    assert.deepEqual(trace.deleted.sort(), result.receipt.cleanup.exact_unlinked.map(pin => pin.path).sort());
    assert.equal(result.receipt.cleanup.external_directory_absent, true);
    return;
  }
  assert.ok(trace.paused_at >= trace.verified_at);
  assert.ok(trace.released_at < trace.deadline);
  assert.notEqual(result.code, 0); assert.equal(result.marker.status, 'failed');
  assert.equal(trace.result, false); assert.equal(trace.cleanup.complete, false);
  assert.equal(result.receipt.cleanup.complete, false);
  assert.notEqual(trace.final_state, 'complete');
  assert.deepEqual(trace.deleted, []); assert.deepEqual(trace.directories, []); assert.deepEqual(trace.late_success, []);
  assert.equal(await exists(path.join(result.directory, 'runtime')), true);
});

for (const mode of ['quota', 'unsafe', 'exit-pending', 'forced']) test(`owned IPC ${mode} retains guards and exact cleanup`, { timeout: 20000 }, async (t) => {
  const result = await chromeIpcFixture(t, mode);
  if (mode === 'forced') {
    assert.equal(result.code, 0);
    assert.ok(result.receipt.cleanup.exact_unlinked.length >= 3);
    assert.equal(result.receipt.cleanup.external_directory_absent, true);
  } else {
    assert.notEqual(result.code, 0);
    assert.equal(result.marker.status, 'failed');
    assert.equal(result.receipt.lease, null);
    assert.equal(await exists(path.join(result.directory, 'runtime')), true);
    if (mode === 'quota') assert.match(result.marker.reason, /byte limit/);
    if (mode === 'unsafe') assert.match(result.marker.reason, /symlinks or special entries/);
    if (mode === 'exit-pending') assert.equal(result.marker.exitCode, 0, 'child zero cannot turn pending verification into success');
  }
  assert.ok(result.receipt.helpers.every(row => row.reaped));
});

for (const mode of ['no-candidate-missing-proof', 'wrong-run-proof', 'omitted-root', 'forged-phase', 'wrong-executable']) test(`IPC allocation and cleanup authority rejects ${mode}`, { timeout: 20000 }, async (t) => {
  const result = await chromeIpcFixture(t, mode);
  if (mode === 'wrong-executable') {
    assert.equal(result.marker.ipcCleanupDelegation, undefined, 'an unrelated executable cannot receive a browser cleanup capability');
    assert.equal(result.receipt, null);
  } else {
    assert.notEqual(result.code, 0);
    assert.equal(result.marker.status, 'failed');
    assert.equal(await exists(path.join(result.directory, 'runtime')), true, 'unverified browser-run cleanup must preserve runtime');
    if (mode === 'forged-phase') assert.equal(result.receipt.lease, null, 'Chrome cannot authenticate itself as the headed launcher');
    else assert.equal(result.receipt.cleanup.complete, false);
  }
});

test('IPC subset growth uses the original deadline and one kernel enrollment', { timeout: 20000 }, async (t) => {
  const result = await chromeIpcFixture(t, 'subset');
  assert.equal(result.code, 0);
  assert.equal(result.receipt.candidate.deadline_ms - result.receipt.candidate.first_observed_ms, 1500);
  assert.equal(result.receipt.candidate.members.length, 3);
  assert.equal(result.receipt.helpers.filter(row => row.phase === 'enroll-before').length, 1);
  assert.equal(result.receipt.helpers.filter(row => row.phase === 'enroll-kernel').length, 1);
  assert.equal(result.receipt.cleanup.complete, true);
});

for (const mode of ['partial', 'free-space', 'interrupt', 'bad-lock', 'wrong-pid', 'bad-cookie', 'wrong-cookie', 'wrong-birth', 'wrong-ancestry', 'foreign-uid', 'regular-endpoint', 'symlink-endpoint', 'unknown-external', 'oversized-literal', 'kernel-denied', 'kernel-missing', 'outside-profile', 'evidence-link', 'copied-profile', 'profile-inode', 'copied-run', 'foreign-copy', 'late-watch', 'stale-commit', 'external-replacement']) test(`IPC boundary rejects ${mode} without a fallback lease`, { timeout: 20000 }, async (t) => {
  const result = await chromeIpcFixture(t, mode);
  assert.notEqual(result.code, 0);
  assert.equal(result.marker.status, 'failed');
  assert.ok(result.receipt.helpers.every(row => row.reaped));
  assert.ok(result.receipt.helpers.filter(row => row.phase === 'enroll-kernel').length <= 1);
  if (['copied-profile', 'profile-inode', 'copied-run', 'late-watch', 'external-replacement'].includes(mode)) assert.equal(result.receipt.lease.revoked, true);
  else assert.equal(result.receipt.lease, null);
  if (mode === 'foreign-copy') { assert.equal(result.foreignSurvived, true); assert.equal(result.receipt.failures[0].code, 'KERNEL_BINDING'); }
  if (mode === 'partial') {
    assert.equal(result.receipt.failures[0].code, 'ENROLLMENT_EXPIRED');
    assert.equal(result.receipt.candidate.deadline_ms - result.receipt.candidate.first_observed_ms, 1500);
    assert.equal(result.receipt.helpers.filter(row => row.phase === 'enroll-kernel').length, 0);
  }
  if (mode === 'free-space') { assert.match(result.marker.reason, /Minimum actual disk free space/); assert.ok(result.receipt.accounting.some(row => row.disk_free_bytes === 0)); }
  if (mode === 'interrupt') assert.equal(result.marker.signal, 'SIGTERM');
  if (mode === 'oversized-literal') assert.equal(result.receipt.failures[0].code, 'LITERAL_LIMIT');
  if (mode === 'foreign-uid') assert.equal(result.receipt.failures[0].code, 'ENDPOINT_PRIVATE');
  if (mode === 'stale-commit') assert.equal(result.receipt.failures[0].code, 'LEASE_STALE');
  if (mode === 'external-replacement') {
    const changed = JSON.parse(await fs.readFile(path.join(result.root, 'external-replacement.json'), 'utf8'));
    assert.notEqual(changed.replacement.ino, changed.original.ino);
    assert.equal((await fs.lstat(changed.target)).ino, changed.replacement.ino, 'changed external inode is preserved');
    assert.equal(result.receipt.cleanup.complete, false);
    assert.equal(await exists(path.join(result.directory, 'runtime')), true);
  }
  if (['copied-profile', 'profile-inode', 'copied-run'].includes(mode)) {
    const copied = JSON.parse(await fs.readFile(path.join(result.root, 'copied-profile.json'), 'utf8'));
    assert.equal(await exists(copied.destination), true, 'copied/unknown profile is preserved');
  }
});

// d2a4ee46: the scanned lock pin survived prefetch, then a registered sibling vanished.
// These positives require the real wrapper to accept only original, confirmed terminal absence.
for (const mode of ['d2-sibling', 'd2-target-lock', 'd2-target-cookie']) test(`d2 teardown ${mode} accepts original disappearing members through the wrapper`, { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, mode);
  const trace = await d2Observation(result);
  assert.equal(trace.scanned.path, trace.pin.path);
  for (const key of ['dev', 'ino', 'uid', 'mode', 'type']) assert.equal(trace.scanned[key], trace.pin[key]);
  const removed = trace.retained.find(pin => pin.ino === trace.pin.ino);
  assert.ok(removed, 'the exact scanned original inode was retained by the fixture');
  assert.equal((await fs.lstat(removed.path)).ino, removed.ino);
  if (mode === 'd2-sibling') {
    assert.deepEqual(trace.events, ['removed-during-sibling-read', 'scanned-lock-removed-after-link-read']);
    assert.equal(path.basename(trace.retained[0].path), 'd2-retained-SingletonCookie');
    if (trace.failure) {
      assert.equal(trace.failure.code, 'MEMBER_CHANGED', 'RED must reach the original registered-sibling comparison');
      const unsafe = JSON.parse(await fs.readFile(path.join(result.directory, 'evidence/storage-unsafe-first.json'), 'utf8'));
      const entry = unsafe.entries.find(row => path.resolve(result.root, row.path) === trace.scanned.path);
      assert.ok(entry); assert.equal(entry.ino, trace.pin.ino);
      assert.equal(entry.readlink_error, 'ENOENT'); assert.equal(entry.disappeared, true);
    }
  }
  assert.equal(result.marker.exitCode, 0, 'the real fixture launcher must close normally');
  assert.equal(result.code, 0, JSON.stringify({ mode, failure: trace.failure, reason: result.marker.reason }));
  assert.equal(result.signal, null); assert.equal(result.marker.status, 'success');
  assert.deepEqual(result.receipt.failures, []); assert.equal(result.receipt.cleanup.complete, true);
  assert.equal(result.marker.runtimeCleanup.runtime_removed, true);
  assert.equal(await exists(path.join(result.directory, 'runtime')), false);
});

for (const mode of ['d2-replaced', 'd2-reappears', 'd2-unconfirmed', 'd2-unowned']) test(`d2 teardown ${mode} fails closed and preserves fixture objects`, { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, mode), trace = await d2Observation(result);
  assert.notEqual(result.code, 0); assert.equal(result.marker.status, 'failed');
  if (mode === 'd2-replaced') {
    assert.equal(trace.failure.code, 'MEMBER_CHANGED');
    assert.notEqual(trace.replacement.ino, trace.retained[0].ino);
    assert.equal((await fs.lstat(trace.replacement.path)).ino, trace.replacement.ino);
    assert.equal(await fs.readlink(trace.replacement.path), trace.replacement.literal);
    assert.equal((await fs.lstat(trace.retained[0].path)).ino, trace.retained[0].ino);
    assert.equal(result.receipt.cleanup.complete, false);
  } else if (mode === 'd2-reappears') {
    assert.deepEqual(trace.events, ['removed-during-sibling-read', 'native-ENOENT', 'original-reappeared']);
    const member = result.receipt.candidate.members.find(pin => path.basename(pin.path) === 'SingletonCookie');
    assert.equal(trace.failure.code, 'MEMBER_CHANGED');
    await d2OriginalPreservedOrCleaned(result, member);
  } else if (mode === 'd2-unconfirmed') {
    assert.deepEqual(trace.events, ['readlink-ENOENT-without-confirmed-absence']);
    assert.equal(trace.failure.code, 'ENOENT');
    await d2OriginalPreservedOrCleaned(result, trace.surviving);
  } else {
    assert.notEqual(path.dirname(trace.scanned.path), trace.profile);
    assert.equal(await fs.readlink(path.join(result.directory, 'runtime/unowned/preserve-link')), '/never-follow-d2-sentinel');
    assert.equal((await fs.lstat(trace.retained[0].path)).ino, trace.scanned.ino);
  }
});

async function d2Observation(result) {
  const trace = JSON.parse(await fs.readFile(path.join(result.root, 'd2-observation.json'), 'utf8'));
  assert.equal(trace.state, 'enrolled'); assert.equal(trace.lease_revoked, false);
  assert.equal(trace.generation, trace.lease_generation); assert.ok(trace.age_ms >= 0 && trace.age_ms < 500);
  assert.equal(trace.run_id, result.marker.runId);
  assert.equal(trace.browser_pid, result.receipt.lease.browser.pid);
  assert.equal(trace.kernel.pid, trace.browser_pid); assert.equal(trace.kernel.type, 'unix'); assert.ok(trace.kernel.fd);
  assert.equal(trace.profile_identity.ino, result.receipt.lease.profile.ino);
  assert.ok(result.receipt.helpers.some(row => row.phase === 'enroll-kernel' && row.exit_code === 0 && row.reaped));
  assert.ok(result.receipt.helpers.every(row => row.reaped));
  const child = JSON.parse(await fs.readFile(path.join(result.root, 'd2-child-close.json'), 'utf8'));
  const headed = JSON.parse(await fs.readFile(path.join(result.root, 'd2-headed-close.json'), 'utf8'));
  assert.equal(child.closed_pid, trace.browser_pid); assert.equal(child.code, 0); assert.equal(child.signal, null);
  assert.equal(headed.code, 0); assert.equal(headed.signal, null);
  assert.equal(result.marker.exitCode, 0);
  console.log(JSON.stringify({ d2_observation: trace, child_close: child, headed_close: headed }));
  return trace;
}

async function d2OriginalPreservedOrCleaned(result, pin) {
  if (await exists(pin.path)) {
    const current = await fs.lstat(pin.path);
    for (const key of ['dev', 'ino', 'uid', 'mode']) assert.equal(current[key], pin[key]);
    assert.equal(await fs.readlink(pin.path), pin.literal);
  } else {
    // Normal shutdown may clean a known original; replacement objects must survive instead.
    assert.equal(result.receipt.cleanup.complete, true);
    assert.ok(result.receipt.cleanup.exact_unlinked.some(row => row.path === pin.path && row.dev === pin.dev && row.ino === pin.ino));
  }
}

for (const mode of ['version-scan-absent', 'version-readlink-absent']) test(`enrolled Chrome link disappearance ${mode} confirms absence through the actual wrapper`, { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, mode), race = result.receipt.fixture_link_race;
  assert.equal(race.state, 'enrolled'); assert.equal(race.scanned.ino, race.pinned.ino);
  assert.equal(race.path, race.pinned.path); assert.equal(race.scanned.uid, race.pinned.uid);
  assert.equal(result.code, 0); assert.equal(result.marker.status, 'success');
  assert.equal(result.receipt.version_absent, true); assert.equal(result.receipt.cleanup.complete, true);
  assert.equal(result.marker.runtimeCleanup.runtime_removed, true);
  assert.deepEqual(result.receipt.failures, []); assert.ok(result.receipt.helpers.every(row => row.reaped));
});
for (const mode of ['version-scan-wrong-inode', 'version-readlink-survives', 'version-readlink-replaced', 'version-readlink-reappears']) test(`enrolled Chrome link disappearance rejects ${mode}`, { timeout: 20000 }, async t => {
  const result = await chromeIpcFixture(t, mode);
  assert.ok(result.receipt.fixture_link_race); assert.notEqual(result.code, 0);
  assert.equal(result.marker.status, 'failed'); assert.ok(result.receipt.failures.length > 0);
  if (mode === 'version-readlink-replaced') {
    assert.equal(result.receipt.cleanup.complete, false); assert.equal(result.marker.runtimeCleanup.runtime_removed, false);
    assert.equal(await exists(result.receipt.version_pin.path), true);
  }
});

function leaseCadenceFixture(t, native = false, profile = '/fixture/profile') {
  let now = 1000, nextTimer = 0;
  const timers = new Map(), children = [], starts = [];
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (callback, milliseconds) => {
    const id = ++nextTimer;
    timers.set(id, { callback, due: now + milliseconds });
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => timers.delete(id));
  const originalSpawn = nativeChildProcess.spawn;
  nativeChildProcess.spawn = () => {
    assert.equal(children.filter(child => child.exitCode === null && child.signalCode === null).length, 0, 'native helpers never overlap');
    if (native) {
      const child = originalSpawn(process.execPath, ['-e', `process.on('SIGUSR2',()=>{process.stdout.write(${JSON.stringify(census)});process.exit(0)});process.stderr.write('ready');setInterval(()=>{},1000)`], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      children.push(child); starts.push(now);
      return child;
    }
    const child = new EventEmitter();
    Object.assign(child, { pid: 100 + children.length, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null });
    child.kill = signal => { child.signalCode = signal; queueMicrotask(() => child.emit('close', null, signal)); return true; };
    children.push(child); starts.push(now);
    return child;
  };
  syncBuiltinESMExports();
  t.after(() => { nativeChildProcess.spawn = originalSpawn; syncBuiltinESMExports(); });
  const command = [process.execPath, 'fixture.mjs'], birth = 'Mon Nov  9 22:00:00 2026';
  const browser = { pid: 23, parent: 22, group: 23, uid: process.getuid(), started: birth, command: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${profile}`, owned_chain: [23, 22] };
  browser.owned_chain_observations = [browser, { pid: 22, parent: 21, group: 22, uid: process.getuid(), started: birth, command: 'headed' }]
    .map(row => ({ pid: row.pid, parent: row.parent, group: row.group, uid: row.uid, started: row.started, command_sha256: createHash('sha256').update(row.command).digest('hex') }));
  const census = `${21} ${process.pid} 21 S ${birth} ${process.getuid()} ${command.join(' ')}\n22 21 22 S ${birth} ${process.getuid()} headed\n23 22 23 S ${birth} ${browser.uid} ${browser.command}\n`;
  const verifier = new OwnedChromeIpc({ command, launcher: { pid: 21, exitCode: null, signalCode: null }, onFailure: () => {} });
  verifier.state = 'enrolled'; verifier.generation = 1;
  verifier.candidate = { pid: 23, profile, phase: { pid: 22, started_at: new Date(birth).toISOString(), command_sha256: createHash('sha256').update('headed').digest('hex') } };
  verifier.candidate.profileIdentity = { dev: 1, ino: 2, uid: process.getuid(), mode: 0o40700, type: 'directory' };
  verifier.lease = { browser, profile: verifier.candidate.profileIdentity, kernel: { pid: 23, type: 'unix', fd: '1' }, generation: 1 }; verifier.lastFresh = { started_ms: now };
  const settle = async () => { for (let index = 0; index < 12; index++) await Promise.resolve(); };
  const fire = async () => {
    const due = [...timers].filter(([, timer]) => timer.due <= now);
    for (const [id, timer] of due) if (timers.delete(id)) timer.callback();
    await settle();
  };
  const finish = async (elapsed, output = census, code = 0) => {
    now = starts.at(-1) + elapsed;
    const child = children.at(-1);
    child.stdout.emit('data', Buffer.from(output)); child.exitCode = code; child.emit('close', code, null);
    await settle();
  };
  t.after(async () => {
    const closed = native && verifier.active ? once(verifier.active.child, 'close') : Promise.resolve();
    verifier.cancel('fixture complete'); await closed; await settle();
    if (native) console.log(JSON.stringify({ native_cadence_cleanup: true, helpers: verifier.receipt.helpers, timers: timers.size, active: Boolean(verifier.active), watch: Boolean(verifier.watch) }));
  });
  return { verifier, timers, children, starts, finish, fire, settle, setNow: value => { now = value; } };
}

for (const duration of [295, 299, 350, 400]) test(`IPC cadence completes ${duration}ms census before the original known-version lease expires`, async t => {
  const root = await temporaryRoot(); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'profile'); await fs.mkdir(profile);
  const target = path.join(profile, 'RunningChromeVersion'); await fs.symlink('157.0.8103.38:1', target);
  const stat = await fs.lstat(target), directory = await fs.lstat(profile);
  const pin = { path: target, dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode, type: 'symlink', literal: await fs.readlink(target), generation: 1 };
  const profilePin = { path: profile, dev: directory.dev, ino: directory.ino, uid: directory.uid, mode: directory.mode, type: 'directory' };
  const f = leaseCadenceFixture(t, false, profile), verifier = f.verifier;
  verifier.candidate.pins = [profilePin]; verifier.candidate.members = new Map(); verifier.candidate.profileIdentity = profilePin; verifier.lease.profile = profilePin; verifier.versionPin = pin;
  const known = { candidate: verifier.candidate, lease: verifier.lease, pin };
  verifier.pulse(); await f.finish(65);
  f.setNow(1099); await f.fire(); assert.deepEqual(f.starts, [1000], 'short completed queries retain an idle interval');
  f.setNow(1100); await f.fire();
  f.setNow(1250); await f.fire(); assert.equal(f.starts.length, 2);
  verifier.pulse(); assert.equal(f.starts.length, 2, 'a running helper is never overlapped');
  assert.equal(verifier.lastFresh.started_ms, 1000, 'pending work never refreshes the lease');
  if (f.starts[1] + duration <= 1501) await f.finish(duration);
  f.setNow(1501);
  const checked = await verifier.knownVersion(known); assert.equal(checked.ino, pin.ino); assert.equal(checked.literal, pin.literal);
  assert.equal(verifier.lastFresh.started_ms, 1100, 'freshness remains the actual query start, never completion time');
  assert.equal(verifier.receipt.helpers[1].duration_ms, duration); assert.equal(verifier.receipt.helpers[1].reaped, true);
  assert.deepEqual(f.starts, [1000, 1100], 'an overdue next wake remains asynchronous');
  await f.fire(); assert.deepEqual(f.starts, [1000, 1100, 1501]);
  f.setNow(1601);
  await assert.rejects(verifier.knownVersion(known), { code: 'LEASE_STALE' });
  assert.equal(verifier.lastFresh.started_ms, 1100, 'a new pending query cannot rescue a truly stale pin');
  console.log(JSON.stringify({ cadence_latency_reproducer: duration, clock: 'test-controlled monotonic only', census: 'synthetic owned rows through unchanged production query/parse/identity; real profile inode and link validation', starts_ms: f.starts, helpers: verifier.receipt.helpers, genuine_browser_run: false }));
});

for (const duration of [100, 249, 250, 251, 326, 499, 500]) test(`IPC cadence re-arms from sample start after ${duration}ms helper`, async t => {
  const f = leaseCadenceFixture(t);
  f.verifier.pulse();
  if (duration >= 250) { f.setNow(1250); f.verifier.pulse(); assert.deepEqual(f.starts, [1000]); }
  await f.finish(duration);
  assert.equal(f.verifier.failed, undefined);
  assert.equal(f.verifier.receipt.helpers[0].started_ms, 1000);
  assert.equal(f.verifier.receipt.helpers[0].duration_ms, duration);
  assert.equal(f.verifier.receipt.helpers[0].reaped, true);
  assert.equal(f.timers.size, 1, 'one refresh wake remains after helper close');
  assert.deepEqual(f.starts, [1000], 'overdue refresh remains asynchronous');
  f.setNow(Math.max(1250, 1000 + duration)); await f.fire();
  assert.deepEqual(f.starts, [1000, Math.max(1250, 1000 + duration)]);
  assert.equal(f.timers.size, 2, 'only the active helper execution/close bounds remain');
  f.verifier.pulse(); assert.equal(f.starts.length, 2);
  console.log(JSON.stringify({ cadence_duration_ms: duration, helper_starts_ms: f.starts, helpers: f.verifier.receipt.helpers }));
});

test('IPC cadence native helper closes at controlled 326ms and replaces the missed pulse', async t => {
  const f = leaseCadenceFixture(t, true); f.verifier.pulse();
  const child = f.children[0]; await once(child.stderr, 'data');
  const watch = f.verifier.watch;
  f.setNow(1250); f.verifier.pulse(); assert.equal(f.children.length, 1);
  child.prependOnceListener('close', () => f.setNow(1326)); child.kill('SIGUSR2'); await watch;
  assert.equal(f.verifier.failed, undefined);
  assert.equal(f.verifier.receipt.helpers[0].pid, child.pid);
  assert.equal(f.verifier.receipt.helpers[0].duration_ms, 326);
  assert.equal(f.verifier.receipt.helpers[0].reaped, true);
  assert.equal(f.timers.size, 1);
  await f.fire();
  assert.deepEqual(f.starts, [1000, 1326]);
  assert.notEqual(f.children[1].pid, child.pid);
  console.log(JSON.stringify({ native_cadence: true, clock: 'controlled monotonic; actual spawned Node helpers and close events', helpers: f.verifier.receipt.helpers }));
});

for (const action of ['cancel', 'fail', 'cleanup']) for (const phase of ['queued', 'fired', 'outstanding', 'before-finally']) test(`IPC cadence ${action} at ${phase} cannot restart a helper`, async t => {
  const f = leaseCadenceFixture(t); f.verifier.pulse();
  if (phase === 'queued') await f.finish(100);
  if (phase === 'fired') { await f.finish(100); f.setNow(1250); await f.fire(); }
  if (phase === 'before-finally') {
    const child = f.children.at(-1); f.setNow(1326);
    child.exitCode = 0; child.emit('close', 0, null);
  }
  const queued = [...f.timers.values()].map(timer => timer.callback);
  if (action === 'fail') f.verifier.fail(Object.assign(new Error('fixture failure'), { code: 'FIXTURE_FAILURE' }));
  else if (action === 'cleanup') {
    f.verifier.persist = async () => {};
    await f.verifier.cleanup(1600);
  } else f.verifier.cancel('fixture revocation');
  await f.settle();
  for (const callback of queued) callback();
  f.setNow(2000); await f.fire(); f.verifier.pulse();
  assert.deepEqual(f.starts, phase === 'fired' ? [1000, 1250] : [1000]);
  assert.equal(f.timers.size, 0);
  assert.equal(f.verifier.receipt.helpers[0].reaped, true);
});

for (const failure of ['stale-pulse', 'stale-result', 'malformed', 'oversized', 'failed', 'hung']) test(`IPC cadence rejects ${failure} without lease rescue`, async t => {
  const f = leaseCadenceFixture(t);
  if (failure === 'stale-pulse') { f.setNow(1501); f.verifier.pulse(); assert.equal(f.starts.length, 0); }
  else {
    f.verifier.pulse();
    if (failure === 'hung') { f.setNow(1500); await f.fire(); }
    else await f.finish(failure === 'stale-result' ? 501 : 100, failure === 'malformed' ? 'invalid census' : failure === 'oversized' ? 'x'.repeat(2 * 1024 * 1024 + 1) : undefined, failure === 'failed' ? 9 : 0);
  }
  assert.equal(f.verifier.failed?.code, { 'stale-pulse': 'LEASE_STALE', 'stale-result': 'LEASE_STALE', malformed: 'CENSUS_FORMAT', oversized: 'HELPER_OUTPUT', failed: 'HELPER_FAILED', hung: 'HELPER_TIMEOUT' }[failure]);
  assert.equal(f.timers.size, 0);
  const count = f.starts.length; f.setNow(3000); await f.fire(); f.verifier.pulse(); assert.equal(f.starts.length, count);
});

test('IPC cadence old watch finally preserves a newer lease wake', async t => {
  const f = leaseCadenceFixture(t), query = f.verifier.query;
  let release, first = true;
  const held = new Promise(resolve => { release = resolve; });
  f.verifier.query = async (...args) => { const hold = first; first = false; const result = await query.apply(f.verifier, args); if (hold) await held; return result; };
  f.verifier.pulse(); const oldWatch = f.verifier.watch;
  await f.finish(100); f.verifier.cancel('old scope');
  f.verifier.state = 'enrolled'; f.verifier.lease = { ...f.verifier.lease, generation: f.verifier.generation, revoked: false };
  f.verifier.lastFresh = { started_ms: 1100 }; f.verifier.watch = null;
  f.verifier.pulse(); await f.finish(100);
  assert.equal(f.timers.size, 1);
  release(); await oldWatch;
  assert.equal(f.timers.size, 1);
  f.setNow(1350); await f.fire();
  assert.deepEqual(f.starts, [1000, 1100, 1350]);
});

test('IPC cadence wrapper pulse supersedes a queued wake without a duplicate helper', async t => {
  const f = leaseCadenceFixture(t); f.verifier.pulse(); await f.finish(100);
  const queued = [...f.timers.values()][0].callback;
  f.setNow(1200); f.verifier.pulse(); queued();
  assert.deepEqual(f.starts, [1000, 1200]);
  assert.equal(f.timers.size, 2);
  await f.finish(100); queued();
  assert.equal(f.timers.size, 1);
  f.setNow(1450); await f.fire();
  assert.deepEqual(f.starts, [1000, 1200, 1450]);
});

test('IPC helpers retain their fixed execution budget and reap each distinct query', async () => {
  const verifier = new OwnedChromeIpc({ runId: 'fixture-helper-budget' });
  await assert.rejects(verifier.query(process.execPath, ['-e', 'process.exit(0)'], 'fixture-expired', performance.now() + 99), error => error.code === 'HELPER_BUDGET');
  assert.equal(verifier.receipt.helpers.length, 0);
  for (let index = 0; index < 2; index++) await verifier.query(process.execPath, ['-e', 'process.exit(0)'], 'fixture-bounded', performance.now() + 600);
  const helpers = verifier.receipt.helpers;
  assert.equal(helpers.length, 2); assert.equal(new Set(helpers.map(row => row.pid)).size, 2);
  assert.ok(helpers.every(row => row.reaped && row.exit_code === 0 && row.cap_ms > 0 && row.cap_ms <= 500));
});

for (const mode of ['version-first', 'version-pending', 'version-late', 'version-forced', 'version-absent', 'version-revoke-known', 'version-revoke-missing', 'version-revoke-profile-absent']) test(`optional Chrome version ${mode} retains one kernel enrollment and exact cleanup`, { timeout: 20000 }, async (t) => {
  const result = await chromeIpcFixture(t, mode);
  assert.equal(result.code, 0);
  assert.equal(result.receipt.candidate.members.length, 3);
  assert.ok(result.receipt.version_pin);
  assert.equal(result.receipt.version_pin.literal, result.receipt.bundle_metadata.version + ':1');
  assert.equal(result.receipt.candidate.deadline_ms - result.receipt.candidate.first_observed_ms, 1500);
  assert.equal(result.receipt.helpers.filter(row => row.phase === 'enroll-kernel').length, 1);
  assert.equal(result.receipt.cleanup.complete, true);
  assert.ok(result.receipt.helpers.every(row => row.reaped));
  if (['version-absent', 'version-revoke-missing', 'version-revoke-profile-absent'].includes(mode)) assert.equal(result.receipt.version_absent, true);
  if (mode.startsWith('version-revoke-')) { assert.equal(result.receipt.lease.revoked, true); assert.equal(result.receipt.version_pin.generation, 1); }
  assert.equal(result.strict.managedUnsafe, true, 'public report remains strict');
});
for (const mode of ['version-alone', 'version-first-partial', 'version-wrong', 'version-suffix', 'version-path', 'version-shape', 'version-type', 'version-foreign', 'version-bundle', 'version-replaced', 'version-reappear', 'version-revoked', 'version-stale', 'version-overflow', 'version-first-no-cookie', 'version-first-no-socket', 'version-first-invalid-lock', 'version-nested-bundle', 'version-malformed-bundle', 'version-extra', 'version-copied', 'version-setup-error', 'version-revoke-changed', 'version-revoke-profile', 'version-new-revoke', 'version-pending-revoke']) test(`optional Chrome version rejects ${mode} without granting new authority`, { timeout: 20000 }, async (t) => {
  const result = await chromeIpcFixture(t, mode);
  assert.notEqual(result.code, 0);
  assert.equal(result.marker.status, 'failed');
  assert.ok(result.receipt.helpers.every(row => row.reaped));
  assert.ok(result.receipt.helpers.filter(row => row.phase === 'enroll-kernel').length <= 1);
  if (['version-wrong', 'version-suffix', 'version-path', 'version-shape'].includes(mode)) assert.equal(result.receipt.failures[0].code, 'CHROME_VERSION_MISMATCH');
  if (['version-bundle', 'version-nested-bundle', 'version-malformed-bundle'].includes(mode)) assert.equal(result.receipt.failures[0].code, 'CHROME_BUNDLE_METADATA');
  if (mode === 'version-type') assert.equal(result.receipt.failures[0].code, 'LINK_TYPE');
  if (['version-replaced', 'version-reappear'].includes(mode)) { assert.ok(result.receipt.version_pin); assert.equal(result.receipt.cleanup.complete, false); }
  if (['version-revoked', 'version-new-revoke'].includes(mode)) assert.equal(result.receipt.version_pin, null);
  if (mode === 'version-revoked') { const injection = JSON.parse(await fs.readFile(path.join(result.root, 'version-revoked-injection.json'), 'utf8')); assert.equal(injection.run_id, result.marker.runId); assert.equal(injection.precondition.state, 'cleanup-only'); assert.equal(injection.precondition.lease.revoked, true); assert.ok(injection.precondition.browser_exit_observed_at); assert.equal(injection.created.symlink, true); assert.ok(injection.created.ino > 0); assert.equal(injection.created.literal, '157.0.8103.38:1'); assert.ok(Date.parse(injection.created_at) >= Date.parse(injection.precondition.browser_exit_observed_at)); assert.ok(result.receipt.failures.some(row => row.code === 'REVOKED_NEW_MEMBER') || result.receipt.cleanup.reason === 'CLEANUP_UNKNOWN_VERSION'); }
  if (mode === 'version-pending-revoke') assert.equal(result.receipt.lease, null);
  if (mode === 'version-overflow') { assert.equal(result.receipt.failures[0].code, 'METADATA_LIMIT'); assert.equal(result.receipt.helpers.filter(row => row.phase === 'enroll-kernel').length, 0); }
  if (mode === 'version-stale') {
    const { injection, watch_ready: ready } = result.handshake;
    assert.ok(injection, 'registration must succeed before the version link is created');
    assert.equal(injection.run_id, result.marker.runId); assert.equal(injection.version_pin_before, null);
    assert.equal(injection.lease.kernel.pid, injection.lease.browser.pid);
    const observation = result.receipt.fixture_stale;
    assert.equal(observation.run_id, injection.run_id); assert.equal(observation.generation, injection.generation);
    assert.equal(observation.current.ino, injection.created.ino); assert.equal(observation.current.literal, injection.created.literal);
    assert.ok(ready, 'the next original watch must actually withhold its real ps response');
    const watch = result.receipt.helpers.find(row => row.pid === ready.pid);
    assert.equal(ready.phase, 'lease-watch'); assert.equal(watch.phase, 'lease-watch'); assert.equal(watch.error, 'HELPER_TIMEOUT'); assert.equal(watch.reaped, true);
    assert.equal(observation.watch_pid, ready.pid); assert.ok(watch.started_ms >= observation.entered_ms);
    assert.equal(result.receipt.failures[0].code, 'HELPER_TIMEOUT'); assert.match(result.receipt.failures[0].message, /lease-watch/);
    assert.equal(observation.resumed.failure, 'HELPER_TIMEOUT'); assert.equal(observation.checked.ino, injection.created.ino);
    assert.equal(result.receipt.version_pin, null);
  }
  if (mode === 'version-replaced') assert.notEqual((await fs.lstat(result.receipt.version_pin.path)).ino, result.receipt.version_pin.ino);
  if (mode === 'version-setup-error') assert.equal(result.marker.exitCode, 9, 'setup finally closes owned children before reporting failure');
  if (mode === 'version-copied') { assert.ok(result.receipt.version_pin); const copy = JSON.parse(await fs.readFile(path.join(result.root, 'copied-profile.json'), 'utf8')); assert.equal(await exists(copy.destination), true); assert.equal(result.receipt.cleanup.complete, false); }
});

test('miniature preview requires its fixed Python factory and selects only the closed target', async (t) => {
  const { root } = await fixture(t);
  await fs.mkdir(path.join(root, 'tools/qa'), { recursive: true });
  await fs.mkdir(path.join(root, 'backend/app'), { recursive: true });
  const frontend = path.join(root, 'tests/fixtures/miniature-preview');
  await fs.mkdir(frontend, { recursive: true });
  for (const file of ['index.html', 'main.tsx', 'vite.config.mts']) await fs.writeFile(path.join(frontend, file), 'fixture presence only');
  for (const file of ['runtime.mjs', 'ownership.mjs', 'chrome-exit.mjs', 'profiles-exit.mjs']) await fs.copyFile(new URL(`../tools/qa/${file}`, import.meta.url), path.join(root, 'tools/qa', file));
  const { selectQaProfile } = await import(pathToFileURL(path.join(root, 'tools/qa/runtime.mjs')).href);
  assert.throws(() => selectQaProfile({ STEELFLOW_QA_PROFILE: 'miniature-preview' }), { name: 'QaProfileError', code: 'preview_fixture_unavailable', message: /backend\/app\/miniature_preview_fixture.py/ });
  await fs.writeFile(path.join(root, 'backend/app/miniature_preview_fixture.py'), '# fixture presence only; never executed');
  assert.deepEqual(selectQaProfile({ STEELFLOW_QA_PROFILE: 'miniature-preview' }), { name: 'miniature-preview', fixture: 'miniature-preview', backend: 'app.miniature_preview_fixture:create_owned_preview_app', mode: 'v3_contract_test' });
  assert.throws(() => selectQaProfile({ STEELFLOW_QA_PROFILE: 'miniature-preview', STEELFLOW_QA_ASSET_FIXTURE: '1' }), { code: 'profile_conflict' });
  assert.throws(() => selectQaProfile({ STEELFLOW_QA_PROFILE: 'foreign' }), { code: 'unknown_profile' });
});

test('purchased receipt regression requires its closed local factory and rejects legacy flags', async (t) => {
  const { root } = await fixture(t);
  const tools = path.join(root, 'tools/qa');
  await fs.mkdir(tools, { recursive: true });
  for (const file of ['runtime.mjs', 'ownership.mjs', 'chrome-exit.mjs', 'profiles-exit.mjs']) await fs.copyFile(new URL(`../tools/qa/${file}`, import.meta.url), path.join(tools, file));
  const { selectQaProfile } = await import(pathToFileURL(path.join(tools, 'runtime.mjs')).href);
  const env = { STEELFLOW_QA_PROFILE: 'receipt-preview' };
  assert.throws(() => selectQaProfile(env), { code: 'receipt_fixture_unavailable' });
  const directory = path.join(root, 'backend/tests/operations');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'receipt_preview.py'), 'fixture presence only');
  assert.deepEqual(selectQaProfile(env), { name: 'receipt-preview', fixture: null, backend: 'tests.operations.receipt_preview:create_owned_receipt_app', mode: 'v3_contract_test' });
  for (const flag of ['STEELFLOW_QA_ASSET_FAMILY', 'STEELFLOW_QA_OBSERVER_FIXTURE', 'STEELFLOW_QA_ASSET_FIXTURE']) {
    assert.throws(() => selectQaProfile({ ...env, [flag]: 'foreign' }), { code: 'profile_conflict' });
  }
});

for (const [status, schema] of [[200, 3], [503, 3], [200, 2]]) test(`profile admission uses native HTTP Response for status ${status} schema ${schema}`, { timeout: 10000 }, async (t) => {
  const { root } = await fixture(t);
  const ports = await choosePorts();
  const env = { STEELFLOW_QA_PROFILE: 'canonical', STEELFLOW_EVIDENCE_DIR: root, STEELFLOW_QA_API_PORT: String(ports.api), STEELFLOW_QA_WEB_PORT: String(ports.web), STEELFLOW_QA_ATTEMPT_ID: randomUUID(), STEELFLOW_E2E_DATABASE_PATH: path.join(root, 'fixture.sqlite') };
  const config = { port: ports.api, status, schema, attempt_id: env.STEELFLOW_QA_ATTEMPT_ID, db_fingerprint: fingerprintDatabase(env.STEELFLOW_E2E_DATABASE_PATH) };
  const source = `const http=require('node:http'),config=${JSON.stringify(config)};const server=http.createServer((req,res)=>{res.setHeader('content-type','application/json');if(req.url==='/health')res.end(JSON.stringify({status:'ok',qa:{attempt_id:config.attempt_id,db_fingerprint:config.db_fingerprint,pid:process.pid}}));else{res.statusCode=config.status;res.end(JSON.stringify({schema_version:config.schema}))}});server.listen(config.port,'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`;
  const admitted = new Error('Native HTTP admission reached the build boundary');
  let child, closed, builds = 0;
  t.after(async () => {
    if (child?.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (closed) await closed;
    console.log(JSON.stringify({ native_http_admission: { status, schema, pid: child?.pid, actual_native_fetch: true, build_boundary_reached: builds, child_closed: child?.exitCode !== null } }));
  });
  const owner = {
    signal: new AbortController().signal,
    start() {
      assert.equal(child, undefined, 'admission must finish before any frontend spawn');
      child = spawn(process.execPath, ['-e', source], { stdio: 'ignore' }); closed = once(child, 'close');
      const resource = { pid: child.pid, exit_code: null, signal: null };
      child.once('close', (code, signal) => { resource.exit_code = code; resource.signal = signal; });
      return resource;
    },
    async execute() { builds += 1; throw admitted; },
  };
  if (status === 200 && schema === 3) { await assert.rejects(startServices(owner, env), error => error === admitted); assert.equal(builds, 1); }
  else { await assert.rejects(startServices(owner, env), { name: 'QaProfileError', code: 'profile_bundle_unavailable' }); assert.equal(builds, 0); }
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'profile-admission.json'), 'utf8'));
  assert.deepEqual(receipt, { profile: 'canonical', status, payload: { schema_version: schema } });
});

test('exact-PID kernel Unix socket metadata identifies a real owned endpoint', { timeout: 10000 }, async (t) => {
  const { root } = await fixture(t);
  const socket = path.join(root, 'ipc.sock');
  const source = `const server=require('node:net').createServer();server.listen(${JSON.stringify(socket)},()=>console.log('ready'));process.on('SIGTERM',()=>server.close(()=>process.exit(0)))`;
  const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await closed; } });
  await once(child.stdout, 'data', { signal: AbortSignal.timeout(2000) });
  const before = await fs.lstat(socket);
  assert.equal(before.isSocket(), true);
  const args = ['-nP', '-a', '-p', String(child.pid), '-U', '-F0pftn'];
  const started = performance.now();
  const query = promisify(execFile)('/usr/sbin/lsof', args, { timeout: 1000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, encoding: 'utf8', detached: true });
  const helperPid = query.child.pid;
  let result;
  try { result = await query; }
  finally { console.log(JSON.stringify({ capability: 'exact-pid-unix-socket', server_pid: child.pid, helper_pid: helperPid, elapsed_ms: performance.now() - started, command: ['/usr/sbin/lsof', ...args], scope: 'Only owned server PID and Unix metadata; no target contents opened or connected' })); }
  const fields = result.stdout.split(/[\0\n]/).filter(Boolean);
  console.log(JSON.stringify({ capability: 'exact-pid-unix-socket-fields', fields, stderr: result.stderr, socket_dev: before.dev, socket_ino: before.ino }));
  assert.ok(fields.includes(`p${child.pid}`));
  assert.ok(fields.includes('tunix'));
  assert.ok(fields.includes(`n${socket}`), 'kernel PID association includes exact endpoint path');
  const after = await fs.lstat(socket); assert.equal(after.dev, before.dev); assert.equal(after.ino, before.ino);
  child.kill('SIGTERM'); await closed;
  assert.equal(child.exitCode, 0);
  assert.equal(await exists(socket), false);
  console.log(JSON.stringify({ capability: 'exact-pid-unix-socket-cleanup', server_pid: child.pid, helper_pid: helperPid, server_closed: true, socket_absent: true, helper_reaped: query.child.exitCode !== null || query.child.signalCode !== null }));
});

async function censusFixture(t, adapter, explicitUid = false) {
  const { root } = await fixture(t);
  const tools = path.join(root, 'tools/qa'); await fs.mkdir(tools, { recursive: true });
  const original = await fs.readFile(new URL('../tools/qa/runtime.mjs', import.meta.url), 'utf8');
  const source = explicitUid ? original : ownedUidCensus(original);
  const boundary = uidCensusBoundary;
  assert.equal(source.split(boundary).length, 2, 'one OS adapter boundary');
  await fs.writeFile(path.join(tools, 'runtime.mjs'), source.replace(boundary, typeof adapter === 'function' ? adapter(root) : adapter));
  await fs.copyFile(new URL('../tools/qa/ownership.mjs', import.meta.url), path.join(tools, 'ownership.mjs'));
  await fs.copyFile(new URL('../tools/qa/chrome-exit.mjs', import.meta.url), path.join(tools, 'chrome-exit.mjs'));
  await fs.copyFile(new URL('../tools/qa/profiles-exit.mjs', import.meta.url), path.join(tools, 'profiles-exit.mjs'));
  const runtimeUrl = pathToFileURL(path.join(tools, 'runtime.mjs')).href;
  return { root, runtimeUrl, ...await import(runtimeUrl) };
}

const slowCensus = root => {
  // Delay the intended pending lookup; separate tests own cleanup deadline saturation.
  const code = `const fs=require('node:fs'),marker=${JSON.stringify(path.join(root, 'first-query'))};const first=!fs.existsSync(marker);fs.writeFileSync(marker,'started');setTimeout(()=>require('node:child_process').execFile('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,lstart=,command='],(error,out,err)=>{process.stdout.write(out);process.stderr.write(err);process.exitCode=error?1:0}),first?200:0)`;
  return `process.execPath, ['-e', ${JSON.stringify(code)}]`;
};

for (const state of ['?E', 'S']) for (const mode of ['absent', 'survives', 'changed', 'zombie', 'state', 'placeholder', 'parent', 'group', 'birth', 'uid', 'foreign-uid', 'args', 'path', 'binary', 'unobserved', 'final-only', 'unknown', 'not-vite', 'parent-dead', 'parent-uid', 'later-parent', 'later-uid', 'later-birth', 'later-group', 'later-binary']) test(`owned esbuild exiting service ${state} ${mode} requires later independent termination without signalling`, async (t) => {
  const { root, processOwner, hash } = await censusFixture(t, root => {
    const code = `const fs=require('node:fs'),m=JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root, 'esbuild-census.json'))})),phase=process.argv[1];let child=m.live,parent=m.parent;if(phase.startsWith('cleanup-')){child=phase==='cleanup-initial'?m.exiting:m.later;if(phase!=='cleanup-initial')parent=m.mode==='later-parent'?m.parent.replace(' build',' preview'):'';if(phase==='cleanup-pre-kill'&&m.mode==='later-binary'){fs.renameSync(m.binary,m.binary+'.old');fs.writeFileSync(m.binary,'#!/bin/sh\\nexit 1\\n',{mode:0o755})}if(m.mode==='final-only'){child=phase==='cleanup-final'?m.exiting:'';parent=phase==='cleanup-final'?m.parent:''}if(m.mode==='unknown'&&phase!=='cleanup-initial'){console.log('malformed');process.exit(0)}}console.log([m.owner,parent,child].filter(Boolean).join('\\n'))`;
    return `process.execPath, ['-e', ${JSON.stringify(code)}, phase]`;
  }, true);
  const binary = path.join(root, 'node_modules/@esbuild/darwin-arm64/bin/esbuild');
  await fs.mkdir(path.dirname(binary), { recursive: true });
  await fs.writeFile(binary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const frame = path.join(root, 'esbuild-census.json');
  const ownerRow = (await promisify(execFile)('/bin/ps', ['-p', String(process.pid), '-o', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='])).stdout.trim();
  await fs.writeFile(frame, JSON.stringify({ owner: ownerRow, mode }));
  const owner = processOwner(root, process.env);
  const vite = path.join(root, 'node_modules/vite/bin/vite.js');
  await fs.mkdir(path.dirname(vite), { recursive: true });
  await fs.writeFile(vite, "console.log('ready');setInterval(()=>{},1000)");
  const anchor = owner.start(process.execPath, mode === 'not-vite' ? ['-e', "console.log('ready');setInterval(()=>{},1000)"] : [vite, 'build']);
  try {
    await once(anchor.child.stdout, 'data', { signal: AbortSignal.timeout(2000) }); await anchor.inspected;
    const parent = (await promisify(execFile)('/bin/ps', ['-p', String(anchor.pid), '-o', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='])).stdout.trim();
    // Replay both post-BF S/(esbuild) failures and the earlier ?E exit, with isolated PIDs.
    const pid = 1073741700, started = 'Sat Nov 14 11:27:50 2026', uid = process.getuid();
    const live = `${pid} ${anchor.pid} ${anchor.pid} S ${started} ${mode === 'foreign-uid' ? uid + 1 : uid} ${mode === 'path' ? binary.replace('/@esbuild/', '/foreign/') : binary} --service=0.28.2 --ping${mode === 'args' ? ' --other' : ''}`;
    const exiting = `${pid} ${mode === 'parent' ? 1 : anchor.pid} ${mode === 'group' ? pid : anchor.pid} ${mode === 'state' ? 'R' : state} ${mode === 'birth' ? 'Sat Nov 14 11:27:49 2026' : started} ${['uid', 'foreign-uid'].includes(mode) ? uid + 1 : uid} ${mode === 'placeholder' ? '(esbuild-other)' : '(esbuild)'}`;
    assert.equal(hash('(esbuild)'), '0c597cc6e8babbe0b62c985ff45b061a93d759a1571f582fe2ac94a455e04da1');
    const model = { owner: ownerRow, parent, live: mode === 'unobserved' ? '' : live, exiting, mode,
      binary,
      later: mode === 'survives' ? exiting : mode === 'changed' ? live : mode === 'zombie' || mode.startsWith('later-') ? exiting.replace(` ${state} `, ' Z ')
        .replace(`${started} ${uid} `, `${mode === 'later-birth' ? 'Sat Nov 14 11:27:49 2026' : started} ${mode === 'later-uid' ? uid + 1 : uid} `)
        .replace(`${pid} ${anchor.pid} ${anchor.pid} `, `${pid} ${anchor.pid} ${mode === 'later-group' ? pid : anchor.pid} `) : '' };
    await fs.writeFile(frame, JSON.stringify(model));
    await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
    if (mode === 'binary') { await fs.rename(binary, binary + '.old'); await fs.writeFile(binary, '#!/bin/sh\nexit 1\n', { mode: 0o755 }); }
    if (mode === 'parent-uid') model.parent = parent.replace(` ${uid} ${process.execPath} `, ` ${uid + 1} ${process.execPath} `);
    if (mode === 'parent-dead') { const closed = once(anchor.child, 'close'); anchor.child.kill('SIGTERM'); await closed; }
    await fs.writeFile(frame, JSON.stringify(model));
    await owner.cleanup();
    const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
    const transitions = receipt.inspection.identity_transitions ?? [];
    const retired = transitions.find(row => row.pid === pid && row.kind === 'esbuild_exit_observed');
    if (['absent', 'zombie'].includes(mode)) {
      assert.equal(owner.failure, undefined); assert.equal(owner.cleanupVerified, true);
      const confirmed = transitions.find(row => row.pid === pid && row.kind === 'esbuild_exit_confirmed');
      assert.ok(retired); assert.ok(confirmed.query_id > retired.query_id);
      assert.ok(receipt.stopped.some(row => row.pid === pid && row.terminated && row.state === (mode === 'zombie' ? 'observed-zombie' : 'absent')));
    } else if (mode === 'unobserved') {
      assert.equal(retired, undefined); assert.ok(receipt.stopped.every(row => row.pid !== pid)); assert.ok(owner.failure);
    } else {
      assert.ok(owner.failure, 'surviving, changed or unknown evidence must fail closed');
      assert.equal(transitions.some(row => row.kind === 'esbuild_exit_confirmed'), false);
    }
    const observed = receipt.inspection.queries.find(row => row.phase === 'cleanup-initial');
    assert.ok(receipt.inspection.signals.every(row => row.target !== pid && row.target !== -pid));
    assert.ok(receipt.inspection.signals.every(row => row.at_ms < observed.closed_monotonic_ms || row.target !== -anchor.pid), 'unverifiable service suppresses its group after observation');
    console.log(JSON.stringify({ census_case: 'esbuild-exit', state, mode, failure: owner.failure?.code, complete: owner.cleanupVerified, transitions }));
  } finally {
    await owner.cleanup();
    if (anchor.child.exitCode === null && anchor.child.signalCode === null) { const closed = once(anchor.child, 'close'); anchor.child.kill('SIGKILL'); await closed; }
  }
});
const deferredFrameCensus = root => {
  const code = `const fs=require('node:fs'),frame=fs.readFileSync(${JSON.stringify(path.join(root, 'frame'))},'utf8');if(frame!=='REAL')fs.writeFileSync(${JSON.stringify(path.join(root, 'frame-read.json'))},JSON.stringify({exiting:frame.includes(' ?Es ')}));setTimeout(()=>{if(frame==='REAL')require('node:child_process').execFile('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,lstart=,command='],(error,out)=>{process.stdout.write(out);process.exitCode=error?1:0});else process.stdout.write(frame)},150)`;
  return `process.execPath, ['-e', ${JSON.stringify(code)}]`;
};

test('async census accepts a real slow table, coalesces concurrent starts and keeps timers responsive', async (t) => {
  const { root, processOwner } = await censusFixture(t, slowCensus);
  const owner = processOwner(root, process.env); t.after(() => owner.cleanup());
  let timerAt;
  const started = performance.now();
  const timer = setTimeout(() => { timerAt = performance.now(); }, 20);
  const children = [owner.start(process.execPath, ['-e', 'process.exit(0)']), owner.start(process.execPath, ['-e', 'process.exit(0)'])];
  await Promise.all(children.map(child => Promise.all([child.done, child.inspected])));
  clearTimeout(timer);
  assert.ok(timerAt && timerAt - started < 150, `timer latency ${timerAt - started}`);
  await owner.cleanup();
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
  console.log(JSON.stringify({ census_case: 'slow', timer_latency_ms: timerAt - started, ...receipt }));
  assert.equal(owner.failure, undefined);
  assert.equal(owner.cleanupVerified, true);
  assert.ok(receipt.inspection.queries.some(query => query.duration_ms > 150 && query.duration_ms < 500));
  for (let index = 1; index < receipt.inspection.queries.length; index += 1) {
    const previous = receipt.inspection.queries[index - 1], current = receipt.inspection.queries[index];
    assert.ok(Date.parse(current.started_at) + 2 >= Date.parse(previous.started_at) + previous.duration_ms, 'census queries never overlap');
  }
  assert.ok(receipt.inspection.queries.every(query => query.reaped));
  assert.ok(receipt.cleanup_duration_ms <= 1500);
});

for (const [code, adapter] of [
  ['ETIMEDOUT', `process.execPath, ['-e', 'setTimeout(()=>{},800)']`],
  ['EPERM', `process.execPath, ['-e', 'console.error("ps: Operation not permitted");process.exitCode=1']`],
  ['MISSING_OWNER', `process.execPath, ['-e', 'console.log("1073741823 1 1073741823 S Fri Nov 6 01:00:00 2026 fixture")']`],
  ['MALFORMED', `process.execPath, ['-e', 'console.log("truncated row")']`],
]) test(`census ${code} latches failure and refuses to certify unavailable final state`, async (t) => {
  const { root, processOwner } = await censusFixture(t, adapter);
  const owner = processOwner(root, process.env); t.after(() => owner.cleanup());
  await assert.rejects(owner.execute(process.execPath, ['-e', 'process.exit(0)']), { name: 'QaProcessError', code });
  await owner.cleanup();
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
  console.log(JSON.stringify({ census_case: code, ...receipt }));
  assert.equal(owner.failure.code, code);
  assert.equal(owner.cleanupVerified, false);
  assert.equal(receipt.complete, false);
  assert.ok(receipt.inspection.failures.some(failure => failure.code === code));
  assert.ok(receipt.inspection.queries.every(query => query.reaped));
  assert.ok(receipt.cleanup_duration_ms <= 1500, receipt.cleanup_duration_ms);
  assert.equal(receipt.inspection.queries.filter(query => query.phase === 'cleanup-final').length, 1);
});

for (const [label, extraHold, expectPending] of [['near-deadline', 20, false], ['over-deadline', 350, true]]) {
  test(`census ${label} close remains bounded and records actual helper state`, { timeout: 10000 }, async (t) => {
    const { root, processOwner } = await censusFixture(t, root => {
      const journal = path.join(root, 'pipe-holders.jsonl');
      const holder = `const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(journal)},JSON.stringify({pid:process.pid,event:'started'})+'\\n');setTimeout(()=>fs.appendFileSync(${JSON.stringify(journal)},JSON.stringify({pid:process.pid,event:'ended'})+'\\n'),Number(process.argv[1])+${extraHold})`;
      const adapter = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(holder)},process.argv[1]],{stdio:['ignore',1,2]});setInterval(()=>{},1000)`;
      return `process.execPath, ['-e', ${JSON.stringify(adapter)}, String(timeout)]`;
    });
    const owner = processOwner(root, process.env); t.after(() => owner.cleanup());
    await assert.rejects(owner.execute(process.execPath, ['-e', 'process.exit(0)']), { code: 'ETIMEDOUT' });
    await owner.cleanup();
    const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
    console.log(JSON.stringify({ census_case: label, ...receipt }));
    assert.equal(owner.failure.code, 'ETIMEDOUT', 'first failure is retained');
    assert.equal(owner.cleanupVerified, false, 'an unavailable final census cannot certify cleanup');
    assert.ok(receipt.cleanup_duration_ms < 1600, 'absolute1500ms deadline plus observed scheduler delay remains inside wrapper2000ms');
    assert.ok(receipt.inspection.queries.filter(query => query.phase.startsWith('cleanup-')).length <= 3);
    assert.equal(receipt.stopped.some(row => row.state === 'census-helper-unreaped'), expectPending);
    if (!expectPending) assert.ok(receipt.inspection.queries.every(query => query.reaped));
    else assert.ok(receipt.inspection.failures.some(failure => failure.code === 'QUERY_REAP_UNVERIFIED'));
    // These controlled pipe holders self-terminate; they model delayed close, not ps descendants.
    const journal = path.join(root, 'pipe-holders.jsonl');
    await waitFor(async () => {
      const rows = (await fs.readFile(journal, 'utf8')).trim().split('\n').map(row => JSON.parse(row));
      return rows.filter(row => row.event === 'started').every(row => rows.some(ended => ended.pid === row.pid && ended.event === 'ended'));
    });
    const rows = (await fs.readFile(journal, 'utf8')).trim().split('\n').map(row => JSON.parse(row));
    await waitFor(() => rows.filter(row => row.event === 'started').every(row => {
      try { process.kill(row.pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    }));
    console.log(JSON.stringify({ census_case: `${label}-pipe-holder-teardown`, rows }));
  });
}

test('census identity reuse and unavailable tables never authorize foreign signals', async (t) => {
  const { root } = await fixture(t);
  await fs.mkdir(path.join(root, 'tools/qa'), { recursive: true });
  await fs.copyFile(new URL('../tools/qa/profiles-exit.mjs', import.meta.url), path.join(root, 'tools/qa/profiles-exit.mjs'));
  const result = await verifyProcessIdentityBoundary(root);
  console.log(JSON.stringify({ census_case: 'foreign-display-boundaries', results: result.results.map(({ stopped, ...row }) => row), fixture_teardown: result.fixture_teardown }));
  assert.equal(result.results.length, 21);
  assert.ok(result.results.every(row => row.foreign_survived));
  assert.ok(result.results.every(row => row.cleanup_unverified === !['zombie', 'display-worker-unowned'].includes(row.phase)));
});

for (const [label, filename, args] of [
  ['eval', null, []],
  ['storage', 'storage.mjs', ['run', '--category', 'manual']],
  ['quota', 'owned-descendants.mjs', ['quota']],
  ['cancel', 'owned-descendants.mjs', ['cancel']],
  ['failure', 'owned-descendants.mjs', ['failure']],
  ['authority', 'authority-consumer.mjs', []],
  ['positional-arguments', 'ordinary-script.mjs', ['first', '--extra', 'last']],
]) test(`derived display for a real owned Node ${label} retains its full pin and cleanup authority`, { timeout: 10000 }, async (t) => {
  const { root, processOwner } = await censusFixture(t, root => {
    const code = `require('node:child_process').execFile('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,lstart=,command='],(error,out)=>{const fs=require('node:fs'),p=${JSON.stringify(path.join(root, 'display-pid'))};if(fs.existsSync(p)){const pid=Number(fs.readFileSync(p,'utf8'));out=out.split('\\n').map(line=>{const m=line.trim().match(/^(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(\\S+\\s+\\S+\\s+\\d+\\s+\\S+\\s+\\d+)\\s+(.*)$/);return m&&Number(m[1])===pid&&!m[4].startsWith('Z')?m.slice(1,6).join(' ')+' (node)':line}).join('\\n')}process.stdout.write(out);process.exitCode=error?1:0})`;
    return `process.execPath, ['-e', ${JSON.stringify(code)}]`;
  });
  const owner = processOwner(root, process.env); t.after(() => owner.cleanup());
  const childCode = `const nonce=${JSON.stringify(randomUUID())};process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)`;
  if (filename) await fs.writeFile(path.join(root, filename), childCode);
  const childArgs = filename ? [path.join(root, filename), ...args] : ['-e', childCode];
  const rootCode = `process.on('SIGTERM',()=>{});const c=require('node:child_process').spawn(process.execPath,${JSON.stringify(childArgs)},{stdio:['ignore','pipe','inherit']});c.stdout.once('data',()=>console.log(JSON.stringify({child:c.pid})));setInterval(()=>{},1000)`;
  const anchor = owner.start(process.execPath, ['-e', rootCode]);
  const [message] = await once(anchor.child.stdout, 'data', { signal: AbortSignal.timeout(2000) });
  const childPid = JSON.parse(message.toString()).child;
  await anchor.inspected;
  await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
  await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
  const actualCommand = (await promisify(execFile)('/bin/ps', ['-p', String(childPid), '-o', 'command='], { timeout: 500, detached: true })).stdout.trim();
  console.log(JSON.stringify({ census_case: 'owned-node-before-display', label, child_pid: childPid, actual_command: actualCommand }));
  try {
    await fs.writeFile(path.join(root, 'display-pid'), String(childPid));
    await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
    assert.doesNotThrow(() => process.kill(childPid, 0), 'S/R placeholder remains actually alive');
  } finally {
    await owner.cleanup();
    console.log(JSON.stringify({ census_case: 'owned-node-finally', label, child_pid: childPid, receipt: JSON.parse(await fs.readFile(path.join(root, 'descendants.json'))) }));
    assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });
  }
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
  console.log(JSON.stringify({ census_case: 'owned-live-display', label, child_pid: childPid, actual_command: actualCommand, ...receipt }));
  assert.equal(owner.failure, undefined);
  assert.equal(owner.cleanupVerified, true);
  assert.ok(receipt.inspection.identity_transitions.some(row => row.pid === childPid && row.kind === 'display_placeholder'));
  const stopped = receipt.stopped.find(row => row.pid === childPid);
  assert.equal(stopped.terminated, true);
  assert.equal(stopped.observed_identity.endsWith(actualCommand), true);
  assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });
});

const observedHelperRoles = [
  { family: 'base', executable: 'Google Chrome Helper (Aperitif)', type: 'utility' },
  { family: 'gpu', executable: 'Google Chrome Helper (Aperitif GPU)', type: 'gpu-process' },
  { family: 'renderer', executable: 'Google Chrome Helper (Aperitif Renderer)', type: 'renderer' },
  { family: 'alerts', executable: 'Google Chrome Helper (Aperitif Alerts)', type: 'utility' },
];
const helperCases = [
  ...['valid', 'other-helper', 'other-version', 'foreign-bundle', 'path-prefix', 'wrong-type', 'first-option', 'wrong-id', 'wrong-executable', 'mismatched-version', 'changed-birth', 'changed-parent', 'changed-group', 'missing-browser', 'stale-browser', 'foreign-browser', 'broken-chain', 'unowned', 'wrong-display', 'cross-utility', 'unobserved-helper'].map(mode => ({ mode, ...observedHelperRoles[3] })),
  ...observedHelperRoles.slice(0, 3).map(role => ({ mode: 'valid', ...role })),
  ...observedHelperRoles.flatMap(role => ['utility', 'gpu-process', 'renderer'].filter(type => type !== role.type).map(wrongType => ({ mode: 'wrong-pair', wrongType, ...role }))),
];
for (const { mode, family, executable, type, wrongType } of helperCases) test(`selected Chrome helper ${family} ${mode}${wrongType ?? ''} preserves exact provenance and browser authority`, { timeout: 15000 }, async (t) => {
  const root = await temporaryRoot();
  const realApp = '/Applications/Google Chrome.app', xml = await fs.readFile(path.join(realApp, 'Contents/Info.plist'), 'utf8');
  let app = realApp;
  const version = xml.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)[1];
  if (['wrong-id', 'wrong-executable', 'mismatched-version'].includes(mode)) {
    app = path.join(root, 'Selected Chrome.app');
    const relative = path.join('Contents/Frameworks/Google Chrome Framework.framework/Versions', version, 'Helpers/Google Chrome Helper (Aperitif Alerts).app/Contents');
    await fs.mkdir(path.join(app, relative, 'MacOS'), { recursive: true }); await fs.mkdir(path.join(app, 'Contents/MacOS'), { recursive: true });
    await fs.writeFile(path.join(app, 'Contents/Info.plist'), xml);
    let info = await fs.readFile(path.join(realApp, relative, 'Info.plist'), 'utf8');
    if (mode === 'wrong-id') info = info.replace('<string>com.google.Chrome.framework.AlertNotificationService</string>', '<string>com.foreign.Alert</string>');
    if (mode === 'wrong-executable') info = info.replace(/(<key>CFBundleExecutable<\/key>\s*<string>)[^<]+/, '$1' + 'Other Helper');
    if (mode === 'mismatched-version') info = info.replace(/(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+/, '$1' + '0.0.0.0');
    await fs.writeFile(path.join(app, relative, 'Info.plist'), info);
    await fs.writeFile(path.join(app, 'Contents/MacOS/Google Chrome'), 'fixture executable metadata only', { mode: 0o755 });
    await fs.writeFile(path.join(app, relative, 'MacOS/Google Chrome Helper (Aperitif Alerts)'), 'fixture executable metadata only', { mode: 0o755 });
  }
  const browser = await fs.realpath(path.join(app, 'Contents/MacOS/Google Chrome'));
  const helper = await fs.realpath(path.join(app, 'Contents/Frameworks/Google Chrome Framework.framework/Versions', version, `Helpers/${executable}.app/Contents/MacOS/${executable}`));
  let learned = helper + ' --type=' + type + ' --fixture';
  if (mode === 'wrong-pair') learned = helper + ' --type=' + wrongType;
  if (mode === 'unobserved-helper') learned = helper.replaceAll('Aperitif Alerts', 'Unobserved') + ' --type=utility';
  if (mode === 'other-helper') learned = helper.replaceAll('Aperitif Alerts', 'Aperitif Renderer') + ' --type=utility --fixture';
  if (mode === 'other-version') learned = helper.replace('/Versions/' + version + '/', '/Versions/0.0.0.0/') + ' --type=utility';
  if (mode === 'foreign-bundle') learned = helper.replace(realApp, '/foreign/Google Chrome.app') + ' --type=utility';
  if (mode === 'path-prefix') learned = helper + '-other --type=utility';
  if (mode === 'wrong-type') learned = helper + ' --type=utility-other';
  if (mode === 'first-option') learned = helper + ' --other --type=utility';
  const model = path.join(root, 'model.json'); let owner, anchor, childPid, realChildPid, foreign;
  const writeModel = async display => { await fs.writeFile(model + '.next', JSON.stringify({ browser: anchor.pid, helper: childPid, display, mode })); await fs.rename(model + '.next', model); };
  t.after(async () => {
    if (owner) await owner.cleanup();
    if (anchor) await anchor.done;
    if (foreign && foreign.exitCode === null && foreign.signalCode === null) { const closed = once(foreign, 'close'); foreign.kill('SIGTERM'); await closed; }
    if (realChildPid) assert.throws(() => process.kill(realChildPid, 0), { code: 'ESRCH' });
    const receipt = path.join(root, 'descendants.json'); if (await exists(receipt)) console.log(JSON.stringify({ mode, census_case: 'selected-alert-finally', helper, browser, child_pid: childPid, adapter: 'Only known process argv/display; actual PID parent/group/birth and final absence come from native ps', receipt: JSON.parse(await fs.readFile(receipt, 'utf8')) }));
    if (childPid) assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, 'tools/qa'), { recursive: true });
  let source = await fs.readFile(new URL('../tools/qa/runtime.mjs', import.meta.url), 'utf8');
  if (app !== realApp) source = source.replace("const selectedApp = '/Applications/Google Chrome.app';", `const selectedApp = ${JSON.stringify(app)};`);
  const proxy = `require('node:child_process').execFile('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,lstart=,command='],(error,out)=>{const fs=require('node:fs'),file=${JSON.stringify(model)};if(fs.existsSync(file)){const a=JSON.parse(fs.readFileSync(file));out=out.split('\\n').map(line=>{const m=line.trim().match(/^(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(\\S+\\s+\\S+\\s+\\d+\\s+\\S+\\s+\\d+)\\s+(.*)$/);if(!m)return line;if(Number(m[1])===a.browser){if(a.display&&a.mode==='missing-browser')return '';m[6]=${JSON.stringify(browser + ' --fixture')};if(a.display&&a.mode==='stale-browser')m[5]='Fri Nov 6 01:00:00 2000';if(a.display&&a.mode==='foreign-browser')m[6]='/foreign/Google Chrome --fixture';if(a.display&&a.mode==='broken-chain')m[2]='1';}if(Number(m[1])===a.helper){if(a.mode==='unowned'&&!a.display)return line;m[2]=String(a.browser);m[3]=String(a.browser);m[6]=a.display?(a.mode==='cross-utility'?${JSON.stringify(helper.replaceAll('Aperitif Alerts', 'Aperitif') + ' --type=utility --fixture')}:a.mode==='wrong-display'?'(Google Chrome Ha)':'(Google Chrome He)'):${JSON.stringify(learned)};if(a.display){m[4]='S';if(a.mode==='changed-birth')m[5]='Fri Nov 6 01:00:00 2000';if(a.mode==='changed-parent')m[2]='1';if(a.mode==='changed-group')m[3]='0';}}return m.slice(1).join(' ')}).filter(Boolean).reverse().join('\\n')}else out=out.split('\\n').filter(line=>Number(line.trim().split(/\\s+/)[0])===${process.pid}).join('\\n');process.stdout.write(out);process.exitCode=error?1:0})`;
  source = ownedUidCensus(source).replace(uidCensusBoundary, `process.execPath, ['-e', ${JSON.stringify(proxy)}]`);
  await fs.writeFile(path.join(root, 'tools/qa/runtime.mjs'), source);
  await fs.copyFile(new URL('../tools/qa/ownership.mjs', import.meta.url), path.join(root, 'tools/qa/ownership.mjs'));
  await fs.copyFile(new URL('../tools/qa/chrome-exit.mjs', import.meta.url), path.join(root, 'tools/qa/chrome-exit.mjs'));
  await fs.copyFile(new URL('../tools/qa/profiles-exit.mjs', import.meta.url), path.join(root, 'tools/qa/profiles-exit.mjs'));
  const { processOwner } = await import(pathToFileURL(path.join(root, 'tools/qa/runtime.mjs')).href);
  owner = processOwner(root, process.env);
  const code = `const{spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',"console.log('ready');setInterval(()=>{},1000)"],{stdio:['ignore','pipe','inherit']});c.stdout.once('data',()=>console.log(JSON.stringify({child:c.pid})));process.on('SIGTERM',()=>{c.once('close',()=>process.exit(0));c.kill('SIGTERM')});setInterval(()=>{},1000)`;
  anchor = owner.start(process.execPath, ['-e', code]);
  const [message] = await once(anchor.child.stdout, 'data', { signal: AbortSignal.timeout(2000) }); realChildPid = JSON.parse(message.toString()).child;
  if (mode !== 'valid') { foreign = spawn(process.execPath, ['-e', "console.log('ready');setInterval(()=>{},1000)"], { stdio: ['ignore','pipe','ignore'] }); await once(foreign.stdout, 'data'); }
  childPid = foreign?.pid ?? realChildPid;
  await writeModel(false);
  await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
  await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
  await writeModel(true);
  let rejection; try { await owner.execute(process.execPath, ['-e', 'process.exit(0)']); } catch (error) { rejection = error; }
  assert.doesNotThrow(() => process.kill(childPid, 0));
  if (mode === 'valid' || mode === 'unowned') { assert.equal(rejection, undefined); await writeModel(false); }
  else { assert.equal(owner.failure?.code, 'IDENTITY_MISMATCH'); assert.ok(rejection); }
  await owner.cleanup();
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json'), 'utf8'));
  if (mode === 'valid') {
    assert.equal(owner.failure, undefined); assert.equal(owner.cleanupVerified, true);
    assert.ok(receipt.inspection.identity_transitions.some(row => row.pid === childPid && row.display_placeholder === '(Google Chrome He)'));
    assert.equal(receipt.stopped.find(row => row.pid === childPid).observed_identity.endsWith(helper + ' --type=' + type + ' --fixture'), true);
    assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });
  } else {
    assert.doesNotThrow(() => process.kill(foreign.pid, 0), 'foreign fixture must survive all owner signals');
    assert.ok(receipt.inspection.signals.every(row => row.target !== foreign.pid && row.target !== -foreign.pid));
    if (mode === 'unowned') { assert.equal(owner.cleanupVerified, true); assert.equal(receipt.stopped.some(row => row.pid === foreign.pid), false); }
    if (app !== realApp) assert.equal(receipt.inspection.chrome_alert_helper.available, false);
  }
});

for (const variant of ['first-pass', 'last-pass', 'clean']) test(`storage preserves structured unsafe observations from ${variant}`, async (t) => {
  const { root, storage } = await fixture(t, { pollIntervalMs: 20, shutdownGraceMs: 100 });
  const real = Object.fromEntries(['readdir', 'lstat', 'statfs', 'unlink', 'symlink', 'readlink'].map(key => [key, nativeFs[key].bind(nativeFs)]));
  let visits = 0, target, inode, removed = false, childPid; const observations = [];
  const retire = async () => { if (!target || removed) return; const stat = await real.lstat(target); assert.equal(stat.ino, inode); assert.equal(await real.readlink(target), 'fixture-unopened-target'); await real.unlink(target); removed = true; };
  nativeFs.readdir = async (dir, ...args) => {
    if (typeof dir === 'string' && dir.startsWith(root + '/.artifacts/runs/') && path.basename(dir) === 'runtime') {
      let ready; try { ready = JSON.parse(await fs.readFile(path.join(dir, 'ready.json'), 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (ready) { childPid = ready.pid; visits += 1; if (visits === (variant === 'first-pass' ? 1 : variant === 'last-pass' ? 3 : -1)) { target = path.join(dir, 'transient-unsafe'); await real.symlink('fixture-unopened-target', target); inode = (await real.lstat(target)).ino; } }
    }
    return await real.readdir(dir, ...args);
  };
  nativeFs.statfs = async (dir, ...args) => { if (variant === 'first-pass' && dir === root) await retire(); return await real.statfs(dir, ...args); };
  nativeFs.readlink = async (file, ...args) => {
    const literal = await real.readlink(file, ...args);
    if (file === target) {
      const stat = await real.lstat(file);
      observations.push({ visit: visits, dev: stat.dev, ino: stat.ino, literal });
      // Keep the exact fixture alive through unused sibling prefetch until unsafe capture observes it.
      if (variant === 'last-pass' && visits === 3) await retire();
    }
    return literal;
  };
  syncBuiltinESMExports();
  let result;
  try {
    const env = { ...process.env, ASSET_LOADER_EVIDENCE_ROOT: undefined, ASSET_PIPELINE_EVIDENCE_ROOT: undefined };
    result = await storage.run([process.execPath, '-e', 'const f=require("node:fs"),p=require("node:path");f.writeFileSync(p.join(process.env.TMPDIR,"ready.json"),JSON.stringify({pid:process.pid}));setTimeout(()=>{},250)'], { category: 'manual', env });
  } finally { await retire(); for (const [key, fn] of Object.entries(real)) nativeFs[key] = fn; syncBuiltinESMExports(); }
  console.log(JSON.stringify({ storage_scan_case: variant, result, observations, removed, child_pid: childPid }));
  assert.throws(() => process.kill(childPid, 0), { code: 'ESRCH' });
  assert.equal(await exists(path.join(result.directory, 'runtime')), false);
  if (variant === 'clean') { assert.equal(result.exitCode, 0); assert.equal(result.marker.status, 'success'); assert.equal(observations.length, 0); }
  else { assert.equal(observations.length, 1); assert.notEqual(result.exitCode, 0); assert.equal(result.marker.status, 'failed'); assert.match(result.marker.reason, /Managed area contains symlinks or special entries/); assert.equal(result.marker.unsafeDiagnostics.entries.some(entry => entry.ino === inode), true); }
});

test('the actual installed positional Playwright worker retains its full pin through a live display change', { timeout: 15000 }, async (t) => {
  const root = await temporaryRoot();
  const selectedRoot = path.resolve(import.meta.dirname, '..');
  const node = await fs.realpath(process.execPath), entry = await fs.realpath(path.join(selectedRoot, 'node_modules/playwright/lib/worker/workerProcessEntry.js'));
  const cli = path.join(selectedRoot, 'node_modules/@playwright/test/cli.js');
  const release = path.join(root, 'release'), ready = path.join(root, 'worker.json');
  let owner, anchor, workerPid;
  t.after(async () => {
    await fs.writeFile(release, 'fixture cleanup');
    if (owner) await owner.cleanup();
    if (anchor) await anchor.done;
    const receipt = path.join(root, 'descendants.json'); if (await exists(receipt)) console.log(JSON.stringify({ census_case: 'actual-worker-finally', node, entry, worker_pid: workerPid, receipt: JSON.parse(await fs.readFile(receipt, 'utf8')) }));
    if (workerPid) assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' });
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(root, 'tools/qa'), { recursive: true });
  let source = await fs.readFile(new URL('../tools/qa/runtime.mjs', import.meta.url), 'utf8');
  source = source.replace("export const workspace = resolve(import.meta.dirname, '../..');", `export const workspace = ${JSON.stringify(selectedRoot)};`);
  const proxy = `require('node:child_process').execFile('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,lstart=,command='],(error,out)=>{const fs=require('node:fs'),p=${JSON.stringify(path.join(root, 'display-pid'))};if(fs.existsSync(p)){const pid=Number(fs.readFileSync(p));out=out.split('\\n').map(line=>{const m=line.trim().match(/^(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(\\S+\\s+\\S+\\s+\\d+\\s+\\S+\\s+\\d+)\\s+(.*)$/);return m&&Number(m[1])===pid&&!m[4].startsWith('Z')?m.slice(1,6).join(' ')+' (node)':line}).join('\\n')}process.stdout.write(out);process.exitCode=error?1:0})`;
  source = ownedUidCensus(source).replace(uidCensusBoundary, `process.execPath, ['-e', ${JSON.stringify(proxy)}]`);
  await fs.writeFile(path.join(root, 'tools/qa/runtime.mjs'), source);
  await fs.copyFile(new URL('../tools/qa/ownership.mjs', import.meta.url), path.join(root, 'tools/qa/ownership.mjs'));
  await fs.copyFile(new URL('../tools/qa/chrome-exit.mjs', import.meta.url), path.join(root, 'tools/qa/chrome-exit.mjs'));
  await fs.copyFile(new URL('../tools/qa/profiles-exit.mjs', import.meta.url), path.join(root, 'tools/qa/profiles-exit.mjs'));
  await fs.writeFile(path.join(root, 'playwright.config.cjs'), `module.exports={testDir:${JSON.stringify(root)},testMatch:'worker.spec.cjs',outputDir:${JSON.stringify(path.join(root, 'results'))},reporter:'line',timeout:10000,workers:1};`);
  await fs.writeFile(path.join(root, 'worker.spec.cjs'), `const{test}=require(${JSON.stringify(path.join(selectedRoot, 'node_modules/@playwright/test/index.js'))});const fs=require('node:fs');test('owned worker only, no browser',async()=>{fs.writeFileSync(${JSON.stringify(ready)},JSON.stringify({pid:process.pid}));while(!fs.existsSync(${JSON.stringify(release)}))await new Promise(resolve=>setTimeout(resolve,20));});`);
  const { processOwner } = await import(pathToFileURL(path.join(root, 'tools/qa/runtime.mjs')).href);
  owner = processOwner(root, process.env);
  anchor = owner.start(node, [cli, 'test', '--config', path.join(root, 'playwright.config.cjs'), '--workers=1']);
  await waitFor(() => exists(ready)); workerPid = JSON.parse(await fs.readFile(ready, 'utf8')).pid;
  const actual = (await promisify(execFile)('/bin/ps', ['-p', String(workerPid), '-o', 'command='], { timeout: 500, detached: true })).stdout.trim();
  assert.equal(actual, `${node} ${entry}`);
  console.log(JSON.stringify({ census_case: 'actual-worker-before-display', node, entry, worker_pid: workerPid, actual_command: actual, browser_launched: false }));
  await owner.execute(node, ['-e', 'process.exit(0)']);
  await fs.writeFile(path.join(root, 'display-pid'), String(workerPid));
  await owner.execute(node, ['-e', 'process.exit(0)']);
  assert.doesNotThrow(() => process.kill(workerPid, 0), 'the controlled display still represents a live real worker');
  await fs.writeFile(release, 'normal worker completion');
  assert.equal(await anchor.done, 0);
  await owner.cleanup();
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json'), 'utf8'));
  console.log(JSON.stringify({ census_case: 'actual-installed-positional-worker', node, entry, actual_command: actual, worker_pid: workerPid, browser_launched: false, ...receipt }));
  assert.equal(owner.failure, undefined); assert.equal(owner.cleanupVerified, true);
  assert.equal(receipt.stopped.find(row => row.pid === workerPid).observed_identity.endsWith(actual), true);
  assert.ok(receipt.inspection.identity_transitions.some(row => row.pid === workerPid && row.kind === 'display_placeholder'));
  assert.throws(() => process.kill(workerPid, 0), { code: 'ESRCH' });
});

for (const timing of ['inside', 'inside-Rs', 'inside-S', 'inside-pending-live', 'inside-pending-foreign', 'inside-stable-Z', 'inside-foreign-Z', 'outside']) test(`direct root close ${timing} exact query preserves exit verification boundary`, { timeout: 10000 }, async (t) => {
  const { root, processOwner } = await censusFixture(t, deferredFrameCensus);
  const frame = path.join(root, 'frame'); await fs.writeFile(frame, 'REAL');
  const owner = processOwner(root, process.env); t.after(() => owner.cleanup());
  const anchor = owner.start(process.execPath, ['-e', "process.on('SIGTERM',()=>process.exit(0));console.log('ready');setInterval(()=>{},1000)"]);
  await once(anchor.child.stdout, 'data', { signal: AbortSignal.timeout(2000) }); await anchor.inspected;
  const lines = (await promisify(execFile)('/bin/ps', ['-p', `${process.pid},${anchor.pid}`, '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { timeout: 2000 })).stdout.trim().split('\n');
  const ownerRow = lines.find(line => Number(line.trim().split(/\s+/)[0]) === process.pid);
  const rootRow = lines.find(line => Number(line.trim().split(/\s+/)[0]) === anchor.pid).trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
  const displayState = timing === 'inside-Rs' ? 'Rs' : timing === 'inside-S' ? 'S' : '?Es';
  const exiting = `${rootRow[1]} ${rootRow[2]} ${rootRow[3]} ${displayState} ${rootRow[5]} (node)`;
  if (timing === 'outside') {
    const closed = once(anchor.child, 'close'); anchor.child.kill('SIGTERM'); await closed;
    await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
  }
  await fs.writeFile(frame, `${ownerRow}\n${exiting}`);
  const next = owner.start(process.execPath, ['-e', 'process.exit(0)']);
  await waitFor(() => exists(path.join(root, 'frame-read.json')));
  let rejection;
  if (timing !== 'outside') {
    const closed = once(anchor.child, 'close'); anchor.child.kill('SIGTERM'); await closed;
    const later = owner.start(process.execPath, ['-e', 'process.exit(0)']);
    await Promise.all([next.inspected, later.inspected, later.done]);
    assert.equal(owner.failure, undefined);
  } else {
    try { await next.inspected; await owner.execute(process.execPath, ['-e', 'process.exit(0)']); }
    catch (reason) { rejection = reason; }
  }
  let foreign;
  const pending = timing.includes('pending-') || timing === 'inside-foreign-Z';
  if (timing === 'inside-pending-live') {
    foreign = spawn(process.execPath, ['-e', "console.log('ready');setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'pipe'] });
    const sentinel = foreign;
    t.after(async () => { if (sentinel.exitCode === null && sentinel.signalCode === null) { const closed = once(sentinel, 'close'); sentinel.kill('SIGKILL'); await closed; } });
    await once(foreign.stdout, 'data', { signal: AbortSignal.timeout(2000) });
    const foreignRow = (await promisify(execFile)('/bin/ps', ['-p', String(foreign.pid), '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { timeout: 2000 })).stdout.trim().replace(/^(\d+)\s+\d+/, `$1 ${anchor.pid}`);
    await fs.writeFile(frame, `${ownerRow}\n${lines.find(line => Number(line.trim().split(/\s+/)[0]) === anchor.pid)}\n${foreignRow}`);
  } else if (timing === 'inside-pending-foreign') {
    await fs.writeFile(frame, `${ownerRow}\n${rootRow[1]} ${rootRow[2]} ${rootRow[3]} R Fri Nov 6 01:00:00 2000 foreign-argv`);
  } else if (timing === 'inside-stable-Z' || timing === 'inside-foreign-Z') {
    await fs.writeFile(frame, `${ownerRow}\n${rootRow[1]} ${rootRow[2]} ${timing === 'inside-foreign-Z' ? '0' : rootRow[3]} Z ${rootRow[5]} (node)`);
  } else await fs.writeFile(frame, ownerRow);
  await owner.cleanup(); await next.done;
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
  console.log(JSON.stringify({ census_case: `exit-race-${timing}`, ...receipt }));
  assert.equal(owner.cleanupVerified, !pending);
  if (timing !== 'outside') {
    if (pending) assert.ok(owner.failure);
    else assert.equal(owner.failure, undefined);
    assert.ok(receipt.inspection.identity_transitions.some(row => row.pid === anchor.pid && row.kind === 'exit_raced_observation'));
    assert.ok(receipt.inspection.signals.every(row => row.target !== anchor.pid && row.target !== -anchor.pid));
    if (foreign) {
      assert.doesNotThrow(() => process.kill(foreign.pid, 0), 'pending root cannot authorize a foreign child');
      assert.ok(receipt.stopped.every(row => row.pid !== foreign.pid));
      assert.ok(receipt.inspection.signals.every(row => row.target !== foreign.pid));
    }
  } else { assert.equal(rejection?.code, 'IDENTITY_MISMATCH'); assert.equal(owner.failure.code, 'IDENTITY_MISMATCH'); }
});

for (const mode of ['absence', 'zombie', 'state-S', 'final-only', 'outside', 'live', 'parent', 'group', 'birth', 'suffix', 'version', 'alias-replaced', 'unselected']) test(`registered native Python canonical close ${mode} preserves the direct handle boundary`, { timeout: 15000 }, async (t) => {
  const { root, processOwner } = await censusFixture(t, root => {
    const frame = path.join(root, 'native-frame'), ready = path.join(root, 'native-frame-read.json');
    const code = `const fs=require('node:fs'),phase=process.argv[1],raw=fs.readFileSync(${JSON.stringify(frame)},'utf8'),value=raw==='REAL'?null:JSON.parse(raw);if(value&&(!value.finalOnly||phase==='cleanup-final')){fs.writeFileSync(${JSON.stringify(ready)},JSON.stringify({phase}));setTimeout(()=>process.stdout.write(value.rows),150)}else setTimeout(()=>require('node:child_process').execFile('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,lstart=,command='],(error,out)=>{process.stdout.write(out);process.exitCode=error?1:0}),150)`;
    return `process.execPath, ['-e', ${JSON.stringify(code)}, phase]`;
  });
  const canonical = await fs.realpath(path.resolve(import.meta.dirname, '../backend/.venv/bin/python'));
  const selected = path.join(root, 'backend/.venv/bin/python');
  await fs.mkdir(path.dirname(selected), { recursive: true }); await fs.symlink(canonical, selected);
  const command = mode === 'unselected' ? path.join(root, 'other-python') : selected;
  if (mode === 'unselected') await fs.symlink(canonical, command);
  const frame = path.join(root, 'native-frame'); await fs.writeFile(frame, 'REAL');
  const publish = async value => { await fs.writeFile(frame + '.next', value); await fs.rename(frame + '.next', frame); };
  const owner = processOwner(root, process.env);
  const program = mode === 'final-only' ? "import signal; print('ready',flush=True); signal.signal(signal.SIGTERM,signal.SIG_IGN); signal.pause()" : "import signal,sys; signal.signal(signal.SIGTERM,lambda *_:sys.exit(0)); print('ready',flush=True); signal.pause()";
  const actor = owner.start(command, ['-u', '-c', program]);
  let next;
  try {
    await once(actor.child.stdout, 'data', { signal: AbortSignal.timeout(2000) }); await actor.inspected;
    const lines = (await promisify(execFile)('/bin/ps', ['-p', `${process.pid},${actor.pid}`, '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { timeout: 500, detached: true })).stdout.trim().split('\n');
    const ownerRow = lines.find(line => Number(line.trim().split(/\s+/)[0]) === process.pid);
    const pin = lines.find(line => Number(line.trim().split(/\s+/)[0]) === actor.pid).trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
    const fields = pin.slice(1, 6); fields[3] = mode === 'state-S' ? 'S' : '?Es';
    if (mode === 'parent') fields[1] = '1'; if (mode === 'group') fields[2] = '0'; if (mode === 'birth') fields[4] = 'Fri Nov 6 01:00:00 2000';
    const display = mode === 'version' ? '(python3.14)' : '(' + path.basename(canonical) + (mode === 'suffix' ? '-other' : '') + ')';
    if (mode === 'alias-replaced') { await fs.rename(selected, selected + '.before'); await fs.symlink(await fs.realpath(process.execPath), selected); }
    if (mode === 'outside') { const closed = once(actor.child, 'close'); actor.child.kill('SIGTERM'); await closed; await owner.execute(process.execPath, ['-e', 'process.exit(0)']); }
    const rows = ownerRow + '\n' + fields.join(' ') + ' ' + display;
    await publish(JSON.stringify({ rows, finalOnly: mode === 'final-only' }));
    if (mode === 'final-only') await owner.cleanup();
    else {
      next = owner.start(process.execPath, ['-e', 'process.exit(0)']);
      await waitFor(() => exists(path.join(root, 'native-frame-read.json')));
      if (!['outside', 'live'].includes(mode)) { const closed = once(actor.child, 'close'); actor.child.kill('SIGTERM'); await closed; }
      try { await next.inspected; } catch (error) { assert.equal(error.name, 'QaProcessError'); }
      await publish(mode === 'zombie' ? JSON.stringify({ rows: ownerRow + '\n' + [pin[1], pin[2], pin[3], 'Z', pin[5]].join(' ') + ' ' + display, finalOnly: false }) : 'REAL');
      await owner.cleanup();
    }
    const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
    const transitions = receipt.inspection.identity_transitions?.filter(row => row.pid === actor.pid) ?? [];
    console.log(JSON.stringify({ census_case: 'registered-native-python-close', mode, command, canonical, actual_pin: pin[6], actor_pid: actor.pid, resource: JSON.parse(await fs.readFile(path.join(root, 'processes.json'))).find(row => row.pid === actor.pid), ...receipt }));
    if (['absence', 'zombie', 'state-S'].includes(mode)) {
      assert.equal(owner.failure, undefined); assert.equal(owner.cleanupVerified, true);
      assert.ok(transitions.some(row => row.kind === 'exit_raced_observation'));
      assert.ok(receipt.inspection.signals.every(row => row.target !== actor.pid && row.target !== -actor.pid));
    } else if (mode === 'final-only') {
      assert.equal(owner.cleanupVerified, false); assert.equal(owner.failure.code, 'CLEANUP_UNVERIFIED');
      assert.ok(transitions.some(row => row.kind === 'exit_raced_observation'));
      assert.ok(receipt.stopped.some(row => row.pid === actor.pid && !row.terminated && row.state === 'exit-raced-unverified'));
    } else {
      assert.ok(owner.failure, 'nonqualifying canonical display must fail closed');
      const firstMismatch = receipt.inspection.identity_mismatches.entries.find(row => row.pid === actor.pid);
      assert.ok(firstMismatch);
      assert.ok(!transitions.some(row => row.kind === 'exit_raced_observation' && row.query_id === firstMismatch.query.id));
      assert.ok(receipt.inspection.signals.every(row => row.authority?.source !== 'fresh-owned-ancestry-display-placeholder'));
    }
    assert.throws(() => process.kill(actor.pid, 0), { code: 'ESRCH' });
  } finally {
    await owner.cleanup();
    if (actor.child.exitCode === null && actor.child.signalCode === null) { const closed = once(actor.child, 'close'); actor.child.kill('SIGKILL'); await closed; }
    if (next) await next.done;
    assert.throws(() => process.kill(actor.pid, 0), { code: 'ESRCH' });
  }
});

test('an unregistered native Python canonical display cannot enroll or signal a real foreign sentinel', { timeout: 10000 }, async (t) => {
  const { root, processOwner } = await censusFixture(t, root => `'/bin/cat', [${JSON.stringify(path.join(root, 'unregistered-frame'))}]`);
  const configured = path.join(root, 'backend/.venv/bin/python'), canonical = await fs.realpath(path.resolve(import.meta.dirname, '../backend/.venv/bin/python'));
  await fs.mkdir(path.dirname(configured), { recursive: true }); await fs.symlink(canonical, configured);
  const frame = path.join(root, 'unregistered-frame');
  const foreign = spawn(configured, ['-u', '-c', "import signal; print('ready',flush=True); signal.pause()"], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let owner, anchor;
  try {
    await once(foreign.stdout, 'data', { signal: AbortSignal.timeout(2000) });
    const census = async pids => (await promisify(execFile)('/bin/ps', ['-p', pids.join(','), '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { timeout: 500, detached: true })).stdout.trim().split('\n');
    const initial = await census([process.pid, foreign.pid]); await fs.writeFile(frame, initial.join('\n'));
    owner = processOwner(root, process.env); anchor = owner.start(process.execPath, ['-e', "console.log('ready');setInterval(()=>{},1000)"]);
    await once(anchor.child.stdout, 'data', { signal: AbortSignal.timeout(2000) }); await anchor.inspected;
    const live = await census([process.pid, foreign.pid, anchor.pid]), ownerRow = live.find(row => Number(row.trim().split(/\s+/)[0]) === process.pid);
    const foreignRow = live.find(row => Number(row.trim().split(/\s+/)[0]) === foreign.pid).trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
    const display = [foreignRow[1], anchor.pid, foreignRow[3], foreignRow[4], foreignRow[5], '(' + path.basename(canonical) + ')'].join(' ');
    const publish = async value => { await fs.writeFile(frame + '.next', value); await fs.rename(frame + '.next', frame); };
    await publish(live.filter(row => Number(row.trim().split(/\s+/)[0]) !== foreign.pid).join('\n') + '\n' + display);
    await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
    const closed = once(anchor.child, 'close'); anchor.child.kill('SIGTERM'); await closed;
    await publish(ownerRow + '\n' + display); await owner.cleanup();
    const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
    assert.equal(owner.failure, undefined); assert.equal(owner.cleanupVerified, true);
    assert.ok(receipt.stopped.every(row => row.pid !== foreign.pid));
    assert.ok(receipt.inspection.signals.every(row => row.target !== foreign.pid && row.target !== -foreign.pid));
    assert.doesNotThrow(() => process.kill(foreign.pid, 0));
    console.log(JSON.stringify({ census_case: 'unregistered-native-python-survivor', foreign_pid: foreign.pid, actual_initial_row: foreignRow[0], controlled_display: display, foreign_survived: true, qualification: 'Only the current census PPID/display is modelled; the outside-owner Python sentinel and its survival are real.', ...receipt }));
  } finally {
    await owner?.cleanup();
    for (const child of [foreign, anchor?.child].filter(Boolean)) if (child.exitCode === null && child.signalCode === null) { const closed = once(child, 'close'); child.kill('SIGKILL'); await closed; }
    assert.throws(() => process.kill(foreign.pid, 0), { code: 'ESRCH' });
  }
});

test('final-only exit-raced observation remains pending and cannot certify cleanup', { timeout: 10000 }, async (t) => {
  const { root, processOwner } = await censusFixture(t, root => {
    const code = `setTimeout(()=>require('node:child_process').execFile('/bin/ps',['-axo','pid=,ppid=,pgid=,stat=,lstart=,command='],(error,out)=>{if(process.argv[1]==='cleanup-final'){const pin=require('node:fs').readFileSync(${JSON.stringify(path.join(root, 'pinned-row'))},'utf8'),m=pin.trim().match(/^(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(\\S+\\s+\\S+\\s+\\d+\\s+\\S+\\s+\\d+)\\s+(.*)$/);out=out.split('\\n').filter(line=>line.trim()&&Number(line.trim().split(/\\s+/)[0])!==Number(m[1])).join('\\n')+'\\n'+m[1]+' '+m[2]+' '+m[3]+' ?Es '+m[5]+' (node)'}process.stdout.write(out);process.exitCode=error?1:0}),150)`;
    return `process.execPath, ['-e', ${JSON.stringify(code)}, phase]`;
  });
  const owner = processOwner(root, process.env); t.after(() => owner.cleanup());
  const anchor = owner.start(process.execPath, ['-e', "process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)"]);
  await once(anchor.child.stdout, 'data', { signal: AbortSignal.timeout(2000) }); await anchor.inspected;
  const pinned = (await promisify(execFile)('/bin/ps', ['-p', String(anchor.pid), '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { timeout: 2000 })).stdout.trim();
  await fs.writeFile(path.join(root, 'pinned-row'), pinned);
  await owner.cleanup();
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
  console.log(JSON.stringify({ census_case: 'exit-race-final-pending', ...receipt }));
  assert.equal(owner.failure.code, 'CLEANUP_UNVERIFIED');
  assert.equal(owner.cleanupVerified, false);
  assert.ok(receipt.stopped.some(row => row.pid === anchor.pid && row.state === 'exit-raced-unverified' && !row.terminated));
  assert.equal(receipt.inspection.queries.filter(query => query.phase.startsWith('cleanup-')).length, 3);
  assert.equal(anchor.child.signalCode, 'SIGKILL');
  assert.throws(() => process.kill(anchor.pid, 0), { code: 'ESRCH' });
});

test('first owned mismatch survives root exit, coalesced registration and later absence within diagnostic bounds', { timeout: 10000 }, async (t) => {
  const { root, processOwner } = await censusFixture(t, deferredFrameCensus);
  const frame = path.join(root, 'frame'); await fs.writeFile(frame, 'REAL');
  const owner = processOwner(root, process.env); t.after(() => owner.cleanup());
  const anchor = owner.start(process.execPath, ['-e', "process.on('SIGTERM',()=>process.exit(0));console.log('ready');setInterval(()=>{},1000)", '--', '--token', 'EXPECTED_PRIVATE WITH_SPACE_PRIVATE']);
  await once(anchor.child.stdout, 'data', { signal: AbortSignal.timeout(2000) });
  await anchor.inspected;
  const actual = (await promisify(execFile)('/bin/ps', ['-p', `${process.pid},${anchor.pid}`, '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { timeout: 2000 })).stdout.trim().split('\n');
  const ownerRow = actual.find(line => Number(line.trim().split(/\s+/)[0]) === process.pid);
  const anchorRow = actual.find(line => Number(line.trim().split(/\s+/)[0]) === anchor.pid);
  const fields = anchorRow.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
  const modeled = Array.from({ length: 17 }, (_, index) => `${1073741800 + index} ${anchor.pid} ${fields[3]} S ${fields[5]} fixture-owned-${index} --token EXPECTED_PRIVATE WITH_SPACE_PRIVATE`);
  // Additional PIDs are modeled at the OS boundary; no real PID reuse is forced.
  await fs.writeFile(frame, [ownerRow, anchorRow, ...modeled, `1073741700 1 1073741700 S ${fields[5]} UNRELATED_PRIVATE`].join('\n'));
  await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
  await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
  await fs.writeFile(frame, [ownerRow, `${fields[1]} ${fields[2]} ${fields[3]} R ${fields[5]} arbitrary-changed-root`, ...modeled.map((line, index) => line.replace(/fixture-owned-.*/, `FOREIGN_PRIVATE_${index}`)), `1073741700 1 1073741700 S ${fields[5]} UNRELATED_PRIVATE`].join('\n'));
  const next = owner.start(process.execPath, ['-e', 'process.exit(0)']);
  const rootClosed = once(anchor.child, 'close'); anchor.child.kill('SIGTERM'); await rootClosed;
  const later = owner.start(process.execPath, ['-e', 'process.exit(0)']);
  const firstPath = path.join(root, 'identity-mismatch-first.json');
  await waitFor(() => exists(firstPath));
  const first = JSON.parse(await fs.readFile(firstPath, 'utf8')), original = JSON.stringify(first.entries[0]);
  await fs.writeFile(frame, ownerRow);
  await owner.cleanup();
  await Promise.all([next.done, later.done]);
  const finalText = await fs.readFile(firstPath, 'utf8'), final = JSON.parse(finalText);
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
  console.log(JSON.stringify({ census_case: 'immutable-first-mismatch', diagnostics: final, complete: receipt.complete, failures: receipt.inspection.failures, transitions: receipt.inspection.identity_transitions }));
  assert.equal(owner.failure.code, 'IDENTITY_MISMATCH');
  assert.equal(JSON.stringify(final.entries[0]), original);
  assert.equal(JSON.stringify(receipt.inspection.identity_mismatches), JSON.stringify(final));
  assert.equal(final.entries[0].pid, anchor.pid);
  assert.equal(final.entries[0].actual.safe_exit_placeholder, null);
  assert.equal(final.entries[0].lifecycle.close.child.child_exit_code, 0);
  assert.ok(final.entries[0].lifecycle.close.count > final.entries[0].lifecycle.begin.count);
  assert.equal(final.entries[0].query.registry_epoch, 'unavailable');
  assert.ok(receipt.inspection.queries.some(query => query.id === final.entries[0].query.id));
  assert.equal(final.truncated, true);
  assert.ok(final.entries.length <= 16 && Buffer.byteLength(finalText) <= 16 * 1024);
  assert.doesNotMatch(finalText, /EXPECTED_PRIVATE|WITH_SPACE_PRIVATE|FOREIGN_PRIVATE|UNRELATED_PRIVATE/);
  assert.equal(receipt.complete, true, 'later absence verifies cleanup without erasing failure');
});

test('TERM during a slow census stays responsive and shares one bounded cleanup', { timeout: 10000 }, async (t) => {
  const { root, runtimeUrl } = await censusFixture(t, slowCensus);
  const actorSource = `import{processOwner}from ${JSON.stringify(runtimeUrl)};import{writeFile}from'node:fs/promises';
const owner=processOwner(${JSON.stringify(root)},process.env);let first,received=[];
process.on('SIGTERM',()=>{received.push({at_ms:performance.now(),at_ns:String(process.hrtime.bigint())});const current=owner.cleanup();if(current!==owner.cleanup()||(first&&first!==current))throw Error('cleanup restarted');if(first)return;first=current;void current.then(async()=>{await writeFile(${JSON.stringify(path.join(root, 'signal.json'))},JSON.stringify({received,complete:owner.cleanupVerified,failure:owner.failure?.code}));process.exitCode=owner.failure?1:0})});
const child=owner.start(process.execPath,['-e',"process.on('SIGTERM',()=>{});console.log('business-ready');setInterval(()=>{},1000)"]);
child.child.stdout.once('data',()=>console.log('actor-ready'));`;
  const actor = spawn(process.execPath, ['--input-type=module', '-e', actorSource], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout='', stderr=''; actor.stdout.on('data', data => { stdout += data; }); actor.stderr.on('data', data => { stderr += data; });
  const closed = once(actor, 'close');
  t.after(async () => { if (actor.exitCode === null && actor.signalCode === null) { actor.kill('SIGKILL'); await closed; } });
  await waitFor(() => stdout.includes('actor-ready'));
  const sent = performance.now(), sentNs = process.hrtime.bigint(); actor.kill('SIGTERM'); actor.kill('SIGTERM');
  const [status, signal] = await closed;
  const result = JSON.parse(await fs.readFile(path.join(root, 'signal.json')));
  const receipt = JSON.parse(await fs.readFile(path.join(root, 'descendants.json')));
  const handlerLatency = Number(BigInt(result.received[0].at_ns) - sentNs) / 1e6;
  console.log(JSON.stringify({ census_case: 'signal-in-flight', sent_ns: String(sentNs), closed_ns: String(process.hrtime.bigint()), handler_latency_ms: handlerLatency, status, signal, stderr, result, ...receipt }));
  assert.equal(status, 0, stderr); assert.equal(signal, null);
  assert.ok(performance.now() - sent < 2000, 'receipt before wrapper escalation');
  assert.ok(handlerLatency >= 0 && handlerLatency < 150, `signal handler latency ${handlerLatency}`);
  assert.equal(result.complete, true); assert.equal(result.failure, undefined);
  assert.ok(receipt.cleanup_duration_ms <= 1500);
  assert.ok(receipt.inspection.queries.every(query => query.reaped));
  assert.equal(receipt.inspection.queries.filter(query => query.phase === 'cleanup-initial').length, 1);
  assert.ok(receipt.inspection.signals.some(row => row.phase === 'cleanup-immediate' && row.signal === 'SIGTERM'));
  assert.ok(receipt.inspection.signals.some(row => row.phase === 'cleanup-verified-kill' && row.signal === 'SIGKILL'));
  assert.ok(receipt.stopped.every(row => row.terminated));
});

test('clean deletes only aged successful disposable runs outside newest three; dry-run preserves everything', async (t) => {
  const { root, storage } = await fixture(t);
  const old = await marker(root, {}, 30);
  const newest = await Promise.all([1, 2, 3].map((age) => marker(root, {}, age)));
  const failed = await marker(root, { status: 'failed', exitCode: 1 }, 40);
  const pinned = await marker(root, {}, 40); await fs.writeFile(path.join(pinned.dir, '.keep'), '');
  const live = await marker(root, { ownerPid: process.pid }, 40);
  const manual = await marker(root, { category: 'manual' }, 40);
  const unknown = path.join(root, '.artifacts', 'runs', 'unknown'); await fs.mkdir(unknown); await fs.writeFile(path.join(unknown, 'important'), 'keep');
  const malformed = await marker(root, { exitCode: 2 }, 40);
  const link = await marker(root, {}, 40); await fs.symlink(path.join(root, 'outside'), path.join(link.dir, 'link'));
  const unfinished = await marker(root, { status: 'running', finishedAt: null }, 40);
  const dry = await storage.clean();
  assert.deepEqual(dry.runs.filter((run) => run.action === 'would-delete').map((run) => run.id), [old.id]);
  assert.equal(await exists(old.dir), true);
  const applied = await storage.clean({ apply: true });
  assert.deepEqual(applied.runs.filter((run) => run.action === 'deleted').map((run) => run.id), [old.id]);
  for (const item of [...newest, failed, pinned, live, manual, malformed, link, unfinished]) assert.equal(await exists(item.dir), true, item.id);
  assert.equal(await exists(unknown), true);
});

test('minimum age applies even beyond newest count; commands retain independently', async (t) => {
  const { root, storage } = await fixture(t);
  for (const age of [0.1, 0.2, 0.3, 0.4]) await marker(root, {}, age);
  const other = await marker(root, { command: ['different', '--flag'] }, 100);
  assert.equal((await storage.clean({ apply: true })).runs.every((run) => run.action === 'skip'), true);
  assert.equal(await exists(other.dir), true);
});

test('unsafe roots, path escapes and symlink managed roots are refused', async (t) => {
  const { root, storage } = await fixture(t);
  await assert.rejects(createStorage('/', base), /Unsafe project root/);
  await assert.rejects(storage.guard(path.join(root, '.omo')), /escape/);
  await assert.rejects(storage.guard(path.join(root, '.artifacts', 'runs', '..', '..', 'source')), /escape/);
  const outside = path.join(root, 'outside'); await fs.mkdir(outside);
  await fs.symlink(outside, path.join(root, '.artifacts'));
  await assert.rejects(storage.clean({ apply: true }), /Unsafe storage directory/);
  assert.equal(await exists(outside), true);
});

test('legacy evidence is advisory for ordinary runs, enforced only by includeLegacy', async (t) => {
  const { root, storage } = await fixture(t);
  const legacy = path.join(root, '.omo', 'evidence'); await fs.mkdir(legacy, { recursive: true });
  await fs.writeFile(path.join(legacy, 'historical'), Buffer.alloc(2048));
  const report = await storage.report();
  assert.equal(report.legacyOmoLogicalBytes, 2048);
  assert.equal(report.legacyEvidenceLogicalBytes, 2048);
  assert.equal(typeof report.diskFreeBytes, 'number');
  assert.deepEqual(storage.violations(report), []);
  assert.match(storage.violations(report, 0, { includeLegacy: true }).join(), /Legacy .omo\/evidence/);
  await storage.clean({ apply: true });
  assert.equal(await exists(path.join(legacy, 'historical')), true);
});

test('legacy symlink roots are not followed and browser preflight fails conservatively', async (t) => {
  const { root, storage } = await fixture(t);
  const outside = path.join(root, 'outside'); await fs.mkdir(path.join(outside, 'evidence'), { recursive: true });
  await fs.writeFile(path.join(outside, 'evidence', 'preserve'), 'untouched');
  await fs.symlink(outside, path.join(root, '.omo'));
  const report = await storage.report();
  assert.equal(report.legacyOmoLogicalBytes, 0);
  assert.equal(report.legacyEvidenceLogicalBytes, 0);
  assert.match(storage.violations(report, 0, { includeLegacy: true }).join(), /symlinks/);
  assert.equal(await fs.readFile(path.join(outside, 'evidence', 'preserve'), 'utf8'), 'untouched');
});

test('policy validation disallows missing, negative, unknown or unbounded timing values', () => {
  for (const change of [{ version: 2 }, { maxRunBytes: -1 }, { minFreeBytes: -1 }, { retainSuccessDays: 0 }, { root: '/' }, { pollIntervalMs: 60001 }, { maxRunBytes: base.maxManagedBytes + 1 }]) assert.throws(() => validatePolicy({ ...base, ...change }));
});

test('unsafe diagnostics preserve literal symlink, socket and FIFO facts without following targets', async (t) => {
  const { root, storage } = await fixture(t);
  const artifacts = path.join(root, '.artifacts'); await fs.mkdir(artifacts);
  await fs.writeFile(path.join(root, 'outside'), Buffer.alloc(64 * 1024), { mode: 0o000 });
  await fs.symlink('../outside', path.join(artifacts, 'l'));
  const fifo = spawn('/usr/bin/mkfifo', [path.join(artifacts, 'f')]);
  assert.equal(await new Promise((resolve, reject) => { fifo.once('error', reject); fifo.once('close', resolve); }), 0);
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path.join(artifacts, 's'), resolve); });
  try {
    const report = await storage.report({ legacy: false });
    assert.equal(report.managedUnsafe, true);
    assert.equal(report.managedLogicalBytes, 0);
    const entries = report.managedUnsafeDiagnostics.entries;
    assert.deepEqual(entries.map(entry => entry.type).sort(), ['fifo', 'socket', 'symlink']);
    const link = entries.find(entry => entry.type === 'symlink');
    assert.equal(link.path, '.artifacts/l'); assert.equal(link.link_target_literal, '../outside');
    for (const entry of entries) {
      assert.equal(path.isAbsolute(entry.path), false);
      assert.equal(Number.isFinite(entry.dev) && Number.isFinite(entry.ino), true);
      assert.equal(Number.isFinite(Date.parse(entry.observed_at)), true);
      const actual = await fs.lstat(path.join(root, entry.path));
      assert.equal(entry.uid, actual.uid); assert.equal(entry.gid, actual.gid);
      assert.equal(entry.dev, actual.dev); assert.equal(entry.ino, actual.ino);
    }
    assert.match(storage.violations(report).join(), /Managed area contains symlinks or special entries/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('unsafe diagnostic entries and serialized bytes are globally bounded while the gate stays closed', async (t) => {
  for (const target of ['literal', 'x'.repeat(900)]) {
    const { root, storage } = await fixture(t);
    await fs.mkdir(path.join(root, '.artifacts'));
    for (let index = 0; index < 40; index += 1) await fs.symlink(target, path.join(root, '.artifacts', `l-${index}`));
    const report = await storage.report({ legacy: false });
    const diagnostics = report.managedUnsafeDiagnostics;
    assert.equal(report.managedUnsafe, true);
    assert.equal(diagnostics.truncated, true);
    assert.equal(diagnostics.entries.length <= 16, true);
    if (target === 'literal') assert.equal(diagnostics.entries.length, 16);
    assert.equal(Buffer.byteLength(JSON.stringify(diagnostics)) <= 16 * 1024, true);
    assert.equal(Buffer.byteLength(JSON.stringify({ runId: randomUUID(), captured_at: new Date().toISOString(), ...diagnostics }, null, 4)) <= 16 * 1024, true);
    assert.equal(diagnostics.entries.every(entry => entry.link_target_literal === target), true);
    assert.match(storage.violations(report).join(), /Managed area contains symlinks or special entries/);
  }
});

test('first unsafe monitor snapshot survives child cleanup and does not change failure semantics', async (t) => {
  const { root, storage } = await fixture(t);
  const code = `const fs=require('node:fs'),path=require('node:path'),link=path.join(process.env.TMPDIR,'unsafe-link');
    process.on('SIGTERM',()=>{fs.unlinkSync(link);process.exit(0)});
    fs.symlinkSync('never-follow-this-target',link);setInterval(()=>{},1000);`;
  const result = await storage.run([process.execPath, '-e', code], { env: {} });
  assert.equal(result.marker.status, 'failed');
  assert.match(result.marker.reason, /Managed area contains symlinks or special entries/);
  const evidence = JSON.parse(await fs.readFile(path.join(result.directory, 'evidence/storage-unsafe-first.json'), 'utf8'));
  assert.deepEqual(result.marker.unsafeDiagnostics, evidence);
  assert.equal(evidence.entries[0].path, path.relative(root, path.join(result.directory, 'runtime/unsafe-link')));
  assert.equal(evidence.entries[0].link_target_literal, 'never-follow-this-target');
  assert.equal((await storage.report({ legacy: false })).managedUnsafe, false);
  assert.equal(await exists(path.join(result.directory, 'runtime')), false);
});

for (const mode of ['unresolved', 'within-budget', 'final-unresolved', 'persist-unresolved', 'cleanup-unresolved', 'rejected', 'ordinary']) test(`wrapper shutdown deadline ${mode} preserves honest cleanup state`, { timeout: 5000 }, async t => {
  const { root, policy } = await fixture(t, { shutdownGraceMs: 200, pollIntervalMs: mode === 'final-unresolved' ? 60000 : 20 });
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.mkdir(path.join(root, 'tools/qa'), { recursive: true });
  await fs.copyFile(new URL('./storage.mjs', import.meta.url), path.join(root, 'scripts/storage.mjs'));
  await fs.copyFile(new URL('./storage-tree-worker.mjs', import.meta.url), path.join(root, 'scripts/storage-tree-worker.mjs'));
  await fs.copyFile(new URL('../tools/qa/owned-chrome-ipc.mjs', import.meta.url), path.join(root, 'tools/qa/owned-chrome-ipc.mjs'));
  await fs.writeFile(path.join(root, 'storage-policy.json'), JSON.stringify(policy));
  const ipc = mode.startsWith('persist-') || mode.startsWith('cleanup-');
  const child = `const fs=require('node:fs'),path=require('node:path');
    ${ipc ? "fs.mkdirSync(path.join(path.dirname(process.env.ASSET_LOADER_EVIDENCE_ROOT),'probe'),{recursive:true});" : ''}
    fs.writeFileSync(${JSON.stringify(path.join(root, 'runtime-path'))},process.env.TMPDIR);
    fs.writeFileSync(path.join(process.env.TMPDIR,'sentinel'),'retain me');
    ${ipc || ['ordinary', 'within-budget'].includes(mode) ? '' : "fs.symlinkSync('unknown-target',path.join(process.env.TMPDIR,'unsafe-link'));"}
    ${['ordinary', 'final-unresolved', 'cleanup-unresolved'].includes(mode) ? '' : `const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(path.join(root, 'entered'))})){clearInterval(timer);process.exit(0)}},5);`}`;
  await fs.writeFile(path.join(root, 'tools/qa/run.mjs'), "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" + child);
  const preload = `import fs from 'node:fs/promises';import sync from 'node:fs';import cp from 'node:child_process';import path from 'node:path';import{syncBuiltinESMExports}from'node:module';
    const root=${JSON.stringify(root)},mode=${JSON.stringify(mode)},original={readdir:fs.readdir,writeFile:fs.writeFile,open:fs.open,unlink:fs.unlink,rmdir:fs.rmdir,spawn:cp.spawn};
    let pending=false,blocked=false,closed=false,release;const trace={entries:0,overlap:0,deletions:0,closed_group_absent:false};
    const save=()=>sync.writeFileSync(path.join(root,'trace.json'),JSON.stringify(trace));
    const runtime=()=>sync.existsSync(path.join(root,'runtime-path'))?sync.readFileSync(path.join(root,'runtime-path'),'utf8'):null;
    const stall=operation=>{blocked=true;pending=true;trace.entries++;save();sync.writeFileSync(path.join(root,'entered'),'ready');if(mode==='rejected'){pending=false;throw new Error('injected monitor refusal')}return new Promise((resolve,reject)=>{release=()=>{pending=false;Promise.resolve().then(operation).then(resolve,reject)};if(mode==='within-budget'&&closed)setImmediate(release)})};
    cp.spawn=(...args)=>{const child=original.spawn(...args);child.once('close',()=>{closed=true;try{process.kill(-child.pid,0)}catch(error){trace.closed_group_absent=error.code==='ESRCH'}save();if(mode==='within-budget'&&release)setImmediate(release)});return child};
    fs.readdir=async(target,...args)=>{if(target===runtime()){if(pending){trace.overlap++;save()}if(!blocked&&['unresolved','within-budget','final-unresolved','rejected'].includes(mode))return await stall(()=>original.readdir(target,...args))}return await original.readdir(target,...args)};
    fs.writeFile=async(target,...args)=>{if(!blocked&&mode==='persist-unresolved'&&String(target).includes('/owned-chrome-ipc.json.'))return await stall(()=>original.writeFile(target,...args));return await original.writeFile(target,...args)};
    fs.open=async(target,...args)=>{if(!blocked&&mode==='cleanup-unresolved'&&String(target).endsWith('/probe/cleanup.json'))return await stall(()=>original.open(target,...args));return await original.open(target,...args)};
    for(const name of ['unlink','rmdir'])fs[name]=async(target,...args)=>{if(pending&&runtime()&&String(target).startsWith(runtime())){trace.deletions++;save()}return await original[name](target,...args)};
    syncBuiltinESMExports();`;
  await fs.writeFile(path.join(root, 'preload.mjs'), preload);
  const command = ipc ? [process.execPath, path.join(root, 'tools/qa/run.mjs'), 'browser', '--evidence', 'probe'] : [process.execPath, '-e', child];
  const started = performance.now();
  let code, stderr = '';
  try {
    await promisify(execFile)(process.execPath, ['--import', path.join(root, 'preload.mjs'), path.join(root, 'scripts/storage.mjs'), 'run', '--', ...command], { env: {}, timeout: 2500, killSignal: 'SIGKILL' });
    code = 0;
  } catch (error) {
    assert.equal(error.killed, false, 'the real wrapper must settle before the fixture safety timeout');
    code = error.signal === 'SIGKILL' ? 137 : error.code;
    assert.equal(typeof code, 'number'); stderr = error.stderr;
  }
  const [id] = await fs.readdir(path.join(root, '.artifacts/runs'));
  const directory = path.join(root, '.artifacts/runs', id), marker = JSON.parse(await fs.readFile(path.join(directory, 'storage-run.json')));
  const trace = JSON.parse(await fs.readFile(path.join(root, 'trace.json')));
  assert.equal(trace.closed_group_absent, true, 'pending settlement must remain enforced even for an absent child group');
  const succeeds = ['ordinary', 'within-budget'].includes(mode);
  const unverified = !succeeds && mode !== 'rejected';
  const diagnostic = finalizationDiagnostic(stderr);
  assert.equal(code === 0, succeeds);
  assert.equal(marker.status, succeeds ? 'success' : unverified ? 'running' : 'failed');
  assert.ok(performance.now() - started < 2500);
  if (succeeds) assert.equal(await exists(path.join(directory, 'runtime')), false);
  else if (mode === 'rejected') {
    assert.match(marker.reason, /injected monitor refusal/);
    assert.equal(await exists(path.join(directory, 'runtime/unsafe-link')), true);
  } else {
    assert.equal(diagnostic.runId, id);
    assert.equal(diagnostic.complete, false);
    assert.match(diagnostic.failed_stage, /monitor|storage scan|IPC cleanup/);
    assert.equal(marker.exitCode, null, 'the original running marker must not be overwritten after verification fails');
    assert.equal(diagnostic.child_exit_code, 0);
    assert.equal(await exists(path.join(directory, 'runtime/sentinel')), true);
    assert.equal(diagnostic.cleanup.runtime_removed, false);
    assert.equal(diagnostic.cleanup.monitoring_complete, false);
    assert.equal(trace.entries, 1);
  }
  assert.equal(trace.overlap, 0); assert.equal(trace.deletions, 0);
});

for (const mode of ['monitor', 'receipt-open', 'receipt-write', 'receipt-close', 'marker-guard', 'marker-open', 'marker-stat', 'marker-truncate', 'marker-write', 'marker-close']) for (const early of mode === 'marker-truncate' ? [false, true] : [false]) test(`terminal finalization ${mode}${early ? ' early timer' : ''} exits the real CLI with a pending native FS request`, { skip: process.platform === 'win32', timeout: 5000 }, async t => {
  const { root, policy } = await fixture(t, { shutdownGraceMs: 200, pollIntervalMs: mode === 'monitor' ? 20 : 60000 });
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.mkdir(path.join(root, 'tools/qa'), { recursive: true });
  await fs.copyFile(new URL('./storage.mjs', import.meta.url), path.join(root, 'scripts/storage.mjs'));
  await fs.copyFile(new URL('./storage-tree-worker.mjs', import.meta.url), path.join(root, 'scripts/storage-tree-worker.mjs'));
  await fs.copyFile(new URL('../tools/qa/owned-chrome-ipc.mjs', import.meta.url), path.join(root, 'tools/qa/owned-chrome-ipc.mjs'));
  await fs.writeFile(path.join(root, 'storage-policy.json'), JSON.stringify(policy));
  const historical = await marker(root, { status: 'failed', exitCode: 7 });
  const fifo = path.join(root, 'blocked-native-fs'), secondFifo = path.join(root, 'blocked-terminal-receipt');
  await promisify(execFile)('/usr/bin/mkfifo', [fifo, secondFifo]);
  const child = `const fs=require('node:fs'),path=require('node:path');
    fs.writeFileSync(${JSON.stringify(path.join(root, 'runtime-path'))},process.env.TMPDIR);
    fs.writeFileSync(path.join(process.env.TMPDIR,'sentinel'),'preserve');
    ${mode === 'monitor' ? `const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(path.join(root, 'entered'))})){clearInterval(timer);process.exit(0)}},5);` : ''}`;
  await fs.writeFile(path.join(root, 'tools/qa/run.mjs'), "import{createRequire}from'node:module';const require=createRequire(import.meta.url);" + child);
  const preload = `import fs from'node:fs/promises';import sync from'node:fs';import cp from'node:child_process';import path from'node:path';import{syncBuiltinESMExports}from'node:module';
    const root=${JSON.stringify(root)},mode=${JSON.stringify(mode)},early=${early},native=Object.fromEntries(['open','lstat','realpath','readdir','readFile','statfs','writeFile','unlink','rmdir','rename'].map(k=>[k,fs[k]])),spawn=cp.spawn,writeSync=sync.writeSync;
    const trace={events:[],after_block_methods:[],native_pending:0,receipt_starts:0,after_unverified:0,publishes:0};let closed=false,blocked=false,lastTimeout;
    const nativeTimeout=setTimeout,nativeClear=clearTimeout;
    if(early)globalThis.setTimeout=(callback,ms,...args)=>{const timer=nativeTimeout(callback,ms,...args);if(closed)lastTimeout={timer,callback:()=>callback(...args)};return timer};
    const save=()=>sync.writeFileSync(path.join(root,'terminal-trace.json'),JSON.stringify(trace));
    const runtime=()=>sync.existsSync(path.join(root,'runtime-path'))?sync.readFileSync(path.join(root,'runtime-path'),'utf8'):null;
    const stall=(stage,pipe=${JSON.stringify(fifo)})=>{blocked=true;trace.events.push(stage);trace.native_pending++;save();sync.writeFileSync(path.join(root,'entered'),'ready');if(early){nativeClear(lastTimeout.timer);queueMicrotask(lastTimeout.callback)}return native.open(pipe,'r')};
    cp.spawn=(...args)=>{const child=spawn(...args);if(args[2]?.env?.STEELFLOW_STORAGE_WITNESS_FD==='3')child.once('close',()=>{closed=true;trace.closed_ms=performance.now();save()});return child};
    sync.writeSync=(fd,value,...args)=>{if(fd===2&&String(value).includes('storage_finalization_unverified')){trace.diagnostic=JSON.parse(String(value)).storage_finalization_unverified;save()}return writeSync(fd,value,...args)};
    for(const name of Object.keys(native))fs[name]=async(...args)=>{
      if(trace.diagnostic){trace.after_unverified++;save()}
      const target=String(args[0]),receipt=target.endsWith('/storage-final-cleanup.json'),staged=path.basename(target).startsWith('.storage-run.json-');
      if(name==='lstat'&&mode==='monitor'&&!blocked&&runtime()&&target===${JSON.stringify(path.join(historical.dir, 'data'))})return await stall('monitor lstat');
      if(name==='realpath'&&mode==='marker-guard'&&!blocked&&closed&&runtime()&&!sync.existsSync(runtime())&&target===root)return await stall('marker guard');
      if(receipt&&['open','writeFile'].includes(name)){trace.receipt_starts++;save();if(mode==='monitor'||mode==='receipt-open')return await stall('receipt open',${JSON.stringify(secondFifo)})}
      if(name==='rename'&&staged){trace.publishes++;save()}
      if(name==='open'&&staged&&mode==='marker-open')return await stall('marker open');
      const result=await native[name](...args);
      if(name==='open')for(const [method,label]of[['stat','stat'],['truncate','truncate'],['writeFile','write'],['close','close']]){
        const operation=result[method].bind(result);result[method]=async(...values)=>{
          if(blocked){trace.after_block_methods.push(label);save()}
          if(trace.diagnostic){trace.after_unverified++;save()}
          if(target.endsWith('/storage-run.json')&&method==='writeFile'){trace.initial_marker=String(values[0]);save()}
          if((staged&&mode==='marker-'+label)||(receipt&&mode==='receipt-'+label))return await stall((staged?'marker ':'receipt ')+label);
          return await operation(...values)
        }
      }
      return result
    };syncBuiltinESMExports();`;
  await fs.writeFile(path.join(root, 'terminal-preload.mjs'), preload);
  const command = mode.startsWith('receipt-') ? [process.execPath, 'tools/qa/run.mjs', 'browser', '--evidence', 'probe'] : [process.execPath, '-e', child];
  let failure;
  try { await promisify(execFile)(process.execPath, ['--import', path.join(root, 'terminal-preload.mjs'), path.join(root, 'scripts/storage.mjs'), 'run', '--', ...command], { env: {}, timeout: 2000, killSignal: 'SIGKILL' }); }
  catch (error) { failure = error; }
  assert.ok(failure, 'unverified finalization cannot return CLI success');
  if (failure.killed) console.log(JSON.stringify({ terminal_fixture_safety_timeout: mode, trace: JSON.parse(await fs.readFile(path.join(root, 'terminal-trace.json'))), stderr: failure.stderr }));
  assert.equal(failure.killed, false, 'native FS must not keep the CLI alive until the fixture safety timeout');
  assert.equal(failure.signal, 'SIGKILL');
  const trace = JSON.parse(await fs.readFile(path.join(root, 'terminal-trace.json'))), diagnostic = finalizationDiagnostic(failure.stderr);
  const directory = path.dirname(await fs.readFile(path.join(root, 'runtime-path'), 'utf8'));
  assert.equal(await fs.readFile(path.join(directory, 'storage-run.json'), 'utf8'), trace.initial_marker);
  assert.equal(diagnostic.runId, path.basename(directory));
  assert.equal(diagnostic.child_exit_code, 0);
  assert.equal(diagnostic.complete, false);
  assert.equal(diagnostic.failed_stage, mode === 'monitor' ? 'monitor scan' : mode.replace('receipt-', 'final cleanup receipt ').replace('marker-', 'final marker '));
  assert.equal(trace.native_pending, 1);
  assert.equal(trace.after_unverified, 0);
  if (early) assert.deepEqual(trace.after_block_methods, [], 'a timeout rejection must latch before finally can dispatch close');
  assert.equal(trace.publishes, 0);
  assert.ok(Math.abs(diagnostic.deadline_monotonic_ms - trace.closed_ms - policy.shutdownGraceMs) < 50);
  assert.ok(diagnostic.finished_monotonic_ms <= diagnostic.deadline_monotonic_ms + 100);
  assert.equal(await exists(path.join(directory, 'runtime/sentinel')), !mode.startsWith('marker-'));
  if (mode === 'monitor') assert.equal(trace.receipt_starts, 0, 'a timed-out monitor must never start the terminal receipt');
  console.log(JSON.stringify({ terminal_finalization: mode, native_pending: trace.native_pending, diagnostic, after_unverified: trace.after_unverified, receipt_starts: trace.receipt_starts, publishes: trace.publishes }));
});

for (const mode of ['monitor-lstat', 'marker-stat']) test(`terminal finalization late ${mode} completion cannot issue more FS or publish success`, { timeout: 5000 }, async t => {
  const { root, storage } = await fixture(t, { shutdownGraceMs: 100, pollIntervalMs: mode === 'monitor-lstat' ? 20 : 60000 });
  const historical = await marker(root, { status: 'failed', exitCode: 7 });
  const entered = path.join(root, 'entered');
  const real = Object.fromEntries(['open', 'lstat', 'realpath', 'readdir', 'readFile', 'statfs', 'writeFile', 'unlink', 'rmdir', 'rename'].map(name => [name, nativeFs[name]]));
  let release, late = false, lateCalls = 0, closeHandle;
  for (const name of Object.keys(real)) nativeFs[name] = async (...args) => {
    if (late) lateCalls++;
    const result = await real[name](...args);
    if (name === 'lstat' && mode === 'monitor-lstat' && args[0] === path.join(historical.dir, 'data') && await exists(path.join(root, 'child-ready')) && !release) {
      await real.writeFile(entered, 'ready');
      return await new Promise(resolve => { release = () => resolve(result); });
    }
    if (name === 'open' && mode === 'marker-stat' && path.basename(String(args[0])).startsWith('.storage-run.json-')) {
      closeHandle = result.close.bind(result);
      for (const method of ['stat', 'truncate', 'writeFile', 'close']) {
        const operation = result[method].bind(result);
        result[method] = async (...values) => {
          if (late) lateCalls++;
          const value = await operation(...values);
          return method === 'stat' ? await new Promise(resolve => { release = () => resolve(value); }) : value;
        };
      }
    }
    return result;
  };
  syncBuiltinESMExports();
  let result;
  try {
    const child = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(path.join(root, 'child-ready'))},'ready');fs.writeFileSync(process.env.TMPDIR+'/sentinel','preserve');${mode === 'monitor-lstat' ? `const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(entered)})){clearInterval(timer);process.exit(0)}},5);` : ''}`;
    result = await storage.run([process.execPath, '-e', child], { env: {} });
    assert.equal(typeof release, 'function');
    assert.equal(result.exitCode, 1); assert.equal(result.marker.exitCode, 0);
    assert.equal(result.terminalUnverified, true); assert.equal(result.marker.status, 'failed');
    late = true; release();
    await new Promise(resolve => setImmediate(resolve));
    late = false;
    assert.equal(lateCalls, 0, 'a late await continuation must stop before the next filesystem or FileHandle operation');
  } finally {
    Object.assign(nativeFs, real); syncBuiltinESMExports();
    if (closeHandle) await closeHandle();
  }
  assert.equal(JSON.parse(await fs.readFile(path.join(result.directory, 'storage-run.json'))).status, 'running');
  assert.equal(await exists(path.join(result.directory, 'runtime/sentinel')), mode === 'monitor-lstat');
  console.log(JSON.stringify({ terminal_finalization: 'late-' + mode, late_calls: lateCalls, finalization: result.marker.shutdownFinalization }));
});

for (const mode of ['absent', 'EPERM', 'EIO', 'missing-pid', 'nonzero', 'run-quota', 'managed-quota', 'unsafe']) test(`postchild monitor ${mode} preserves fresh final scans and conservative group checks`, { skip: process.platform === 'win32', timeout: 10000 }, async t => {
  const { root, storage, policy } = await fixture(t, {
    pollIntervalMs: 60000, shutdownGraceMs: 2000,
    ...(['run-quota', 'managed-quota'].includes(mode) ? { maxRunBytes: 16384 } : {}),
    ...(mode === 'managed-quota' ? { maxManagedBytes: 32768 } : {}),
  });
  if (mode === 'absent') for (let i = 0; i < 12; i++) await marker(root, { status: 'failed', exitCode: 7 });
  const real = { spawn: nativeChildProcess.spawn, statfs: nativeFs.statfs, readdir: nativeFs.readdir, unlink: nativeFs.unlink, rmdir: nativeFs.rmdir, kill: process.kill };
  const events = [];
  let closed = false, childPid, runtime, removals = 0, groupChecks = 0;
  nativeChildProcess.spawn = (...args) => {
    const child = real.spawn(...args); childPid = child.pid;
    child.once('close', () => { closed = true; events.push('close'); if (mode === 'missing-pid') child.pid = undefined; });
    return child;
  };
  process.kill = (pid, signal) => {
    if (closed && pid === -childPid && signal === 0) {
      try { real.kill(pid, signal); events.push('group-present'); }
      catch (error) { events.push(`group-${error.code}`); if (error.code !== 'ESRCH') throw error; }
      if (++groupChecks === 1 && ['EPERM', 'EIO'].includes(mode)) {
        events.push(`group-${mode}-injected`);
        throw Object.assign(new Error('group observation uncertain'), { code: mode });
      }
    }
    return real.kill(pid, signal);
  };
  nativeFs.statfs = async (...args) => { if (closed) events.push('report'); return await real.statfs(...args); };
  nativeFs.readdir = async (target, ...args) => {
    if (closed && path.basename(target) === 'runtime') { runtime = target; events.push('runtime-read'); }
    return await real.readdir(target, ...args);
  };
  for (const name of ['unlink', 'rmdir']) nativeFs[name] = async (target, ...args) => {
    if (runtime && (target === runtime || target.startsWith(runtime + path.sep))) {
      if (!removals) events.push('removal');
      removals++;
    }
    return await real[name](target, ...args);
  };
  syncBuiltinESMExports();
  let result;
  try {
    const child = `const fs=require('node:fs'),path=require('node:path');
      fs.mkdirSync(process.env.ASSET_LOADER_EVIDENCE_ROOT,{recursive:true});
      fs.writeFileSync(path.join(process.env.ASSET_LOADER_EVIDENCE_ROOT,'proof'),'preserved');
      fs.mkdirSync(process.env.NODE_COMPILE_CACHE,{recursive:true});
      for(let i=0;i<${mode === 'absent' ? 1000 : 1};i++)fs.writeFileSync(path.join(process.env.NODE_COMPILE_CACHE,'cache-'+i),'cache');
      ${mode === 'run-quota' ? "fs.writeFileSync(path.join(process.env.ASSET_LOADER_EVIDENCE_ROOT,'large'),Buffer.alloc(32768));" : ''}
      ${mode === 'managed-quota' ? "fs.writeFileSync(path.join(process.cwd(),'.artifacts','large'),Buffer.alloc(32768));" : ''}
      ${mode === 'unsafe' ? "fs.symlinkSync('never-follow-target',path.join(process.env.TMPDIR,'unsafe-link'));" : ''}
      process.exit(${mode === 'nonzero' ? 7 : 0});`;
    result = await storage.run([process.execPath, '-e', child], { env: {} });
  } finally {
    nativeChildProcess.spawn = real.spawn; process.kill = real.kill;
    for (const name of ['statfs', 'readdir', 'unlink', 'rmdir']) nativeFs[name] = real[name];
    syncBuiltinESMExports();
  }
  const forced = ['EPERM', 'EIO', 'missing-pid'].includes(mode);
  assert.equal(events.filter(event => event === 'report').length, forced ? 2 : 1);
  if (mode !== 'missing-pid') assert.ok(events.includes('group-ESRCH'), 'the actual group must be absent at the decision');
  const beforeRemoval = events.slice(0, events.indexOf('removal'));
  if (mode === 'unsafe') {
    assert.equal(removals, 0);
    assert.equal(await fs.readlink(path.join(result.directory, 'runtime/unsafe-link')), 'never-follow-target');
    assert.match(result.marker.reason, /symlinks or special/);
  } else {
    assert.equal(beforeRemoval.filter(event => event === 'runtime-read').length, forced ? 8 : 5, 'each report traverses runtime three times, followed by the mandatory runtime scan and removal walk');
    assert.equal(beforeRemoval.at(-1), 'runtime-read');
    assert.equal(await exists(path.join(result.directory, 'runtime')), false);
  }
  if (mode === 'run-quota') assert.match(result.marker.reason, /Run logical byte limit exceeded/);
  if (mode === 'managed-quota') assert.match(result.marker.reason, /Managed logical byte limit reached/);
  const fails = ['nonzero', 'run-quota', 'managed-quota', 'unsafe'].includes(mode);
  assert.equal(result.marker.status, fails ? 'failed' : 'success');
  assert.equal(result.marker.exitCode, mode === 'nonzero' ? 7 : 0);
  assert.equal(result.exitCode, mode === 'nonzero' ? 7 : fails ? 1 : 0);
  assert.equal(await fs.readFile(path.join(result.directory, 'evidence/asset-loader/proof'), 'utf8'), 'preserved');
  assert.equal(result.marker.shutdownFinalization.complete, true);
  assert.ok(result.marker.shutdownFinalization.finished_monotonic_ms < result.marker.shutdownFinalization.deadline_monotonic_ms);
  console.log(JSON.stringify({ postchild_monitor: mode, events, removals, shutdownGraceMs: policy.shutdownGraceMs, finalization: result.marker.shutdownFinalization }));
});

test('child success/failure preserve exit code and evidence; runtime is removed after shutdown', async (t) => {
  const { storage } = await fixture(t);
  for (const code of [0, 7]) {
    const result = await storage.run([process.execPath, '-e', `const fs=require('node:fs');fs.writeFileSync(process.env.TMPDIR+'/temp','runtime');fs.mkdirSync(process.env.ASSET_LOADER_EVIDENCE_ROOT,{recursive:true});fs.writeFileSync(process.env.ASSET_LOADER_EVIDENCE_ROOT+'/proof','evidence');process.exit(${code})`], { category: 'disposable-test', env: { TMPDIR: '/system/default/temp' } });
    assert.equal(result.exitCode, code);
    assert.equal(result.marker.status, code === 0 ? 'success' : 'failed');
    assert.deepEqual(result.marker.relocatedEnvironmentKeys, ['TMPDIR']);
    assert.equal(await exists(path.join(result.directory, 'runtime')), false);
    assert.equal(await exists(path.join(result.directory, 'evidence', 'asset-loader', 'proof')), true);
    assert.equal(JSON.parse(await fs.readFile(path.join(result.directory, 'storage-run.json'))).status, result.marker.status);
  }
});

test('allocation witness is an inherited read-only one-shot file bound to the actual run', async (t) => {
  const { storage } = await fixture(t);
  const child = `const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
    const fd=Number(process.env.STEELFLOW_STORAGE_WITNESS_FD);assert.equal(fd,3);
    const stat=fs.fstatSync(fd);assert.equal(stat.isFile(),true);assert.equal(stat.nlink,0);
    const witness=JSON.parse(fs.readFileSync(fd,'utf8'));
    assert.deepEqual(witness,{version:1,allocatedRoot:path.dirname(process.env.TMPDIR),runId:path.basename(path.dirname(process.env.TMPDIR)),ownerPid:process.ppid});
    assert.throws(()=>fs.writeSync(fd,Buffer.from('x')),error=>error.code==='EBADF');
    fs.closeSync(fd);assert.throws(()=>fs.fstatSync(fd),error=>error.code==='EBADF');
    fs.writeFileSync(path.join(path.dirname(process.env.ASSET_LOADER_EVIDENCE_ROOT),'witness-proof.json'),JSON.stringify(witness));`;
  const result = await storage.run([process.execPath, '-e', child], { env: { STEELFLOW_STORAGE_WITNESS_FD: '99' } });
  assert.equal(result.exitCode, 0);
  assert.equal(JSON.parse(await fs.readFile(path.join(result.directory, 'evidence/witness-proof.json'), 'utf8')).allocatedRoot, result.directory);
});

test('QA allocation consumer rejects copied live markers, missing and tampered descriptors', async (t) => {
  const { root } = await fixture(t);
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.copyFile(new URL('./storage-tree-worker.mjs', import.meta.url), path.join(root, 'scripts/storage-tree-worker.mjs'));
  const result = await verifyAllocationBoundary(root);
  assert.deepEqual(result.cases.map(row => row.mode), ['valid', 'copied', 'missing', 'tampered', 'foreign-owner', 'completed', 'forged-command', 'malformed']);
  assert.equal(result.cases.every(row => row.genuine_marker_unchanged), true);
});

test('explicit external evidence overrides fail before child starts', async (t) => {
  const { root, storage } = await fixture(t);
  for (const key of ['ASSET_LOADER_EVIDENCE_ROOT', 'ASSET_PIPELINE_EVIDENCE_ROOT']) {
    await assert.rejects(storage.run([process.execPath, '-e', 'process.exit(99)'], { env: { [key]: root } }), new RegExp(`${key} points outside`));
  }
  assert.deepEqual((await storage.report()).runs, []);
});

test('CLI forwards child --help after delimiter without consuming it as wrapper help', async (t) => {
  const { root, policy } = await fixture(t);
  await fs.mkdir(path.join(root, 'scripts'));
  await fs.copyFile(new URL('./storage.mjs', import.meta.url), path.join(root, 'scripts', 'storage.mjs'));
  await fs.copyFile(new URL('./storage-tree-worker.mjs', import.meta.url), path.join(root, 'scripts/storage-tree-worker.mjs'));
  await fs.writeFile(path.join(root, 'storage-policy.json'), JSON.stringify(policy));
  const script = "require('node:fs').writeFileSync(process.env.ASSET_LOADER_EVIDENCE_ROOT+'/help',process.argv.at(-1))";
  // The child creates its evidence subdirectory itself, as a normal producer does.
  const code = "require('node:fs').mkdirSync(process.env.ASSET_LOADER_EVIDENCE_ROOT,{recursive:true});" + script;
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'storage.mjs'), 'run', '--', process.execPath, '-e', code, '--', '--help'], { env: {}, stdio: 'ignore' });
  assert.equal(await new Promise((resolve) => child.once('close', resolve)), 0);
  const runs = await fs.readdir(path.join(root, '.artifacts', 'runs'));
  assert.equal(runs.length, 1);
  assert.equal(await fs.readFile(path.join(root, '.artifacts', 'runs', runs[0], 'evidence', 'asset-loader', 'help'), 'utf8'), '--help');
});

test('missing executable remains a failed run and runtime is cleaned', async (t) => {
  const { storage } = await fixture(t);
  const result = await storage.run(['/missing-storage-fixture-executable'], { env: {} });
  assert.equal(result.exitCode, 1);
  assert.equal(result.marker.status, 'failed');
  assert.match(result.marker.reason, /ENOENT/);
  assert.equal(await exists(path.join(result.directory, 'runtime')), false);
});

test('inherited npm/OS cache variables are relocated into owned runtime and recorded by key', async (t) => {
  const { storage } = await fixture(t);
  const env = Object.fromEntries(['XDG_CACHE_HOME', 'npm_config_cache', 'NPM_CONFIG_CACHE', 'NODE_COMPILE_CACHE', 'BUN_RUNTIME_TRANSPILER_CACHE_PATH'].map((key) => [key, '/external/cache']));
  const result = await storage.run([process.execPath, '-e', "const path=require('node:path');for(const key of ['XDG_CACHE_HOME','npm_config_cache','NPM_CONFIG_CACHE','NODE_COMPILE_CACHE','BUN_RUNTIME_TRANSPILER_CACHE_PATH'])if(!process.env[key].startsWith(process.env.TMPDIR+path.sep))process.exit(9)"], { env });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.marker.relocatedEnvironmentKeys.sort(), Object.keys(env).sort());
  assert.equal(JSON.stringify(result.marker).includes('/external/cache'), false);
  assert.equal(await exists(path.join(result.directory, 'runtime')), false);
});

test('preflight refuses managed capacity and actual disk free limits before spawn', async (t) => {
  const { root, storage } = await fixture(t, { maxRunBytes: 1000, maxManagedBytes: 1000 });
  await marker(root);
  await fs.writeFile(path.join(root, '.artifacts', 'large'), Buffer.alloc(2000));
  await assert.rejects(storage.run([process.execPath, '-e', 'process.exit(0)'], { env: {} }), /preflight failed/);
  const low = await createStorage(root, { ...base, minFreeBytes: Number.MAX_SAFE_INTEGER });
  await assert.rejects(low.run([process.execPath, '-e', 'process.exit(0)'], { env: {} }), /disk free/);
});

test('overflow stops only owned process group and preserves runtime when escalation exhausts the deadline', async (t) => {
  const { root, storage } = await fixture(t, { maxRunBytes: 4096 });
  const unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  t.after(() => unrelated.kill('SIGKILL'));
  const started = Date.now();
  const result = await storage.run([process.execPath, '-e', "const fs=require('node:fs');fs.mkdirSync(process.env.ASSET_LOADER_EVIDENCE_ROOT,{recursive:true});fs.writeFileSync(process.env.ASSET_LOADER_EVIDENCE_ROOT+'/large',Buffer.alloc(8192));process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { env: {} });
  assert.ok(Date.now() - started < 5000);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.marker.status, 'failed');
  assert.match(result.marker.reason, /byte limit/);
  assert.equal(result.terminalUnverified, true);
  assert.equal(result.marker.shutdownFinalization.complete, false);
  assert.equal(await exists(path.join(result.directory, 'runtime')), true);
  assert.equal(await exists(path.join(result.directory, 'evidence', 'asset-loader', 'large')), true);
  assert.doesNotThrow(() => process.kill(unrelated.pid, 0));
  assert.equal((await storage.clean({ apply: true })).runs[0].action, 'skip');
  assert.equal(await exists(root), true);
});

test('descendant shutdown evidence overflow fails a main child that exited zero', { timeout: 10000 }, async (t) => {
  const { root, storage } = await fixture(t, { maxRunBytes: 4096, pollIntervalMs: 60000, shutdownGraceMs: 1000 });
  const release = path.join(root, 'forced-monitor-started');
  const descendant = `const fs=require('node:fs');fs.mkdirSync(process.env.ASSET_LOADER_EVIDENCE_ROOT,{recursive:true});process.on('SIGTERM',()=>{const finish=()=>{if(fs.existsSync(${JSON.stringify(release)})){fs.writeFileSync(process.env.ASSET_LOADER_EVIDENCE_ROOT+'/shutdown-large',Buffer.alloc(8192));process.exit(0)}};setInterval(finish,5);finish()});setInterval(()=>{},1000);process.send('ready');process.disconnect()`;
  const main = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:['ignore','ignore','ignore','ipc']});child.once('message',()=>process.exit(0));child.once('error',()=>process.exit(8));`;
  const real = { spawn: nativeChildProcess.spawn, kill: process.kill, statfs: nativeFs.statfs }, events = [];
  let closed = false, childPid;
  nativeChildProcess.spawn = (...args) => { const child = real.spawn(...args); childPid = child.pid; child.once('close', () => { closed = true; events.push('close'); }); return child; };
  process.kill = (pid, signal) => { const result = real.kill(pid, signal); if (closed && pid === -childPid && signal === 0) events.push('group-present'); return result; };
  nativeFs.statfs = async (...args) => { if (closed) { events.push('report'); await fs.writeFile(release, 'observed'); } return await real.statfs(...args); };
  syncBuiltinESMExports();
  let result;
  try { result = await storage.run([process.execPath, '-e', main], { category: 'disposable-test', env: {} }); }
  finally { nativeChildProcess.spawn = real.spawn; process.kill = real.kill; nativeFs.statfs = real.statfs; syncBuiltinESMExports(); }
  assert.equal(events[1], 'group-present');
  assert.equal(events.filter(event => event === 'report').length, 2, 'a live descendant must keep the forced monitor before the final scan');
  console.log(JSON.stringify({ postchild_monitor: 'real-descendant', events }));
  assert.equal(result.marker.exitCode, 0);
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.marker.status, 'failed');
  assert.match(result.marker.reason, /byte limit/);
  assert.equal((await fs.stat(path.join(result.directory, 'evidence', 'asset-loader', 'shutdown-large'))).size, 8192);
  assert.equal(await exists(path.join(result.directory, 'runtime')), false);
  assert.equal((await storage.clean({ apply: true })).runs[0].action, 'skip');
});

test('wrapper forwards signal and waits for child shutdown before removing runtime', async (t) => {
  const { root, policy } = await fixture(t);
  const output = path.join(root, 'result.json');
  const code = `import {createStorage} from ${JSON.stringify(moduleUrl)};import{writeFile}from'node:fs/promises';const s=await createStorage(${JSON.stringify(root)},${JSON.stringify(policy)});const r=await s.run([process.execPath,'-e',${JSON.stringify("const fs=require('node:fs');fs.mkdirSync(process.env.ASSET_LOADER_EVIDENCE_ROOT,{recursive:true});fs.writeFileSync(process.env.ASSET_LOADER_EVIDENCE_ROOT+'/ready','ready');process.on('SIGTERM',()=>{setTimeout(()=>{fs.writeFileSync(process.env.TMPDIR+'/last-write','done');fs.writeFileSync(process.env.ASSET_LOADER_EVIDENCE_ROOT+'/terminated','done');process.exit(0)},30)});setInterval(()=>{},1000)")}],{env:{}});await writeFile(${JSON.stringify(output)},JSON.stringify(r));process.exitCode=r.exitCode;`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const closed = new Promise((resolve) => child.once('close', resolve));
  let runDir;
  await waitFor(async () => {
    const runs = path.join(root, '.artifacts', 'runs');
    if (!await exists(runs)) return false;
    const entries = await fs.readdir(runs); if (!entries.length) return false;
    runDir = path.join(runs, entries[0]);
    return exists(path.join(runDir, 'evidence', 'asset-loader', 'ready'));
  });
  child.kill('SIGTERM');
  assert.equal(await closed, 143);
  const result = JSON.parse(await fs.readFile(output));
  assert.equal(result.marker.status, 'failed');
  assert.equal(result.marker.signal, 'SIGTERM');
  assert.equal(await exists(path.join(runDir, 'runtime')), false);
  assert.equal(await exists(path.join(runDir, 'evidence', 'asset-loader', 'terminated')), true);
});
