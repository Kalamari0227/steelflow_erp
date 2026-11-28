import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { lstatSync, readlinkSync, unlinkSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { processOwner } from './runtime.mjs';
import { SelectedBinaryExitTracker } from './chrome-exit.mjs';

const execute = promisify(execFile);

const root = resolve(import.meta.dirname, '../..');
const require = createRequire(join(root, 'package.json'));
const binary = require('playwright-core/lib/coreBundle').registry.registry.findExecutable('ffmpeg').executablePath();
const node = await fs.realpath(process.execPath);
const worker = await fs.realpath(join(root, 'node_modules/playwright/lib/worker/workerProcessEntry.js'));
const cli = join(root, 'node_modules/@playwright/test/cli.js');
const uid = process.getuid();
const anchorPid = 1073741200, workerPid = anchorPid + 1, recorderPid = anchorPid + 2;

function row(pid, parent, group, state, command) {
  return { pid, parent, group, state, command, uid, started: 'Wed Nov 18 20:23:08 2026', identity: `${group} Wed Nov 18 20:23:08 2026 ${command}` };
}
function changed(value, fields) {
  const result = { ...value, ...fields };
  result.identity = `${result.group} ${result.started} ${result.command}`;
  return result;
}
async function fixture(t, options = {}) {
  assert.ok(process.env.TMPDIR?.includes('/.artifacts/runs/'), 'run recorder regressions through the storage wrapper');
  const directory = await fs.mkdtemp(join(process.env.TMPDIR, 'recorder-regression-'));
  const evidence = join(directory, 'evidence');
  const outputs = join(evidence, 'test-results/.playwright-artifacts-0');
  await fs.mkdir(outputs, { recursive: true });
  let selectedRoot = root, selectedBinary = binary, selectedWorker = worker, selectedCli = cli;
  if (options.isolatedBinary) {
    selectedRoot = join(directory, 'registry-model');
    selectedBinary = join(selectedRoot, 'ffmpeg-mac');
    selectedWorker = join(selectedRoot, 'node_modules/playwright/lib/worker/workerProcessEntry.js');
    selectedCli = join(selectedRoot, 'node_modules/@playwright/test/cli.js');
    for (const [from, to] of [[binary, selectedBinary], [worker, selectedWorker], [cli, selectedCli],
      [require.resolve('playwright/package.json'), join(selectedRoot, 'node_modules/playwright/package.json')],
      [require.resolve('playwright-core/package.json'), join(selectedRoot, 'node_modules/playwright-core/package.json')],
      [join(dirname(require.resolve('playwright-core/package.json')), 'browsers.json'), join(selectedRoot, 'node_modules/playwright-core/browsers.json')]]) {
      await fs.mkdir(dirname(to), { recursive: true }); await fs.copyFile(from, to);
    }
    await fs.mkdir(join(selectedRoot, 'node_modules/playwright-core/lib'), { recursive: true });
    await fs.writeFile(join(selectedRoot, 'node_modules/playwright-core/lib/coreBundle.js'), `exports.registry={registry:{findExecutable:()=>({executablePath:()=>${JSON.stringify(selectedBinary)},revision:'isolated-registry-model'})}};`);
  }
  const source = await fs.readFile(join(root, 'tools/qa/runtime.mjs'), 'utf8');
  const exposed = source
    .replace("export const workspace = resolve(import.meta.dirname, '../..');", `export const workspace = ${JSON.stringify(root)};`)
    .replace('const recorderSelection = selectedRecorderIdentity(workspace, env);', `const recorderSelection = selectedRecorderIdentity(${JSON.stringify(selectedRoot)}, env);`)
    .replace('monitor.unref();', 'clearInterval(monitor);')
    .replace('process.kill(target, signal);', '(inspection.test_signals ??= []).push({ target, signal });')
    .replace('return { start, execute, cleanup, signal:', 'return { recorderTest: { proofs: typeof recorderProofs === "undefined" ? undefined : recorderProofs, observe, freshSignals, identities, resources, inspection, selection: recorderSelection, register(pid, args) { const pin = nativeExecutablePin(process.execPath); resources.push({ pid, command: process.execPath, args, child: { exitCode: null, signalCode: null }, native_executable_pin: pin, native_executable_after_spawn: pin }); } }, start, execute, cleanup, signal:');
  const runtime = join(directory, 'runtime.mjs');
  await fs.writeFile(runtime, exposed);
  for (const name of ['ownership.mjs', 'chrome-exit.mjs', 'profiles-exit.mjs']) await fs.copyFile(join(root, 'tools/qa', name), join(directory, name));
  const { processOwner } = await import(pathToFileURL(runtime).href);
  const owner = processOwner(evidence, { ...process.env, STEELFLOW_QA_MANAGED: '1', STEELFLOW_EVIDENCE_DIR: evidence });
  const fixtureLinks = [];
  t.after(async () => {
    for (const { path, target } of fixtureLinks) {
      assert.equal(lstatSync(path).isSymbolicLink(), true);
      assert.equal(readlinkSync(path), target);
      unlinkSync(path);
    }
    await owner.cleanup();
    const receipts = join(dirname(process.env.TMPDIR), 'evidence/recorder-regressions');
    await fs.mkdir(receipts, { recursive: true });
    await fs.writeFile(join(receipts, basename(directory) + '.json'), JSON.stringify({ name: t.name, synthetic_census: true, signals_intercepted: true,
      binary_fixture: options.isolatedBinary ? 'owned copy with isolated registry model' : 'actual installed registry and selected binary',
      failure: owner.failure?.code ?? null, cleanup_verified: owner.cleanupVerified, inspection: owner.recorderTest.inspection }, null, 2));
    await fs.rm(directory, { recursive: true });
  });
  owner.recorderTest.register(anchorPid, [selectedCli, 'test', 'owned.spec.ts', '--workers=1']);
  const command = `${selectedBinary} -loglevel error -f matroska -fpsprobesize 0 -probesize 32 -analyzeduration 0 -i pipe:0 -y -an -r 25 -c:v libvpx-vp9 -qmin 0 -qmax 50 -crf 8 -deadline realtime -cpu-used 8 -lag-in-frames 0 -b:v 2444k -threads 1 -tile-columns 0 -row-mt 1 -vf pad=1100:800:0:0:gray,crop=1100:800:0:0 -metadata creation_time=2026-11-18T11:23:08.995Z ${outputs}/page@9bba507bc34a70e088bc5d3e48b15fd7.webm`;
  const anchor = row(anchorPid, process.pid, anchorPid, 'Ss', [process.execPath, selectedCli, 'test', 'owned.spec.ts', '--workers=1'].join(' '));
  const parent = row(workerPid, anchorPid, anchorPid, 'S', `${node} ${selectedWorker}`);
  const inherited = row(recorderPid, workerPid, anchorPid, 'R', command);
  const detached = changed(inherited, { group: recorderPid, state: 'Ss' });
  let queryId = 0;
  function observe(recorder = inherited, options = {}) {
    const now = performance.now(), phase = options.phase ?? 'monitor';
    const lifecycle = { count: 1, truncated: false, children: [{ pid: anchorPid }] };
    const query = { id: ++queryId, phase, started_at: new Date().toISOString(), closed_at: new Date().toISOString(),
      started_monotonic_ms: now - 0.1, closed_monotonic_ms: now, started_hrtime_ns: String(process.hrtime.bigint()), duration_ms: 0.1, parse_result: 'parsed', status: 0, signal: null, errno: null, reaped: true, lifecycle_begin: lifecycle, lifecycle_close: lifecycle, ...options.queryFields };
    return owner.recorderTest.observe([row(process.pid, process.ppid, process.pid, 'S', `${node} regression`), options.anchor ?? anchor,
      ...(options.parent === null ? [] : [options.parent ?? parent]), ...(recorder ? [recorder] : []), ...(options.extra ?? [])], query, phase);
  }
  return { directory, evidence, outputs, owner, anchor, parent, inherited, detached, observe, selectedBinary, selectedWorker, fixtureLinks };
}

test('recorder inherited PGID to session leader requires a later census before signalling its new group', async t => {
  const f = await fixture(t);
  f.observe();
  const pending = f.observe(f.detached);
  assert.equal(f.owner.failure, undefined, 'the 9a6b inherited-to-self group race must not latch IDENTITY_MISMATCH');
  assert.equal(pending.live.has(recorderPid), false);
  f.owner.recorderTest.freshSignals(pending, 'SIGTERM', 'regression-pending');
  assert.ok((f.owner.recorderTest.inspection.test_signals ?? []).every(signal => signal.target !== recorderPid && signal.target !== -recorderPid));
  const confirmed = f.observe(f.detached);
  assert.equal(f.owner.failure, undefined);
  assert.equal(confirmed.live.has(recorderPid), true);
  assert.equal(f.owner.recorderTest.identities.get(anchorPid).lastLive.group, anchorPid);
  f.owner.recorderTest.freshSignals(confirmed, 'SIGTERM', 'regression-confirmed');
  assert.ok(f.owner.recorderTest.inspection.test_signals.some(signal => signal.target === -recorderPid));
  assert.equal(f.owner.recorderTest.inspection.ffmpeg_group_transitions.length, 1);
  assert.equal(f.owner.recorderTest.inspection.ffmpeg_group_transitions[0].status, 'confirmed');
  assert.equal(f.owner.recorderTest.inspection.ffmpeg_group_transitions[0].original.group, anchorPid);
  assert.equal(f.owner.recorderTest.inspection.ffmpeg_group_transitions[0].proposed.group, recorderPid);
});

for (const mode of ['uid', 'foreign-uid', 'ppid', 'birth', 'argv', 'arbitrary-binary', 'input-protocol', 'extra-option', 'codec', 'bitrate', 'threads', 'filter', 'fps', 'creation',
  'output-escape', 'output-symlink', 'output-hardlink', 'output-space', 'generic-process', 'generic-parent', 'parent-argv', 'parent-birth', 'parent-uid', 'missing-parent', 'broken-chain',
  'closed-anchor', 'old-third-group', 'old-leader', 'third-group', 'not-leader', 'duplicate-state', 'zombie', 'placeholder', 'cleanup-phase', 'stale-query', 'old-observation', 'unknown-group-member']) {
  test(`recorder transition rejects ${mode} without granting new group authority`, async t => {
    const f = await fixture(t);
    let initial = f.inherited, current = f.detached;
    const before = {}, after = {};
    const command = replacement => { initial = changed(initial, { command: replacement }); current = changed(current, { command: replacement }); };
    switch (mode) {
      case 'foreign-uid': initial = changed(initial, { uid: uid + 1 }); current = changed(current, { uid: uid + 1 }); break;
      case 'arbitrary-binary': command(initial.command.replace(binary, binary + '.other')); break;
      case 'input-protocol': command(initial.command.replace('pipe:0', 'https://foreign.invalid/input')); break;
      case 'extra-option': command(initial.command.replace(' -y ', ' -y -nostdin ')); break;
      case 'codec': command(initial.command.replace('libvpx-vp9', 'libx264')); break;
      case 'bitrate': command(initial.command.replace('2444k', '2445k')); break;
      case 'threads': command(initial.command.replace('-threads 1', '-threads 2')); break;
      case 'filter': command(initial.command.replace('crop=1100:800', 'crop=1099:800')); break;
      case 'fps': command(initial.command.replace('-r 25', '-r 999')); break;
      case 'creation': command(initial.command.replace('2026-11-18T11:23:08.995Z', '2026-02-31T11:23:08.995Z')); break;
      case 'output-escape': command(initial.command.replace(f.outputs, join(f.evidence, '../foreign/.playwright-artifacts-0'))); break;
      case 'output-space': command(initial.command.replace('/page@', '/some page@')); break;
      case 'output-symlink': {
        const target = join(f.directory, 'foreign-output'); await fs.mkdir(target); await fs.rmdir(f.outputs); await fs.symlink(target, f.outputs);
        f.fixtureLinks.push({ path: f.outputs, target }); break;
      }
      case 'output-hardlink': {
        const file = initial.command.split(' ').at(-1); await fs.writeFile(file, 'owned fixture'); await fs.link(file, join(f.directory, 'foreign-link')); break;
      }
      case 'generic-process': command(`${node} -e arbitrary`); break;
      case 'generic-parent': before.parent = changed(f.parent, { command: `${node} -e arbitrary` }); after.parent = before.parent; break;
      case 'old-third-group': initial = changed(initial, { group: recorderPid + 10 }); break;
      case 'old-leader': initial = changed(initial, { state: 'Rs' }); break;
    }
    f.observe(initial, before);
    switch (mode) {
      case 'uid': current = changed(current, { uid: uid + 1 }); break;
      case 'ppid': current = changed(current, { parent: anchorPid }); break;
      case 'birth': current = changed(current, { started: 'Wed Nov 18 20:23:09 2026' }); break;
      case 'argv': current = changed(current, { command: current.command.replace('2444k', '2445k') }); break;
      case 'parent-argv': after.parent = changed(f.parent, { command: f.parent.command + ' --extra' }); break;
      case 'parent-birth': after.parent = changed(f.parent, { started: 'reused worker birth' }); break;
      case 'parent-uid': after.parent = changed(f.parent, { uid: uid + 1 }); break;
      case 'missing-parent': after.parent = null; break;
      case 'broken-chain': after.anchor = changed(f.anchor, { parent: 1 }); break;
      case 'closed-anchor': f.owner.recorderTest.resources[0].child.exitCode = 0; break;
      case 'third-group': current = changed(current, { group: recorderPid + 10 }); break;
      case 'not-leader': current = changed(current, { state: 'S' }); break;
      case 'duplicate-state': current = changed(current, { state: 'Sss' }); break;
      case 'zombie': current = changed(current, { state: 'Zs' }); break;
      case 'placeholder': current = changed(current, { command: '(ffmpeg-mac)' }); break;
      case 'cleanup-phase': after.phase = 'cleanup-initial'; break;
      case 'stale-query': after.queryFields = { started_monotonic_ms: performance.now() - 602, closed_monotonic_ms: performance.now() - 601 }; break;
      case 'old-observation': await new Promise(resolve => setTimeout(resolve, 510)); break;
      case 'unknown-group-member': after.extra = [row(recorderPid + 10, 1, recorderPid, 'S', '/foreign/process')]; break;
    }
    const result = f.observe(current, after);
    assert.equal(f.owner.failure?.code, 'IDENTITY_MISMATCH');
    assert.equal(f.owner.recorderTest.inspection.ffmpeg_group_transitions?.length ?? 0, 0);
    f.owner.recorderTest.freshSignals(result, 'SIGTERM', 'negative-regression');
    assert.ok((f.owner.recorderTest.inspection.test_signals ?? []).every(signal => signal.target !== recorderPid && signal.target !== -recorderPid));
  });
}

for (const mode of ['inode', 'hash', 'mode', 'symlink', 'hardlink', 'worker-replacement', 'pinned-hash']) test(`recorder selected file rejects ${mode}`, async t => {
  const f = await fixture(t, { isolatedBinary: true });
  assert.ok(f.owner.recorderTest.selection, 'isolated registry model pins an owned copy of the selected binary');
  f.observe();
  switch (mode) {
    case 'inode': await fs.rename(f.selectedBinary, f.selectedBinary + '.before'); await fs.copyFile(f.selectedBinary + '.before', f.selectedBinary); break;
    case 'hash': await fs.appendFile(f.selectedBinary, 'changed'); break;
    case 'mode': await fs.chmod(f.selectedBinary, 0o600); break;
    case 'symlink': await fs.rename(f.selectedBinary, f.selectedBinary + '.before'); await fs.symlink(f.selectedBinary + '.before', f.selectedBinary);
      f.fixtureLinks.push({ path: f.selectedBinary, target: f.selectedBinary + '.before' }); break;
    case 'hardlink': await fs.link(f.selectedBinary, f.selectedBinary + '.other'); break;
    case 'worker-replacement': await fs.appendFile(f.selectedWorker, '\n// owned fixture replacement\n'); break;
    case 'pinned-hash': f.owner.recorderTest.selection.binary.sha256 = '0'.repeat(64); break;
  }
  f.observe(f.detached);
  assert.equal(f.owner.failure?.code, 'IDENTITY_MISMATCH');
  assert.equal(f.owner.recorderTest.inspection.ffmpeg_group_transitions?.length ?? 0, 0);
});

for (const mode of ['absence', 'zombie', 'uid', 'birth', 'pid', 'command', 'group', 'reverse', 'placeholder', 'parent-exit', 'parent-change', 'cleanup', 'overlap', 'late', 'new-member', 'binary-change']) {
  test(`recorder pending confirmation handles ${mode} without premature authority`, async t => {
    const f = await fixture(t, { isolatedBinary: mode === 'binary-change' });
    f.observe(); f.observe(f.detached);
    let current = f.detached;
    const options = {};
    switch (mode) {
      case 'absence': current = null; break;
      case 'zombie': current = changed(current, { state: 'Zs', command: '(ffmpeg-mac)' }); break;
      case 'uid': current = changed(current, { uid: uid + 1 }); break;
      case 'birth': current = changed(current, { started: 'reused birth' }); break;
      case 'pid': current = changed(current, { pid: recorderPid + 10 }); break;
      case 'command': current = changed(current, { command: current.command + ' --foreign' }); break;
      case 'group': current = changed(current, { group: recorderPid + 10 }); break;
      case 'reverse': current = f.inherited; break;
      case 'placeholder': current = changed(current, { command: '(ffmpeg-mac)' }); break;
      case 'parent-exit': options.parent = null; break;
      case 'parent-change': options.parent = changed(f.parent, { command: `${node} arbitrary` }); break;
      case 'cleanup': options.phase = 'cleanup-initial'; break;
      case 'overlap': options.queryFields = { started_monotonic_ms: performance.now() - 1000 }; break;
      case 'late': await new Promise(resolve => setTimeout(resolve, 510)); break;
      case 'new-member': options.extra = [row(recorderPid + 10, 1, recorderPid, 'S', '/foreign/process')]; break;
      case 'binary-change': await fs.appendFile(f.selectedBinary, 'changed'); break;
    }
    const result = f.observe(current, options);
    assert.equal(result.live.has(recorderPid), false);
    f.owner.recorderTest.freshSignals(result, 'SIGTERM', 'pending-negative');
    assert.ok((f.owner.recorderTest.inspection.test_signals ?? []).every(signal => signal.target !== recorderPid && signal.target !== -recorderPid));
    const terminal = ['absence', 'zombie'].includes(mode);
    assert.equal(f.owner.recorderTest.inspection.ffmpeg_group_transitions[0].status, terminal ? 'ended' : 'rejected');
    assert.equal(f.owner.recorderTest.identities.get(recorderPid).lastLive.group, anchorPid);
    assert.equal(f.owner.failure === undefined, terminal);
  });
}

for (const mode of ['reverse', 'third-group', 'new-member']) test(`confirmed recorder refuses ${mode} without a second transition`, async t => {
  const f = await fixture(t);
  f.observe(); f.observe(f.detached); f.observe(f.detached);
  const result = f.observe(mode === 'reverse' ? f.inherited : mode === 'third-group' ? changed(f.detached, { group: recorderPid + 10 }) : f.detached,
    mode === 'new-member' ? { extra: [row(recorderPid + 10, 1, recorderPid, 'S', '/foreign/process')] } : {});
  assert.equal(f.owner.failure?.code, 'IDENTITY_MISMATCH');
  assert.equal(result.live.has(recorderPid), false);
  assert.equal(f.owner.recorderTest.inspection.ffmpeg_group_transitions.length, 1);
});

test('confirming one recorder leaves a sibling pending recorder group quarantined', async t => {
  const f = await fixture(t);
  const sibling = changed(f.inherited, { pid: recorderPid + 1 });
  f.observe(f.inherited, { extra: [sibling] });
  f.observe(f.detached, { extra: [sibling] });
  const detachedSibling = changed(sibling, { group: sibling.pid, state: 'Rs' });
  const result = f.observe(f.detached, { extra: [detachedSibling] });
  assert.equal(result.live.has(recorderPid), true);
  assert.equal(result.live.has(sibling.pid), false);
  assert.ok(result.revokedGroups.has(anchorPid));
  assert.ok(result.revokedGroups.has(sibling.pid));
  assert.equal(f.owner.recorderTest.identities.get(sibling.pid).lastLive.group, anchorPid);
});

test('reusing a pending query never counts as independent confirmation', async t => {
  const f = await fixture(t);
  f.observe(); f.observe(f.detached);
  const pending = f.owner.recorderTest.identities.get(recorderPid).recorder.pending;
  const duplicate = f.observe(f.detached, { queryFields: { ...pending.query, parse_result: 'parsed' } });
  assert.equal(f.owner.failure, undefined);
  assert.equal(duplicate.live.has(recorderPid), false);
  assert.equal(f.owner.recorderTest.identities.get(recorderPid).lastLive.group, anchorPid);
  const confirmed = f.observe(f.detached);
  assert.equal(confirmed.live.has(recorderPid), true);
});

test('immediate cleanup cannot signal either side of an unconfirmed recorder transition', async t => {
  const f = await fixture(t);
  f.observe(); f.observe(f.detached);
  await f.owner.cleanup();
  assert.equal(f.owner.failure?.code, 'FFMPEG_GROUP_UNVERIFIED');
  assert.equal(f.owner.cleanupVerified, false);
  assert.ok(f.owner.recorderTest.inspection.signals.every(signal => ![recorderPid, -recorderPid, -anchorPid].includes(signal.target)));
});

test('a pending recorder that ended cannot reappear under the same PID with another birth', async t => {
  const f = await fixture(t);
  f.observe(); f.observe(f.detached); f.observe(null);
  const result = f.observe(changed(f.detached, { started: 'reused recorder birth' }));
  assert.equal(f.owner.failure?.code, 'IDENTITY_MISMATCH');
  assert.equal(result.live.has(recorderPid), false);
  assert.equal(f.owner.recorderTest.identities.get(recorderPid).lastLive.group, anchorPid);
});

test('a recorder outside the owned worker ancestry is never enrolled or signalled', async t => {
  const f = await fixture(t);
  f.observe(changed(f.inherited, { parent: process.pid }));
  const result = f.observe(changed(f.detached, { parent: process.pid }));
  assert.equal(f.owner.recorderTest.identities.has(recorderPid), false);
  f.owner.recorderTest.freshSignals(result, 'SIGTERM', 'foreign-recorder');
  assert.ok((f.owner.recorderTest.inspection.test_signals ?? []).every(signal => signal.target !== recorderPid && signal.target !== -recorderPid));
});

for (const end of ['absent', 'zombie']) test(`selected recorder exit display revokes authority until independent ${end}`, async t => {
  const f = await fixture(t);
  f.observe(f.detached);
  const display = changed(f.detached, { command: '(ffmpeg-mac)', state: '?Es' });
  const pending = f.observe(display, { phase: 'cleanup-initial' });
  assert.equal(f.owner.failure, undefined);
  assert.equal(pending.live.has(recorderPid), false);
  assert.ok(pending.uncertain.has(recorderPid));
  assert.ok(pending.pendingExitPids.has(recorderPid));
  assert.ok(pending.revokedGroups.has(recorderPid));
  f.owner.recorderTest.freshSignals(pending, 'SIGKILL', 'exit-display-pending');
  assert.ok((f.owner.recorderTest.inspection.test_signals ?? []).every(value => Math.abs(value.target) !== recorderPid));
  const confirmed = f.observe(end === 'absent' ? null : changed(display, { state: 'Zs' }), { phase: 'cleanup-final' });
  assert.equal(f.owner.failure, undefined);
  assert.equal(confirmed.uncertain.has(recorderPid), false);
  assert.equal(confirmed.pendingExitPids.has(recorderPid), false);
  assert.equal(confirmed.live.has(recorderPid), false);
});

for (const mode of ['wrong-live-owner', 'birth', 'uid', 'parent', 'group', 'binary', 'display', 'stale', 'overlap', 'unconfirmed', 'timeout', 'exact-R-state', 'exact-Rs-state']) {
  test(`selected recorder exit fails closed for ${mode}`, async t => {
    const f = await fixture(t, { isolatedBinary: mode === 'binary' });
    f.observe(f.detached);
    let display = changed(f.detached, { command: '(ffmpeg-mac)', state: '?Es' });
    const options = { phase: 'cleanup-initial' };
    if (mode === 'wrong-live-owner') options.parent = changed(f.parent, { command: `${node} /foreign-worker` });
    if (['birth', 'uid', 'parent', 'group'].includes(mode)) display = changed(display, { [mode === 'birth' ? 'started' : mode]: mode === 'birth' ? 'another birth' : 12 });
    if (mode === 'binary') await fs.chmod(f.selectedBinary, 0o700);
    if (mode === 'display') display = changed(display, { command: '(ffmpeg)' });
    if (mode === 'exact-R-state') display = changed(display, { state: 'R' });
    if (mode === 'exact-Rs-state') display = changed(display, { state: 'Rs' });
    if (mode === 'stale') options.queryFields = { started_monotonic_ms: performance.now() - 602, closed_monotonic_ms: performance.now() - 601 };
    if (mode === 'timeout') options.queryFields = { status: null, errno: 'ETIMEDOUT', reaped: false };
    const pending = f.observe(display, options);
    if (mode === 'unconfirmed') f.observe(display, { phase: 'cleanup-final' });
    if (mode === 'overlap') f.observe(null, { phase: 'cleanup-final', queryFields: { started_monotonic_ms: performance.now() - 1000 } });
    assert.ok(f.owner.failure, mode);
    assert.equal(pending.live.has(recorderPid), false);
    f.owner.recorderTest.freshSignals(pending, 'SIGKILL', 'exit-display-rejected');
    assert.ok((f.owner.recorderTest.inspection.test_signals ?? []).every(value => Math.abs(value.target) !== recorderPid));
  });
}

async function syntheticLifecycle(f, fields = {}) {
  const proofs = f.owner.recorderTest.proofs;
  assert.ok(proofs, 'NEW authenticated recorder lifecycle proof is required');
  const session = proofs.prepare(f.directory);
  session.anchorPid = anchorPid;
  const sha = value => createHash('sha256').update(value).digest('hex');
  const base = { token: session.token, instance: randomUUID(), worker_instance: randomUUID(), worker: workerPid, worker_parent: anchorPid,
    uid, pid: recorderPid, command_sha256: sha(f.detached.command), output_sha256: sha(f.detached.command.split(' ').at(-1)),
    binary_sha256: f.owner.recorderTest.selection.binary.sha256, ...fields };
  let seq = 0, previous = '';
  const emit = async (kind, data = {}) => {
    const enrollment = proofs.records.get(recorderPid)?.enrollmentPin?.sha256 ?? null;
    const payload = { ...base, seq: seq++, previous, kind, at_ns: String(process.hrtime.bigint()),
      ...(['exit', 'close'].includes(kind) ? { enrollment_sha256: enrollment } : {}), ...data };
    const mac = createHmac('sha256', session.key).update(JSON.stringify(payload)).digest('hex'); previous = mac;
    await fs.appendFile(session.journal, JSON.stringify({ payload, mac }) + '\n');
  };
  await emit('spawn');
  return { proofs, session, base, emit };
}

for (const state of ['Rs', '?s', 'Us']) for (const closeTiming of ['after-observation', 'during-census']) test(`synthetic authenticated ${state} stays unsignallable until close proof and later independent absence (${closeTiming})`, async t => {
  const f = await fixture(t), proof = await syntheticLifecycle(f);
  f.observe(f.detached);
  const display = changed(f.detached, { command: '(ffmpeg-mac)', state });
  const started = String(process.hrtime.bigint());
  const close = async () => {
    await proof.emit('exit', { code: 0, signal: null, handle_code: 0, handle_signal: null });
    await proof.emit('close', { code: 0, signal: null, handle_code: 0, handle_signal: null });
  };
  if (closeTiming === 'during-census') await close();
  const pending = f.observe(display, { queryFields: { started_hrtime_ns: started } });
  assert.equal(f.owner.failure, undefined);
  assert.equal(pending.live.has(recorderPid), false);
  assert.ok(pending.pendingExitPids.has(recorderPid));
  f.owner.recorderTest.freshSignals(pending, 'SIGKILL', 'synthetic-pending');
  assert.equal((f.owner.recorderTest.inspection.test_signals ?? []).length, 0);
  if (closeTiming === 'after-observation') await close();
  const ended = f.observe(null);
  assert.equal(f.owner.failure, undefined);
  assert.equal(ended.pendingExitPids.has(recorderPid), false);
  assert.equal(ended.uncertain.has(recorderPid), false);
  assert.equal(proof.proofs.records.get(recorderPid).status, 'confirmed');
  assert.equal(proof.proofs.records.get(recorderPid).diagnostic.rs_fallback_used, true);
  assert.equal(proof.proofs.records.get(recorderPid).diagnostic.trigger_state, state);
});

for (const state of ['Rs', '?s', 'Us']) test(`synthetic old exact ${state} fixture still latches rejection after absence`, async t => {
  const f = await fixture(t);
  f.observe(f.detached);
  const rejected = f.observe(changed(f.detached, { command: '(ffmpeg-mac)', state }));
  f.observe(null);
  assert.equal(f.owner.failure?.code, 'IDENTITY_MISMATCH');
  f.owner.recorderTest.freshSignals(rejected, 'SIGKILL', 'unbound-recorder');
  assert.equal((f.owner.recorderTest.inspection.test_signals ?? []).length, 0);
});

for (const receipt of ['spawn-only', 'close0', 'kill', 'tampered']) for (const state of ['full', 'absent', 'zombie', '?Es', 'Ss', '?E', 'S', 'close-overlap']) {
  test(`synthetic bound ${receipt} receipt leaves original ${state} path unchanged`, async t => {
    const f = await fixture(t), proof = await syntheticLifecycle(f);
    f.observe(f.detached);
    assert.ok(proof.proofs.records.has(recorderPid));
    if (receipt === 'close0') {
      const result = { code: 0, signal: null, handle_code: 0, handle_signal: null };
      await proof.emit('exit', result); await proof.emit('close', result);
    }
    if (receipt === 'kill') await proof.emit('kill');
    if (receipt === 'tampered') await fs.appendFile(proof.session.journal, '{invalid\n');
    const original = ['full', 'absent', 'zombie', 'close-overlap'].includes(state);
    const current = state === 'full' ? f.detached : state === 'zombie' ? changed(f.detached, { state: 'Zs' })
      : original ? null : changed(f.detached, { command: '(ffmpeg-mac)', state });
    const observed = f.observe(current, state === 'close-overlap' ? { queryFields: { started_hrtime_ns: '1' } } : {});
    assert.equal(f.owner.failure, undefined);
    assert.equal(observed.live.has(recorderPid), state === 'full');
    assert.equal(observed.pendingExitPids.has(recorderPid), !original);
    if (!original) {
      const ended = f.observe(null);
      assert.equal(f.owner.failure, undefined);
      assert.equal(ended.pendingExitPids.has(recorderPid), false);
      assert.ok(f.owner.recorderTest.inspection.selected_exit_transitions.some(value => value.kind === 'selected_exit_confirmed'));
    }
    assert.equal(proof.proofs.records.get(recorderPid).diagnostic.rs_fallback_used, false);
  });
}

for (const state of ['?S', 'U', 'random', '?sE', '?', '?s ', 'us', 'US', 'uS', 'Us ']) test(`synthetic authenticated recorder rejects exact unsupported ${JSON.stringify(state)} state`, async t => {
  const f = await fixture(t), proof = await syntheticLifecycle(f);
  f.observe(f.detached);
  const result = { code: 0, signal: null, handle_code: 0, handle_signal: null };
  await proof.emit('exit', result); await proof.emit('close', result);
  const rejected = f.observe(changed(f.detached, { command: '(ffmpeg-mac)', state }));
  const ended = f.observe(null);
  assert.equal(f.owner.failure?.code, 'IDENTITY_MISMATCH');
  assert.equal(proof.proofs.records.get(recorderPid).diagnostic.rs_fallback_used, false);
  assert.equal(proof.proofs.records.get(recorderPid).diagnostic.trigger_state, undefined);
  f.owner.recorderTest.freshSignals(rejected, 'SIGKILL', 'unsupported-state');
  f.owner.recorderTest.freshSignals(ended, 'SIGKILL', 'unsupported-state-absence');
  assert.equal((f.owner.recorderTest.inspection.test_signals ?? []).length, 0);
});

for (const triggerState of ['Rs', '?s', 'Us']) for (const mode of ['token', 'instance-reuse', 'worker', 'worker-parent', 'uid', 'pid', 'argv', 'output', 'binary', 'birth', 'parent', 'group',
  'wrong-worker-birth', 'wrong-worker-command', 'exact-R', 'signal', 'failed-code', 'handle-code', 'error', 'kill-attempt', 'no-close',
  'owner-pid-signal', 'owner-group-signal', 'owner-ancestor-signal', 'payload-mutation', 'signed-mutation', 'malformed', 'symlink', 'hardlink',
  'mode', 'inode', 'oversized', 'truncate', 'stale', 'overlap', 'close-overlap', 'reappearance', 'source-mutation', 'enrollment-mutation', 'wrong-enrollment', 'close-before-enrollment',
  'unknown-event', 'unknown-field', 'worker-instance-change', 'instance-change', 'replayed-token', 'no-exit', 'transport-owner-pin-mismatch', 'late', 'wrong-display', 'observed-uid', 'repeat-query', 'repeat-display', 'never-disappears', 'executable-pin', 'dependency-pin', 'anchor-pin']) {
  test(`synthetic ${triggerState} lifecycle provenance fails closed for ${mode}`, async t => {
    const f = await fixture(t, { isolatedBinary: ['executable-pin', 'dependency-pin'].includes(mode) });
    const fields = {};
    const names = { token: 'token', worker: 'worker', 'worker-parent': 'worker_parent', uid: 'uid', pid: 'pid', argv: 'command_sha256', output: 'output_sha256', binary: 'binary_sha256' };
    if (names[mode]) fields[names[mode]] = ['worker', 'worker-parent', 'uid', 'pid'].includes(mode) ? 19 : mode === 'token' ? 'altered' : '0'.repeat(64);
    const proof = await syntheticLifecycle(f, fields);
    if (mode === 'close-before-enrollment') {
      const result = { code: 0, signal: null, handle_code: 0, handle_signal: null };
      await proof.emit('exit', result); await proof.emit('close', result);
    }
    f.observe(f.detached);
    if (mode === 'instance-reuse') await proof.emit('spawn');
    if (mode === 'owner-pid-signal') proof.proofs.noteSignal(recorderPid);
    if (mode === 'owner-group-signal') proof.proofs.noteSignal(-recorderPid);
    if (mode === 'owner-ancestor-signal') proof.proofs.noteSignal(-anchorPid);
    let display = changed(f.detached, { command: '(ffmpeg-mac)', state: mode === 'exact-R' ? 'R' : triggerState });
    if (mode === 'wrong-display') display = changed(display, { command: '(ffmpeg)' });
    if (mode === 'observed-uid') display = changed(display, { uid: uid + 1 });
    if (mode === 'executable-pin') await fs.chmod(f.selectedBinary, 0o700);
    if (mode === 'dependency-pin') await fs.appendFile(f.selectedWorker, '\n// owned dependency changed\n');
    if (mode === 'anchor-pin') f.owner.recorderTest.resources[0].command = '/missing-owned-anchor';
    if (mode === 'birth') display = changed(display, { started: 'another birth' });
    if (mode === 'parent') display = changed(display, { parent: anchorPid });
    if (mode === 'group') display = changed(display, { group: anchorPid });
    const options = {};
    if (mode === 'wrong-worker-birth') options.parent = changed(f.parent, { started: 'reused worker birth' });
    if (mode === 'wrong-worker-command') options.parent = changed(f.parent, { command: `${node} arbitrary` });
    if (mode === 'stale') options.queryFields = { started_monotonic_ms: performance.now() - 602, closed_monotonic_ms: performance.now() - 601 };
    f.observe(display, options);
    if (mode === 'kill-attempt') await proof.emit('kill');
    if (mode === 'error') await proof.emit('error');
    if (mode === 'unknown-event') await proof.emit('unknown');
    if (mode === 'unknown-field') await proof.emit('error', { unknown: true });
    if (mode === 'worker-instance-change') proof.base.worker_instance = randomUUID();
    if (mode === 'instance-change') proof.base.instance = randomUUID();
    if (mode === 'replayed-token') proof.base.token = randomUUID();
    const result = { code: mode === 'failed-code' ? 1 : mode === 'signal' ? null : 0, signal: mode === 'signal' ? 'SIGTERM' : null,
      handle_code: mode === 'handle-code' ? 1 : mode === 'signal' ? null : mode === 'failed-code' ? 1 : 0, handle_signal: mode === 'signal' ? 'SIGTERM' : null };
    if (mode !== 'no-exit') await proof.emit('exit', result);
    if (mode !== 'no-close') await proof.emit('close', mode === 'wrong-enrollment' ? { ...result, enrollment_sha256: '0'.repeat(64) } : result);
    if (mode === 'signed-mutation') await proof.emit('close', { ...result, code: 1 });
    if (mode === 'payload-mutation') await fs.writeFile(proof.session.journal, (await fs.readFile(proof.session.journal, 'utf8')).replace('"code":0', '"code":1'));
    if (mode === 'malformed') await fs.appendFile(proof.session.journal, '{broken\n');
    if (mode === 'hardlink') await fs.link(proof.session.journal, proof.session.journal + '.link');
    if (mode === 'mode') await fs.chmod(proof.session.journal, 0o644);
    if (mode === 'inode' || mode === 'symlink') {
      await fs.rename(proof.session.journal, proof.session.journal + '.original');
      if (mode === 'inode') await fs.copyFile(proof.session.journal + '.original', proof.session.journal);
      else { await fs.symlink(proof.session.journal + '.original', proof.session.journal); f.fixtureLinks.push({ path: proof.session.journal, target: proof.session.journal + '.original' }); }
    }
    if (mode === 'oversized') await fs.appendFile(proof.session.journal, 'x'.repeat(262145));
    if (mode === 'truncate') await fs.writeFile(proof.session.journal, '');
    if (mode === 'source-mutation') await fs.appendFile(proof.session.preload, '\n// changed owned synthetic source\n');
    if (mode === 'enrollment-mutation') await fs.appendFile(proof.proofs.records.get(recorderPid).enrollmentPin.path, 'changed birth');
    if (mode === 'transport-owner-pin-mismatch') proof.session.journalPin.uid = uid + 1;
    if (mode === 'late') await new Promise(resolve => setTimeout(resolve, 510));
    const endingOptions = mode === 'overlap' ? { queryFields: { started_monotonic_ms: performance.now() - 1000 } }
      : mode === 'close-overlap' ? { queryFields: { started_hrtime_ns: '1' } } : {};
    if (mode === 'repeat-query') endingOptions.queryFields = { ...proof.proofs.records.get(recorderPid).pending };
    const ended = f.observe(['repeat-display', 'never-disappears'].includes(mode) ? display : null, endingOptions);
    if (mode === 'never-disappears') for (let i = 0; i < 3; i++) f.observe(display);
    if (mode === 'reappearance') f.observe(f.detached);
    assert.ok(f.owner.failure, mode);
    f.owner.recorderTest.freshSignals(ended, 'SIGKILL', 'synthetic-lifecycle-negative');
    assert.ok((f.owner.recorderTest.inspection.test_signals ?? []).every(value => ![recorderPid, anchorPid].includes(Math.abs(value.target))));
  });
}

for (const triggerState of ['Rs', '?s', 'Us']) for (const kind of ['child', 'group-member', 'known-reparented-child']) for (const when of ['trigger', 'confirmation']) {
  test(`synthetic ${triggerState} proof refuses surviving ${kind} at ${when}`, async t => {
    const f = await fixture(t), proof = await syntheticLifecycle(f);
    const member = row(recorderPid + 10, kind === 'group-member' ? 1 : recorderPid, kind === 'group-member' ? recorderPid : recorderPid + 10, 'S', '/synthetic/survivor');
    f.observe(f.detached, kind === 'known-reparented-child' ? { extra: [member] } : {});
    const survivor = kind === 'known-reparented-child' ? changed(member, { parent: 1 }) : member;
    const pending = f.observe(changed(f.detached, { command: '(ffmpeg-mac)', state: triggerState }), when === 'trigger' ? { extra: [survivor] } : {});
    const result = { code: 0, signal: null, handle_code: 0, handle_signal: null };
    await proof.emit('exit', result); await proof.emit('close', result);
    const ended = f.observe(null, { extra: [survivor] });
    assert.ok(f.owner.failure);
    assert.equal(proof.proofs.records.get(recorderPid).status, 'rejected');
    assert.ok(ended.uncertain.has(survivor.pid) || ended.live.has(survivor.pid), 'survivor must remain visible');
    f.owner.recorderTest.freshSignals(pending, 'SIGKILL', 'synthetic-survivor-pending');
    f.owner.recorderTest.freshSignals(ended, 'SIGKILL', 'synthetic-survivor-confirmation');
    assert.equal((f.owner.recorderTest.inspection.test_signals ?? []).length, 0);
  });
}

test('real selected recorder transient exit confirms only a later OS absence', async t => {
  const f = await fixture(t), selection = f.owner.recorderTest.selection;
  assert.ok(selection?.current(true));
  const input = (await execute('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x48:r=25', '-t', '0.12', '-c:v', 'mjpeg', '-threads', '1', '-f', 'matroska', 'pipe:1'], { encoding: 'buffer', timeout: 5000 })).stdout;
  const child = spawn(selection.binary.path, f.detached.command.split(' ').slice(1), { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  child.stdout.resume(); let stderr = '';
  child.stderr.on('data', value => { stderr += value; });
  t.after(async () => { child.stdin.end(); await closed; });
  await once(child, 'spawn'); child.stdin.write(input);
  let id = 0;
  const census = async () => {
    const started = performance.now();
    const { stdout } = await execute('/bin/ps', ['-p', `${process.pid},${child.pid}`, '-o', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='], { timeout: 500 });
    const rows = new Map(stdout.trim().split('\n').map(line => {
      const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(\d+)\s+(.*)$/);
      assert.ok(match);
      const value = { pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), state: match[4], started: match[5], uid: Number(match[6]), command: match[7] };
      value.identity = `${value.group} ${value.started} ${value.command}`;
      return [value.pid, value];
    }));
    return { rows, query: { id: ++id, phase: 'monitor', started_monotonic_ms: started, closed_monotonic_ms: performance.now(), parse_result: 'parsed', status: 0, signal: null, errno: null, reaped: true } };
  };
  const first = await census(), original = first.rows.get(child.pid), parent = first.rows.get(process.pid);
  assert.ok(original && parent);
  assert.equal(original.parent, process.pid); assert.equal(original.command, f.detached.command);
  const descriptor = { kind: 'ffmpeg', display: '(ffmpeg-mac)', states: ['?Es', 'Ss'], chain: [parent], current: () => selection.current(true) };
  const tracker = new SelectedBinaryExitTracker(process.platform, uid), wrongOwner = new SelectedBinaryExitTracker(process.platform, uid);
  tracker.capture(original, descriptor, first.query, 'monitor'); wrongOwner.capture(original, descriptor, first.query, 'monitor');
  const second = await census(), display = changed(second.rows.get(child.pid), { command: '(ffmpeg-mac)', state: '?Es' });
  second.rows.set(child.pid, display);
  assert.equal(tracker.inspect(child.pid, second.rows, second.query, 'monitor'), 'pending');
  assert.ok(tracker.signalSuppressedGroups.has(child.pid));
  const foreign = new Map(second.rows); foreign.set(process.pid, changed(parent, { command: `${node} /foreign-live-owner` }));
  assert.equal(wrongOwner.inspect(child.pid, foreign, second.query, 'monitor'), 'rejected');
  assert.ok(wrongOwner.signalSuppressedGroups.has(child.pid));
  child.stdin.end();
  assert.deepEqual(await closed, [0, null]); assert.equal(stderr, '');
  const final = await census();
  assert.equal(final.rows.has(child.pid), false);
  assert.equal(tracker.inspect(child.pid, final.rows, final.query, 'monitor'), 'absent');
  await fs.writeFile(join(dirname(process.env.TMPDIR), 'evidence/real-selected-exit.json'), JSON.stringify({ status: 'passed',
    real_selected_binary: selection.binary, actual_original: original, actual_parent: parent, real_exit: { code: 0, signal: null },
    display_source: 'injected exact historical Darwin display; not a claim of kernel placeholder capture',
    original_query: first.query, pending_query: second.query, independent_absence_query: final.query,
    transitions: tracker.transitions, wrong_live_owner: wrongOwner.transitions, signals_sent: 0 }, null, 2));
});

for (const injectedState of [null, 'Rs', '?s', 'Us']) test(`actual selected recorder under the installed Playwright worker exits normally without a browser${injectedState ? ` with injected historical ${injectedState} census` : ''}`, { timeout: 15000 }, async t => {
  assert.ok(process.env.TMPDIR?.includes('/.artifacts/runs/'));
  const directory = await fs.mkdtemp(join(process.env.TMPDIR, 'recorder-actual-'));
  const evidence = join(dirname(process.env.TMPDIR), injectedState === 'Us' ? 'evidence/recorder-actual-us-injected' : injectedState === '?s' ? 'evidence/recorder-actual-qs-injected' : injectedState === 'Rs' ? 'evidence/recorder-actual-rs-injected' : 'evidence/recorder-actual');
  const outputDirectory = join(evidence, 'test-results/.playwright-artifacts-0');
  await fs.mkdir(outputDirectory, { recursive: true });
  const input = join(directory, 'input.mkv'), ready = join(directory, 'ready.json'), release = join(directory, 'release'), workerRelease = join(directory, 'worker-release');
  const output = join(outputDirectory, 'page@0123456789abcdef0123456789abcdef.webm');
  await execute('/opt/homebrew/bin/ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x48:r=25', '-t', '0.12', '-c:v', 'mjpeg', '-threads', '1', '-f', 'matroska', input], { timeout: 5000 });
  const args = ['-loglevel', 'error', '-f', 'matroska', '-fpsprobesize', '0', '-probesize', '32', '-analyzeduration', '0', '-i', 'pipe:0', '-y', '-an', '-r', '25', '-c:v', 'libvpx-vp9',
    '-qmin', '0', '-qmax', '50', '-crf', '8', '-deadline', 'realtime', '-cpu-used', '8', '-lag-in-frames', '0', '-b:v', '2444k', '-threads', '1', '-tile-columns', '0', '-row-mt', '1',
    '-vf', 'pad=1100:800:0:0:gray,crop=1100:800:0:0', '-metadata', `creation_time=${new Date().toISOString()}`, output];
  await fs.writeFile(join(directory, 'playwright.config.cjs'), `module.exports={testDir:${JSON.stringify(directory)},testMatch:'recorder.spec.cjs',outputDir:${JSON.stringify(join(evidence, 'worker-results'))},reporter:'line',timeout:10000,workers:1};`);
  await fs.writeFile(join(directory, 'recorder.spec.cjs'), `const {test,expect}=require(${JSON.stringify(join(root, 'node_modules/@playwright/test/index.js'))});
const fs=require('node:fs'),{spawn}=require('node:child_process'),{once}=require('node:events');
test('real selected binary, no browser',async()=>{
 const args=${JSON.stringify(args)},child=spawn(${JSON.stringify(binary)},args,{detached:true,stdio:['pipe','pipe','pipe']});
 let stderr='';child.stderr.on('data',data=>stderr+=data);const closed=once(child,'close');
 try {await once(child,'spawn');child.stdin.write(fs.readFileSync(${JSON.stringify(input)}));
 fs.writeFileSync(${JSON.stringify(ready)},JSON.stringify({worker_pid:process.pid,recorder_pid:child.pid,inherited_option_preserved:process.env.NODE_OPTIONS.includes('--no-warnings')}));
 while(!fs.existsSync(${JSON.stringify(release)}))await new Promise(resolve=>setTimeout(resolve,20));
 child.stdin.end();const [code,signal]=await closed;expect({code,signal,stderr}).toEqual({code:0,signal:null,stderr:''});
 fs.writeFileSync(${JSON.stringify(join(evidence, 'recorder-exit.json'))},JSON.stringify({code,signal,stderr}));
 while(!fs.existsSync(${JSON.stringify(workerRelease)}))await new Promise(resolve=>setTimeout(resolve,20));
 }finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await closed;}}
});`);
  let actualOwner = processOwner;
  if (injectedState) {
    const source = (await fs.readFile(join(root, 'tools/qa/runtime.mjs'), 'utf8'))
      .replace("export const workspace = resolve(import.meta.dirname, '../..');", `export const workspace = ${JSON.stringify(root)};`)
      .replace('monitor.unref();', 'clearInterval(monitor);')
      .replace('return { start, execute, cleanup, signal:', 'return { recorderTest: { collect, readCensus, observe, proofs: recorderProofs, freshSignals }, start, execute, cleanup, signal:');
    await fs.writeFile(join(directory, 'runtime.mjs'), source);
    for (const name of ['ownership.mjs', 'chrome-exit.mjs', 'profiles-exit.mjs']) await fs.copyFile(join(root, 'tools/qa', name), join(directory, name));
    actualOwner = (await import(pathToFileURL(join(directory, 'runtime.mjs')).href)).processOwner;
  }
  const owner = actualOwner(evidence, { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --no-warnings`, STEELFLOW_QA_MANAGED: '1', STEELFLOW_EVIDENCE_DIR: evidence });
  let anchor, registration;
  t.after(async () => {
    await fs.writeFile(release, 'test finalizer');
    await fs.writeFile(workerRelease, 'test finalizer');
    await owner.cleanup();
    if (anchor) await anchor.done;
    if (!owner.failure) await fs.rm(directory, { recursive: true });
  });
  anchor = owner.start(process.execPath, [cli, 'test', '--config', join(directory, 'playwright.config.cjs'), '--workers=1']);
  const deadline = performance.now() + 5000;
  while (!registration) {
    try { registration = JSON.parse(await fs.readFile(ready, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (owner.failure) throw owner.failure;
    if (performance.now() >= deadline) throw new Error('Actual worker did not register its recorder');
    if (!registration) await new Promise(resolve => setTimeout(resolve, 20));
  }
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(registration.inherited_option_preserved, true);
  let injectedObservation;
  if (injectedState) {
    await owner.recorderTest.collect('monitor', 500);
    assert.ok(owner.recorderTest.proofs.records.has(registration.recorder_pid), 'real OS census must independently bind actual child instance');
    const sample = await owner.recorderTest.readCensus('monitor', 500);
    const original = sample.rows.find(value => value.pid === registration.recorder_pid);
    assert.equal(original.command, [binary, ...args].join(' '));
    const injected = changed(original, { command: '(ffmpeg-mac)', state: injectedState });
    const pending = owner.recorderTest.observe(sample.rows.map(value => value.pid === original.pid ? injected : value), sample.query, 'monitor');
    assert.equal(pending.live.has(original.pid), false);
    assert.ok(pending.pendingExitPids.has(original.pid));
    assert.ok(pending.revokedGroups.has(original.group));
    assert.ok(pending.revokedGroups.has(anchor.pid));
    injectedObservation = { synthetic_census: true, display_source: `injected exact historical ${injectedState}; no claim of natural kernel ${injectedState} capture`,
      pid: original.pid, birth: original.started, actual_state: original.state, injected_state: injected.state, query: sample.query.id };
  }
  const observation = (await execute('/bin/ps', ['-p', [anchor.pid, registration.worker_pid, registration.recorder_pid].join(','), '-o', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='], { timeout: 500 })).stdout;
  const rows = observation.trim().split('\n').map(line => {
    const fields = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(\d+)\s+(.*)$/);
    assert.ok(fields);
    return { pid: Number(fields[1]), parent: Number(fields[2]), group: Number(fields[3]), state: fields[4], started: fields[5], uid: Number(fields[6]), command: fields[7] };
  });
  const recorded = rows.find(row => row.pid === registration.recorder_pid), workerRow = rows.find(row => row.pid === registration.worker_pid);
  assert.equal(recorded.parent, registration.worker_pid);
  assert.equal(recorded.group, recorded.pid);
  assert.equal(recorded.uid, uid);
  assert.match(recorded.state, /s/);
  assert.equal(recorded.command, [binary, ...args].join(' '));
  assert.equal(workerRow.command, `${node} ${worker}`);
  assert.equal(workerRow.parent, anchor.pid);
  assert.equal(workerRow.group, anchor.pid);
  assert.equal(owner.failure, undefined);
  await fs.writeFile(release, 'normal stdin close');
  const recorderDeadline = performance.now() + 2000;
  while (true) {
    try { JSON.parse(await fs.readFile(join(evidence, 'recorder-exit.json'), 'utf8')); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (owner.failure) throw owner.failure;
    if (performance.now() >= recorderDeadline) throw new Error('Real recorder did not close normally');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  // Keep the original full worker chain alive through independent monitor censuses.
  if (injectedState) {
    const absent = await owner.recorderTest.collect('monitor', 500);
    assert.equal(absent.byPid.has(registration.recorder_pid), false);
    assert.equal(absent.pendingExitPids.has(registration.recorder_pid), false);
  } else await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(owner.failure, undefined);
  await fs.writeFile(workerRelease, 'recorder independently ended');
  assert.equal(await anchor.done, 0);
  await owner.cleanup();
  assert.equal(owner.failure, undefined);
  assert.equal(owner.cleanupVerified, true);
  for (const pid of [anchor.pid, registration.worker_pid, registration.recorder_pid]) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  const probe = JSON.parse((await execute('/opt/homebrew/bin/ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', output], { timeout: 5000 })).stdout);
  assert.deepEqual(probe.streams, [{ codec_name: 'vp9', width: 1100, height: 800 }]);
  const cleanup = JSON.parse(await fs.readFile(join(evidence, 'descendants.json'), 'utf8'));
  assert.equal(cleanup.complete, true);
  assert.equal(cleanup.deadline_overrun_ms, 0);
  assert.equal(cleanup.inspection.ffmpeg_recorder_selection.available, true);
  assert.equal(cleanup.inspection.ffmpeg_recorder_selection.binary.path, binary);
  const natural = cleanup.inspection.recorder_lifecycle.find(value => value.pid === registration.recorder_pid);
  assert.equal(natural?.status, injectedState ? 'confirmed' : 'bound');
  assert.equal(natural.rs_fallback_used, !!injectedState);
  assert.equal(natural.trigger_state, injectedState ?? undefined);
  assert.equal(natural.transport_valid, true);
  assert.match(natural.events_sha256 ?? natural.enrollment_sha256, /^[a-f0-9]{64}$/);
  assert.equal(natural.instrumentation_installed, true);
  assert.equal(natural.owner_bound, true);
  assert.deepEqual(natural.events.map(value => value.kind), ['spawn', 'exit', 'close']);
  assert.equal(natural.last_census.observation, 'absent');
  assert.deepEqual(natural.close, { code: 0, signal: null, handle_code: 0, handle_signal: null });
  const ownedPids = [anchor.pid, registration.worker_pid, registration.recorder_pid];
  assert.equal(cleanup.inspection.signals.filter(value => ownedPids.includes(Math.abs(value.target))).length, 0);
  assert.ok(cleanup.stopped.some(row => row.pid === registration.recorder_pid && row.observed_identity.endsWith([binary, ...args].join(' '))));
  await fs.writeFile(join(evidence, 'actual-recorder-result.json'), JSON.stringify({ status: 'passed', browser_launched: false, natural_startup_race_forced: false,
    registration: { worker_pid: registration.worker_pid, recorder_pid: registration.recorder_pid },
    rows: rows.map(({ command, ...value }) => ({ ...value, command_sha256: createHash('sha256').update(command).digest('hex') })),
    injected_observation: injectedObservation ?? null, probe, output_bytes: (await fs.stat(output)).size, cleanup, remaining_owned_pids: 0 }, null, 2));
});
