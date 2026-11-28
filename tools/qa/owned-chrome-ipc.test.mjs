import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { OwnedChromeIpc } from './owned-chrome-ipc.mjs';
import { enrolledChrome, canAcquireChrome } from './chrome-exit.mjs';

const browserPath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const digest = value => createHash('sha256').update(value).digest('hex');
const uid = process.getuid();
const unsafeFixtureRoots = new Set();

async function unsafeFixtureRoot(t) {
  const owned = await fs.mkdtemp('/tmp/s7-');
  let root = owned, pin;
  unsafeFixtureRoots.add(owned);
  t.after(async () => {
    let current;
    try { current = await fs.lstat(root); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    assert.equal(current.isSymbolicLink(), false);
    assert.equal(current.isDirectory(), true);
    if (pin) assert.deepEqual([current.dev, current.ino, current.uid], [pin.dev, pin.ino, pin.uid]);
    await fs.rm(root, { recursive: true, force: true });
  });
  root = await fs.realpath(owned);
  pin = await fs.lstat(root);
  return root;
}

test.after(async () => {
  const retained = [];
  for (const root of unsafeFixtureRoots) {
    try { await fs.lstat(root); retained.push(root); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  console.log(JSON.stringify({ ipc_fixture_cleanup: { created: unsafeFixtureRoots.size, all_absent: retained.length === 0,
    retained: retained.slice(0, 16), retained_truncated: retained.length > 16 } }));
  assert.deepEqual(retained, []);
});

async function enrollment(t, mode = 'normal') {
  assert.ok(process.env.TMPDIR?.includes('/.artifacts/runs/'));
  const runtime = mode === 'dual-cleanup' ? await unsafeFixtureRoot(t) : await fs.mkdtemp(join(process.env.TMPDIR, 'ipc-uid-'));
  const evidence = await fs.mkdtemp(join(dirname(process.env.TMPDIR), 'evidence/ipc-uid-'));
  const profileRoot = mode === 'dual-cleanup' ? await fs.mkdtemp(join(runtime, 'qa-')) : runtime;
  const profile = await fs.mkdtemp(join(profileRoot, 'profile-'));
  const command = [process.execPath, 'tools/qa/run.mjs', 'browser', '--evidence', 'synthetic-7341'];
  const row = (pid, parent, group, started, command) => ({ pid, parent, group, uid, state: 'S', started, command,
    identity: `${group} ${started} ${command}` });
  // Actual 7341 topology: renderer -> browser31454 -> worker31450 -> headed31446.
  const rows = new Map([
    row(31441, process.pid, 31441, 'Fri Nov 20 18:15:15 2026', command.join(' ')),
    row(31446, 31441, 31446, 'Fri Nov 20 18:15:53 2026', `${process.execPath} /owned/playwright/cli.js test --headed --workers=1`),
    row(31450, 31446, 31446, 'Fri Nov 20 18:15:54 2026', `${process.execPath} /owned/playwright/workerProcessEntry.js`),
    row(31454, 31450, 31454, 'Fri Nov 20 18:15:54 2026', `${browserPath} --user-data-dir=${profile} --remote-debugging-pipe`),
  ].map(value => [value.pid, value]));
  const owner = new OwnedChromeIpc({ root: process.cwd(), directory: runtime, runtime, evidence, qaEvidence: evidence,
    runId: '7341f811-d420-49e5-8418-163401892d68', launcher: { pid: 31441, exitCode: null, signalCode: null }, command, onFailure() {} });
  const stat = await fs.stat(profile);
  owner.state = 'pending'; owner.generation = 1;
  owner.candidate = { pid: 31454, profile, profileIdentity: { dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode, type: 'directory' },
    pins: [], members: new Map(['SingletonLock', 'SingletonCookie', 'SingletonSocket'].map((name, index) => [name,
      { path: join(profile, name), dev: stat.dev, ino: index + 1, uid, mode: 0o120700, type: 'symlink', literal: `/synthetic/${name}` }])),
    phase: { pid: 31446, started_at: '2026-11-20T09:15:53.798Z', command_sha256: digest(rows.get(31446).command) }, deadline: performance.now() + 2000 };
  owner.platformRoot = async () => ({ literal: runtime, canonical: runtime });
  owner.endpointMetadata = async () => ({ acceptedKernelNames: ['/synthetic/socket'], bytes: 128 });
  owner.profileMembers = async () => ({ members: owner.candidate.members });
  owner.observeVersion = async () => {};
  owner.scheduleRefresh = () => {};
  const phases = [];
  owner.query = async (executable, args, phase) => {
    phases.push(phase);
    let stdout;
    if (executable === '/usr/sbin/lsof') stdout = 'p31454\0f7\0tunix\0n/synthetic/socket\0';
    else {
      const observed = [...rows.values()].map(value => ({ ...value }));
      if (phase === 'enroll-after' && mode.startsWith('changed-')) {
        const target = observed.find(value => value.pid === (mode === 'changed-browser-uid' ? 31454 : 31450));
        if (mode.endsWith('birth')) target.started = 'Fri Nov 20 18:15:55 2026'; else target.uid++;
      }
      // The wire response follows the requested real ps columns; old queries omit UID.
      const hasUid = args[1].includes('uid=');
      stdout = observed.map(value => `${value.pid} ${value.parent} ${value.group} ${value.state} ${value.started} ${hasUid ? value.uid + ' ' : ''}${value.command}`).join('\n');
    }
    return { stdout, sample: { phase, started_ms: performance.now(), duration_ms: 0, reaped: true, exit_code: 0, signal: null } };
  };
  t.after(() => owner.clearRefresh());
  return { owner, rows, profileIdentity: stat, runtime, evidence, phases };
}

test('7341 real IPC producer preserves UID and original chain births for runtime enrollment', async t => {
  const f = await enrollment(t);
  await f.owner.verify(1);
  const receipt = JSON.parse(await fs.readFile(join(f.evidence, 'owned-chrome-ipc.json'), 'utf8'));
  assert.equal(receipt.browser_enrollment_observation.uid, uid);
  assert.equal(receipt.lease.browser.uid, uid);
  assert.deepEqual(receipt.lease.browser.owned_chain, [31454, 31450, 31446]);
  assert.deepEqual(receipt.lease.browser.owned_chain_observations.map(value => [value.pid, value.parent, value.group, value.uid, value.started]), [
    [31454, 31450, 31454, uid, 'Fri Nov 20 18:15:54 2026'],
    [31450, 31446, 31446, uid, 'Fri Nov 20 18:15:54 2026'],
    [31446, 31441, 31446, uid, 'Fri Nov 20 18:15:53 2026'],
  ]);
  const pins = new Map([...f.rows].map(([pid, value]) => [pid, { lastLive: value }]));
  const enrolled = enrolledChrome(receipt, f.owner.runId, f.runtime, pins, [{ browser: browserPath, current: () => true }], f.profileIdentity, new Date().toISOString());
  assert.ok(enrolled);
  assert.equal(canAcquireChrome(enrolled, f.rows, pins, value => value.pid === 31446), true);
});

for (const mode of ['changed-browser-uid', 'changed-worker-uid', 'changed-worker-birth']) test(`7341 IPC enrollment rejects ${mode} across kernel confirmation`, async t => {
  const f = await enrollment(t, mode);
  await assert.rejects(f.owner.verify(1), error => error.code === 'CHROME_CHANGED' || error.code === 'CHROME_ANCESTRY');
  assert.equal(f.owner.lease, null);
  assert.notEqual(f.owner.state, 'enrolled');
});

for (const mode of ['missing-chain', 'parent-uid', 'parent-birth', 'parent-command', 'lease-chain-swap']) test(`7341 runtime enrollment rejects ${mode} original parent evidence`, async t => {
  const f = await enrollment(t);
  await f.owner.verify(1);
  const receipt = JSON.parse(await fs.readFile(join(f.evidence, 'owned-chrome-ipc.json'), 'utf8'));
  for (const browser of [receipt.browser_enrollment_observation, receipt.lease.browser]) {
    if (mode === 'missing-chain') delete browser.owned_chain_observations;
    if (mode === 'parent-uid') browser.owned_chain_observations[1].uid++;
    if (mode === 'parent-birth') browser.owned_chain_observations[1].started = 'Fri Nov 20 18:15:55 2026';
    if (mode === 'parent-command') browser.owned_chain_observations[1].command_sha256 = '0'.repeat(64);
  }
  if (mode === 'lease-chain-swap') receipt.lease.browser.owned_chain_observations[1].uid++;
  const pins = new Map([...f.rows].map(([pid, value]) => [pid, { lastLive: value }]));
  assert.equal(enrolledChrome(receipt, f.owner.runId, f.runtime, pins, [{ browser: browserPath, current: () => true }], f.profileIdentity, new Date().toISOString()), null);
});

function census(rows, helperPid, phase = 'lease-watch') {
  const observed = [...rows.values()];
  if (!observed.length) observed.push({ pid: process.pid, parent: process.ppid, group: process.pid, uid,
    state: 'S', started: 'Sat Nov 21 17:00:00 2026', command: '/fixture/observer' });
  return { stdout: observed.map(row => `${row.pid} ${row.parent} ${row.group} ${row.state} ${row.started} ${row.uid} ${row.command}`).join('\n'),
    sample: { pid: helperPid, phase, started_ms: performance.now(), duration_ms: 0, reaped: true, exit_code: 0, signal: null } };
}

async function pairFixture(t, cleanup = false, symlink = false, historicalSingle = false) {
  const f = await enrollment(t, cleanup ? 'dual-cleanup' : 'normal');
  if (symlink) {
    f.owner.root = await fs.mkdtemp(join(await unsafeFixtureRoot(t), 'selected-root-'));
    await fs.symlink(await fs.realpath(join(process.cwd(), 'node_modules')), join(f.owner.root, 'node_modules'), 'dir');
  }
  f.canonicalWorker = await fs.realpath(join(f.owner.root, 'node_modules/playwright/lib/worker/workerProcessEntry.js'));
  f.rows.get(31450).command = `${process.execPath} ${f.canonicalWorker}`;
  if (historicalSingle) {
    // 57e2 same_census: browser52209 -> full worker52201 -> full headed52196.
    // Map PIDs, UID, paths to the native fixture; retain the observed births/states.
    for (const pid of [31454, 31450, 31446]) f.rows.get(pid).started = 'Thu Nov 26 19:44:22 2026';
    f.rows.get(31441).started = 'Thu Nov 26 19:44:11 2026';
    f.rows.get(31441).state = 'Ss'; f.rows.get(31446).state = 'Ss'; f.rows.get(31454).state = 'Ss';
    f.owner.candidate.phase.started_at = new Date(Date.parse(f.rows.get(31446).started)).toISOString();
  }
  if (cleanup) {
    for (const [name] of f.owner.candidate.members) {
      const target = join(f.owner.candidate.profile, name);
      await fs.symlink(`/synthetic/${name}`, target);
      const stat = await fs.lstat(target);
      f.owner.candidate.members.set(name, { path: target, dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode,
        type: 'symlink', literal: `/synthetic/${name}` });
    }
    const original = f.owner.endpointMetadata;
    f.owner.endpointMetadata = async () => ({ ...await original(), directory: join(f.runtime, 'removed-endpoint'), pins: [] });
  }
  await f.owner.verify(1);
  f.fullWorker = f.rows.get(31450).command;
  f.lastFresh = f.owner.lastFresh;
  f.rows.get(31454).command = '(Google Chrome)';
  f.rows.get(31450).command = '(node)';
  f.helperPid = 900000;
  return f;
}

test('7a49 dual exit binds the actual selected worker through a node_modules symlink', async t => {
  const f = await pairFixture(t, false, true);
  assert.notEqual(f.canonicalWorker, join(f.owner.root, 'node_modules/playwright/lib/worker/workerProcessEntry.js'));
  assert.equal(f.owner.receipt.worker_source.path, f.canonicalWorker);
  assert.equal(f.owner.receipt.worker_source.sha256, digest(await fs.readFile(f.canonicalWorker)));
  assert.equal(f.owner.receipt.worker_source.enrolled_match, true);
  await pendingPair(f);
  f.rows.delete(31454); f.rows.delete(31450);
  await watch(f, query => query);
  assert.equal(f.owner.state, 'cleanup-only');
  assert.equal(f.owner.receipt.placeholder_resolution.confirmations.length, 2);
});

async function watch(f, response) {
  f.owner.query = async (executable, args, phase, deadline) => {
    assert.equal(executable, '/bin/ps');
    const query = census(f.rows, ++f.helperPid, phase);
    return await response(query, deadline);
  };
  f.owner.pulse();
  await f.owner.watch;
}

async function pendingPair(f) {
  await watch(f, query => query);
  assert.equal(f.owner.state, 'exit-pending');
  assert.equal(f.owner.lease.revoked, true);
  assert.equal(f.owner.lastFresh, f.lastFresh);
}

for (const exit of ['absent', 'zombie']) test(`7a49 dual placeholders require both exits twice: ${exit}`, async t => {
  const f = await pairFixture(t);
  await pendingPair(f);
  assert.throws(() => f.owner.ownedBrowser(f.rows, f.owner.lease.browser), { code: 'CHROME_IDENTITY' });
  assert.equal(f.owner.receipt.placeholder_observation.exit_confirmed, false);
  assert.deepEqual(f.owner.exitPending.pair.map(pin => pin.pid), [31454, 31450]);
  assert.ok(f.owner.exitPending.pair.every(Object.isFrozen));
  assert.equal(JSON.stringify(f.owner.receipt.placeholder_observation).includes(f.fullWorker), false);
  for (const pid of [31454, 31450]) {
    if (exit === 'absent') f.rows.delete(pid); else f.rows.get(pid).state = 'Z';
  }
  const originalDeadline = f.owner.exitPending.observation.query_started_ms + 500;
  await watch(f, (query, deadline) => { assert.ok(deadline <= originalDeadline); return query; });
  assert.equal(f.owner.failure, undefined);
  assert.equal(f.owner.state, 'cleanup-only');
  assert.equal(f.owner.lastFresh, f.lastFresh);
  const resolution = f.owner.receipt.placeholder_resolution;
  assert.equal(resolution.exit_confirmed, true);
  assert.equal(resolution.confirmations.length, 2);
  assert.notEqual(resolution.confirmations[0].helper_pid, resolution.confirmations[1].helper_pid);
  assert.ok(resolution.confirmations[1].query_started_ms >= resolution.confirmations[0].query_completed_ms);
  for (const query of resolution.confirmations) assert.deepEqual(query.states, [
    { pid: 31454, state: exit }, { pid: 31450, state: exit },
  ]);
});

test('7a49 browser-only placeholder keeps the existing single exit observation', async t => {
  const f = await pairFixture(t);
  f.rows.get(31450).command = f.fullWorker;
  await pendingPair(f);
  assert.equal(f.owner.exitPending.pair, null);
  f.rows.delete(31454);
  await watch(f, query => query);
  assert.equal(f.owner.state, 'cleanup-only');
  assert.equal(f.owner.receipt.placeholder_resolution.kind, 'absent');
  assert.equal(f.owner.receipt.placeholder_exit_queries, undefined);
});

async function single57e2Fixture(t, cleanup = false) {
  const f = await pairFixture(t, cleanup, false, true);
  f.rows.get(31450).command = f.fullWorker;
  // Original last full=505304.219, first Ss=505403.223917 (48.441250ms),
  // second ?Es=505455.321417 (39.502ms), failure capture=505496.144833.
  f.firstStarted = performance.now() - 100;
  f.owner.lastFresh = f.lastFresh = { ...f.lastFresh, started_ms: f.firstStarted - 99.004917 };
  await watch(f, query => ({ ...query, sample: { ...query.sample, started_ms: f.firstStarted, duration_ms: 48.44125 } }));
  assert.equal(f.owner.state, 'exit-pending');
  assert.equal(f.owner.exitPending.pair, null);
  assert.ok(f.owner.exitPending.single);
  f.pending = f.owner.exitPending;
  f.rows.get(31454).state = '?Es';
  f.second = query => ({ ...query, sample: { ...query.sample, started_ms: f.firstStarted + 52.0975, duration_ms: 39.502 } });
  return f;
}

for (const exit of ['absent', 'zombie']) test(`57e2 Ss to ?Es permits one immediate original-deadline census: ${exit}`, async t => {
  const f = await single57e2Fixture(t);
  let count = 0;
  await watch(f, (query, deadline) => {
    assert.equal(deadline, f.firstStarted + 500);
    assert.equal(f.owner.state, 'exit-pending');
    assert.equal(f.owner.lease.revoked, true);
    assert.equal(f.owner.receipt.placeholder_resolution, undefined);
    if (++count === 1) { assert.equal(query.sample.phase, 'lease-watch'); return f.second(query); }
    assert.equal(query.sample.phase, 'single-exit-confirm');
    if (exit === 'absent') f.rows.delete(31454); else f.rows.get(31454).state = 'Z';
    return census(f.rows, query.sample.pid, query.sample.phase);
  });
  assert.equal(count, 2);
  assert.equal(f.owner.state, 'cleanup-only');
  assert.equal(f.owner.receipt.placeholder_resolution.kind, exit);
  assert.equal(f.owner.exitPending.deadline_ms, f.firstStarted + 500);
  assert.equal(f.owner.lastFresh, f.lastFresh);
  assert.equal(f.owner.exitPending.singleConfirmed, true);
});

const single57e2Changes = {
  'persistent Ss': f => { f.rows.get(31454).state = 'Ss'; },
  'full browser returns': f => { f.rows.get(31454).command = f.owner.lease.browser.command; },
  'other placeholder': f => { f.rows.get(31454).command = '(Chromium)'; },
  'other state': f => { f.rows.get(31454).state = '?E'; },
  'worker placeholder': f => { f.rows.get(31450).command = '(node)'; },
  'headed placeholder': f => { f.rows.get(31446).command = '(node)'; },
  'launcher birth': f => { f.rows.get(31441).started += ' changed'; },
  'source pin': f => { f.owner.lease.worker = { ...f.owner.lease.worker, source: { ...f.owner.lease.worker.source, sha256: '0'.repeat(64) } }; },
  'profile pin': f => { f.owner.candidate.profileIdentity = { ...f.owner.candidate.profileIdentity, ino: 0 }; },
  'profile path': f => { f.owner.candidate.profile += '-changed'; },
  'kernel pin': f => { f.owner.lease.kernel.fd = '8'; },
  'chain pin': f => { f.owner.lease.browser.owned_chain.reverse(); },
  'lease replacement': f => { f.owner.lease = { ...f.owner.lease }; },
  'candidate replacement': f => { f.owner.candidate = { ...f.owner.candidate }; },
  'launcher replacement': f => { f.owner.launcher = { ...f.owner.launcher }; },
  'generation': f => { f.owner.generation++; },
  'cancelled': f => { f.owner.cancel('57e2 fixture cancellation'); },
  'expired': f => { f.pending.started_ms = performance.now() - 501; },
};
for (const state of ['S', '?Es', 'Ss+']) test(`57e2 first ${state} cannot seed the Ss transition exception`, async t => {
  const f = await pairFixture(t, false, false, true);
  f.rows.get(31450).command = f.fullWorker;
  f.rows.get(31454).state = state;
  await pendingPair(f);
  assert.equal(f.owner.exitPending.single, undefined);
  f.rows.get(31454).state = '?Es';
  let count = 0;
  await watch(f, query => { count++; return query; });
  assert.equal(count, 1);
  assert.equal(f.owner.failure.code, 'CHROME_IDENTITY');
});
for (const pid of [31454, 31450, 31446]) for (const key of ['parent', 'group', 'uid', 'started', 'command']) {
  single57e2Changes[`${pid} ${key}`] = f => { const row = f.rows.get(pid); row[key] = typeof row[key] === 'number' ? row[key] + 1 : row[key] + ' changed'; };
}
for (const [name, change] of Object.entries(single57e2Changes)) test(`57e2 transition rejects ${name} without a fresh retry`, async t => {
  const f = await single57e2Fixture(t);
  let count = 0;
  await watch(f, query => { count++; change(f); return f.second(census(f.rows, query.sample.pid, query.sample.phase)); });
  assert.equal(count, 1);
  assert.equal(f.pending.singleConfirmed, undefined);
  assert.equal(f.owner.receipt.placeholder_resolution, undefined);
  assert.equal(f.owner.lastFresh, f.lastFresh);
  assert.equal(f.owner.lease.revoked, true);
  assert.ok(f.owner.failure || f.owner.generation !== f.pending.generation || f.owner.candidate !== f.pending.candidate || f.owner.lease !== f.pending.lease);
});

for (const phase of ['transition', 'confirmation']) for (const mode of ['reused-helper', 'first-helper', 'overlap', 'not-subsequent', 'unreaped', 'failed', 'signalled', 'error', 'future', 'malformed', 'query-failed', 'expired'])
  test(`57e2 ${phase} rejects ${mode}`, async t => {
    const f = await single57e2Fixture(t);
    let count = 0, second;
    await watch(f, query => {
      count++;
      const transition = count === 1;
      if (transition) { query = f.second(query); second = query; }
      else { f.rows.delete(31454); query = census(f.rows, query.sample.pid, query.sample.phase); }
      if (transition !== (phase === 'transition')) return query;
      if (mode === 'query-failed') throw new Error('57e2 synthetic query failure');
      if (mode === 'malformed') return { ...query, stdout: 'malformed' };
      if (mode === 'expired') f.pending.deadline_ms = performance.now() - 1;
      const previous = transition ? f.pending.observation : { helper_pid: second.sample.pid, query_started_ms: second.sample.started_ms,
        query_completed_ms: second.sample.started_ms + second.sample.duration_ms };
      if (mode === 'reused-helper') query.sample.pid = previous.helper_pid;
      if (mode === 'first-helper') query.sample.pid = f.pending.observation.helper_pid;
      if (mode === 'overlap') query.sample.started_ms = previous.query_completed_ms - 1;
      if (mode === 'not-subsequent') query.sample.started_ms = previous.query_started_ms;
      if (mode === 'unreaped') query.sample.reaped = false;
      if (mode === 'failed') query.sample.exit_code = 1;
      if (mode === 'signalled') query.sample.signal = 'SIGKILL';
      if (mode === 'error') query.sample.error = 'HELPER_CANCELLED';
      if (mode === 'future') query.sample.started_ms = performance.now() + 100;
      return query;
    });
    assert.equal(count, phase === 'transition' ? 1 : 2);
    assert.ok(f.owner.failure);
    assert.equal(f.pending.singleConfirmed, undefined);
    assert.equal(f.owner.receipt.placeholder_resolution, undefined);
    assert.equal(f.owner.lastFresh, f.lastFresh);
  });

for (const mode of ['?Es', 'Ss', 'full-return', 'reused-pid', 'wrong-zombie']) test(`57e2 immediate confirmation rejects ${mode} with no further pending`, async t => {
  const f = await single57e2Fixture(t);
  let count = 0;
  await watch(f, query => {
    if (++count === 1) return f.second(query);
    const browser = f.rows.get(31454);
    if (mode === 'Ss') browser.state = 'Ss';
    if (mode === 'full-return') browser.command = f.owner.lease.browser.command;
    if (mode === 'reused-pid' || mode === 'wrong-zombie') browser.started += ' changed';
    if (mode === 'wrong-zombie') browser.state = 'Z';
    return census(f.rows, query.sample.pid, query.sample.phase);
  });
  assert.equal(count, 2);
  assert.equal(f.owner.state, 'failed');
  assert.equal(f.pending.singleConfirmed, undefined);
  assert.equal(f.owner.receipt.placeholder_resolution, undefined);
  f.owner.pulse();
  assert.equal(count, 2);
});

for (const phase of ['transition', 'confirmation']) for (const mode of ['cancelled', 'generation', 'lease', 'candidate'])
  test(`57e2 interrupted ${phase} cannot shortcut final cleanup: ${mode}`, async t => {
    const f = await single57e2Fixture(t, true);
    await cleanupProof(f);
    let count = 0, release, entered;
    const blocked = new Promise(resolve => { entered = resolve; });
    f.owner.query = async (executable, args, queryPhase) => {
      const query = census(f.rows, ++f.helperPid, queryPhase);
      if (++count === (phase === 'transition' ? 1 : 2)) { entered(); await new Promise(resolve => { release = resolve; }); }
      return count === 1 ? f.second(query) : query;
    };
    f.owner.pulse();
    const watching = f.owner.watch;
    await blocked;
    if (mode === 'cancelled') f.owner.cancel('57e2 stopWatch equivalent');
    if (mode === 'generation') f.owner.generation++;
    if (mode === 'lease') f.owner.lease = { ...f.owner.lease };
    if (mode === 'candidate') f.owner.candidate = { ...f.owner.candidate };
    f.rows.clear();
    const cleaning = f.owner.cleanup(performance.now() + 2000);
    release();
    await watching;
    assert.equal(await cleaning, false);
    assert.equal(f.owner.receipt.cleanup.reason, 'SINGLE_EXIT_UNCONFIRMED');
    assert.equal(f.pending.singleConfirmed, undefined);
    assert.equal(f.owner.receipt.placeholder_resolution, undefined);
    assert.equal((await fs.lstat(join(f.owner.candidate.profile, 'SingletonSocket'))).isSymbolicLink(), true);
    assert.equal(count, phase === 'transition' ? 1 : 2);
  });

const admissionChanges = {
  'worker birth': f => { f.rows.get(31450).started = 'Sat Nov 21 17:00:01 2026'; },
  'worker uid': f => { f.rows.get(31450).uid++; },
  'worker group': f => { f.rows.get(31450).group++; },
  'worker parent': f => { f.rows.get(31450).parent = 31441; },
  'worker foreign command': f => { f.rows.get(31450).command = '(other)'; },
  'non-worker original command': f => { f.owner.lease.browser.owned_chain_observations[1].command_sha256 = digest(`${process.execPath} /unrelated.js`); },
  'missing original worker pin': f => { f.owner.lease.browser.owned_chain_observations.splice(1, 1); },
  'headed placeholder': f => { f.rows.get(31446).command = '(node)'; },
  'launcher placeholder': f => { f.rows.get(31441).command = '(node)'; },
  'headed birth': f => { f.rows.get(31446).started = 'Sat Nov 21 17:00:01 2026'; },
  'missing worker': f => { f.rows.delete(31450); },
  'extra ancestor': f => { f.rows.set(31451, { ...f.rows.get(31450), pid: 31451 }); f.rows.get(31454).parent = 31451; },
  'stale full lease': f => { f.owner.lastFresh = { started_ms: performance.now() - 501 }; },
  'changed profile': f => { f.owner.candidate.profileIdentity = { ...f.owner.candidate.profileIdentity, ino: 0 }; },
  'changed kernel owner': f => { f.owner.lease.kernel.pid++; },
};
for (const [name, change] of Object.entries(admissionChanges)) test(`7a49 dual placeholder admission rejects ${name}`, async t => {
  const f = await pairFixture(t);
  change(f);
  assert.equal(f.owner.placeholderExit(f.rows, census(f.rows, ++f.helperPid), 1), false);
  assert.equal(f.owner.state, 'enrolled');
  assert.equal(f.owner.lease.revoked, undefined);
  assert.equal(f.owner.exitPending, undefined);
});

const confirmationChanges = {
  'live worker': (f, query) => { f.rows.set(31450, { ...f.worker }); return census(f.rows, query.sample.pid, query.sample.phase); },
  'live browser': (f, query) => { f.rows.set(31454, { ...f.browser }); return census(f.rows, query.sample.pid, query.sample.phase); },
  'worker command recovers': (f, query) => { f.rows.set(31450, { ...f.worker, command: f.fullWorker }); return census(f.rows, query.sample.pid, query.sample.phase); },
  'zombie birth changed': (f, query) => { f.rows.set(31450, { ...f.worker, state: 'Z', started: 'Sat Nov 21 17:00:01 2026' }); return census(f.rows, query.sample.pid, query.sample.phase); },
  'zombie uid changed': (f, query) => { f.rows.set(31450, { ...f.worker, state: 'Z', uid: uid + 1 }); return census(f.rows, query.sample.pid, query.sample.phase); },
  'zombie group changed': (f, query) => { f.rows.set(31450, { ...f.worker, state: 'Z', group: 1 }); return census(f.rows, query.sample.pid, query.sample.phase); },
  'zombie parent changed': (f, query) => { f.rows.set(31450, { ...f.worker, state: 'Z', parent: 1 }); return census(f.rows, query.sample.pid, query.sample.phase); },
  'malformed census': (f, query) => ({ ...query, stdout: 'malformed' }),
  'helper query failure': () => { throw new Error('fixture OS query failed'); },
  'unreaped helper': (f, query) => ({ ...query, sample: { ...query.sample, reaped: false } }),
  'stale query': (f, query) => ({ ...query, sample: { ...query.sample, started_ms: query.sample.started_ms - 501 } }),
};
for (const [name, change] of Object.entries(confirmationChanges)) test(`7a49 dual exit rejects ${name}`, async t => {
  const f = await pairFixture(t);
  await pendingPair(f);
  f.worker = { ...f.rows.get(31450) }; f.browser = { ...f.rows.get(31454) };
  f.rows.delete(31454); f.rows.delete(31450);
  await watch(f, query => change(f, query));
  assert.equal(f.owner.state, 'failed');
  assert.equal(f.owner.lease.revoked, true);
  assert.equal(f.owner.lastFresh, f.lastFresh);
  assert.equal(f.owner.exitPending.confirmed, undefined);
  assert.equal(f.owner.receipt.placeholder_resolution, undefined);
});

for (const mode of ['reappears', 'reused-helper', 'cancelled', 'generation', 'lease', 'candidate', 'expired', 'malformed', 'query-failed'])
  test(`7a49 second independent exit confirmation rejects ${mode}`, async t => {
    const f = await pairFixture(t);
    await pendingPair(f);
    const worker = { ...f.rows.get(31450) };
    f.rows.delete(31454); f.rows.delete(31450);
    let first;
    await watch(f, query => {
      if (!first) { first = query; return query; }
      if (mode === 'reappears') { f.rows.set(worker.pid, worker); return census(f.rows, query.sample.pid, query.sample.phase); }
      if (mode === 'reused-helper') return { ...query, sample: { ...query.sample, pid: first.sample.pid } };
      if (mode === 'cancelled') f.owner.cancel('fixture cancellation');
      if (mode === 'generation') f.owner.generation++;
      if (mode === 'lease') f.owner.lease = { ...f.owner.lease };
      if (mode === 'candidate') f.owner.candidate = { ...f.owner.candidate };
      if (mode === 'expired') f.owner.exitPending.started_ms = performance.now() - 501;
      if (mode === 'malformed') return { ...query, stdout: 'malformed' };
      if (mode === 'query-failed') throw new Error('fixture second OS query failed');
      return query;
    });
    assert.equal(f.owner.exitPending.confirmed, undefined);
    assert.equal(f.owner.receipt.placeholder_resolution, undefined);
    assert.equal(f.owner.receipt.placeholder_exit_queries.length, 1);
    assert.equal(f.owner.lastFresh, f.lastFresh);
  });

for (const pid of [31454, 31450]) test(`7a49 absence then identical-birth zombie rejects reappearing PID ${pid}`, async t => {
  const f = await pairFixture(t);
  await pendingPair(f);
  const original = { ...f.rows.get(pid) };
  f.rows.delete(31454); f.rows.delete(31450);
  let first = true;
  await watch(f, query => {
    if (first) { first = false; return query; }
    f.rows.set(pid, { ...original, state: 'Z' });
    return census(f.rows, query.sample.pid, query.sample.phase);
  });
  assert.equal(f.owner.failure.code, 'PAIR_EXIT_REAPPEARED');
  assert.equal(f.owner.exitPending.confirmed, undefined);
  assert.equal(f.owner.receipt.placeholder_resolution, undefined);
});

for (const phase of ['first', 'second']) test(`7a49 watch rejects expiry in the ${phase} OS exit confirmation`, async t => {
  const f = await pairFixture(t);
  await pendingPair(f);
  f.rows.delete(31454); f.rows.delete(31450);
  let count = 0;
  await watch(f, query => {
    if (++count === (phase === 'first' ? 1 : 2)) f.owner.exitPending.started_ms = performance.now() - 501;
    return query;
  });
  assert.equal(f.owner.failure.code, 'LEASE_STALE');
  assert.equal(f.owner.exitPending.confirmed, undefined);
  assert.equal(f.owner.receipt.placeholder_resolution, undefined);
});

async function cleanupProof(f) {
  const runtimeRoot = dirname(f.owner.candidate.profile);
  const stopped = [31446, 31454, 31450].map(pid => ({ pid, owned: true, terminated: true }));
  const proof = { storage_run_id: f.owner.runId, storage_root: f.owner.directory, evidence_root: f.evidence,
    launcher_pid: 31441, runtime_root: runtimeRoot, complete: true, processes_complete: true, runtime_cleanup_delegated: true, stopped };
  for (const [name, value] of Object.entries({ 'cleanup.json': proof,
    'descendants.json': { complete: true, owner_pid: 31441, storage_run_id: f.owner.runId, evidence_root: f.evidence, stopped },
    'processes.json': [{ pid: 31446 }], 'resources.json': { storage_run_id: f.owner.runId, runtime: runtimeRoot },
    '.qa-owner.json': { pid: 31441, token: '11111111-1111-4111-8111-111111111111' } }))
    await fs.writeFile(join(f.evidence, name), JSON.stringify(value), { flag: 'wx', mode: 0o600 });
}

for (const mode of ['both-absent', 'worker-present', 'worker-reappears', 'cancelled', 'generation', 'lease', 'candidate',
  'expired-first', 'expired-second', 'stale-first', 'stale-second', 'missing-worker-coverage', 'missing-browser-coverage', 'unauthenticated-proof'])
  test(`7a49 final cleanup preserves dual exit gate: ${mode}`, async t => {
    const f = await pairFixture(t, true);
    await pendingPair(f);
    await cleanupProof(f);
    const originalDeadline = f.owner.exitPending.observation.query_started_ms + 500;
    const worker = { ...f.rows.get(31450) };
    f.rows.clear();
    if (mode === 'worker-present') f.rows.set(worker.pid, worker);
    if (mode === 'unauthenticated-proof') {
      const proof = JSON.parse(await fs.readFile(join(f.evidence, 'cleanup.json'), 'utf8'));
      await fs.writeFile(join(f.evidence, 'cleanup.json'), JSON.stringify({ ...proof, storage_run_id: 'wrong' }));
    }
    if (mode === 'missing-worker-coverage' || mode === 'missing-browser-coverage') {
      const missing = mode === 'missing-worker-coverage' ? 31450 : 31454;
      for (const name of ['cleanup.json', 'descendants.json']) {
        const proof = JSON.parse(await fs.readFile(join(f.evidence, name), 'utf8'));
        await fs.writeFile(join(f.evidence, name), JSON.stringify({ ...proof, stopped: proof.stopped.filter(row => row.pid !== missing) }));
      }
    }
    let queries = 0;
    f.owner.query = async (executable, args, phase, deadline) => {
      assert.ok(deadline <= originalDeadline);
      queries++;
      if (queries === 2 && mode === 'worker-reappears') f.rows.set(worker.pid, worker);
      if (queries === 2 && mode === 'cancelled') f.owner.cancel('fixture cleanup cancellation');
      if (queries === 2 && mode === 'generation') f.owner.generation++;
      if (queries === 2 && mode === 'lease') f.owner.lease = { ...f.owner.lease };
      if (queries === 2 && mode === 'candidate') f.owner.candidate = { ...f.owner.candidate };
      if (queries === 1 && mode === 'expired-first' || queries === 2 && mode === 'expired-second') f.owner.exitPending.started_ms = performance.now() - 501;
      const query = census(f.rows, ++f.helperPid, phase);
      if (queries === 1 && mode === 'stale-first' || queries === 2 && mode === 'stale-second') query.sample.started_ms -= 501;
      return query;
    };
    const target = join(f.owner.candidate.profile, 'SingletonSocket');
    assert.equal(await f.owner.cleanup(performance.now() + 2000), mode === 'both-absent');
    if (mode === 'both-absent') {
      await assert.rejects(fs.lstat(target), { code: 'ENOENT' });
      assert.equal(f.owner.receipt.placeholder_resolution.confirmations.length, 2);
      assert.equal(f.owner.generation, f.owner.exitPending.generation + 1);
    } else {
      assert.equal((await fs.lstat(target)).isSymbolicLink(), true);
      assert.equal(f.owner.receipt.cleanup.complete, false);
      assert.equal(f.owner.receipt.placeholder_resolution, undefined);
      if (mode.startsWith('missing-')) assert.equal(f.owner.receipt.cleanup.reason, 'RUNNER_PAIR_COVERAGE');
    }
  });
