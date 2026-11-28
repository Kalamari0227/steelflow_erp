import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { join, resolve, dirname, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { enrolledChrome, canAcquireChrome } from './chrome-exit.mjs';

const root = resolve(import.meta.dirname, '../..');
const command = '/usr/bin/profiles status -type enrollment';
const browserPath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const uid = process.getuid(), anchorPid = 1073741100, workerPid = anchorPid + 1, chromePid = 67622, profilesPid = 67625;
const digest = value => createHash('sha256').update(value).digest('hex');
const historyRoot = process.env.STEELFLOW_PROFILES_HISTORY_ROOT;
const inputKind = historyRoot ? 'explicit-local-history-replay' : 'portable-synthetic';
const syntheticProfile = '/synthetic/qa-fixture/playwright_chromiumdev_profile-fixture';
const syntheticExpected = { pid: profilesPid, parent: chromePid, group: chromePid, uid, started: 'Wed Nov 18 23:53:50 2026', command };
const syntheticMismatch = { entries: [{ expected: { ...syntheticExpected, identity_sha256: digest(`${chromePid} ${syntheticExpected.started} ${command}`) }, actual: { command_sha256: digest('(profiles)') } },
  { pid: chromePid, expected: { command: `${browserPath} --user-data-dir=${syntheticProfile} --remote-debugging-pipe --no-startup-window` } }] };
const syntheticIpc = { lease: null, state: 'failed', candidate: { profile: syntheticProfile }, failures: [{ code: 'KERNEL_BINDING', message: 'synthetic unverified endpoint' }] };
const history = historyRoot && join(historyRoot, '.artifacts/runs/52f5aea5-b15c-4223-aeae-7203818b3286/evidence');
const historicMismatchBytes = history ? await fs.readFile(join(history, 'task7-first-ladle-lf/first-ladle-lf/identity-mismatch-first.json')) : Buffer.from(JSON.stringify(syntheticMismatch));
const historicIpcBytes = history ? await fs.readFile(join(history, 'owned-chrome-ipc.json')) : Buffer.from(JSON.stringify(syntheticIpc));
const historicMismatch = JSON.parse(historicMismatchBytes), historicIpc = JSON.parse(historicIpcBytes);
const row = (pid, parent, group, command, fields = {}) => {
  const value = { pid, parent, group, command, uid, started: 'Wed Nov 18 23:53:50 2026', state: 'S', ...fields };
  return { ...value, identity: `${value.group} ${value.started} ${value.command}` };
};
const changed = (value, fields) => row(value.pid, value.parent, value.group, value.command, { ...value, ...fields });
const naturalHistory = new Map();
if (process.env.STEELFLOW_HELPER_EXIT_INPUT_ROOT) for (const name of ['f0a9', '9e33']) {
  const observation = JSON.parse(await fs.readFile(join(process.env.STEELFLOW_HELPER_EXIT_INPUT_ROOT, name + '-original-observations.json')));
  let path = Object.keys(observation.source_sha256).find(path => path.endsWith('/owned-chrome-ipc.json'));
  let bytes;
  try { bytes = await fs.readFile(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; path = path.replace('/original-evidence/', '/verified-restore/'); bytes = await fs.readFile(path); }
  assert.equal(digest(bytes), observation.source_sha256[Object.keys(observation.source_sha256).find(path => path.endsWith('/owned-chrome-ipc.json'))]);
  naturalHistory.set(name, { observation, ipc: JSON.parse(bytes) });
}

async function fixture(t, options = {}) {
  assert.ok(process.env.TMPDIR?.includes('/.artifacts/runs/'));
  const directory = await fs.mkdtemp(join(process.env.TMPDIR, 'qa-'));
  const allocated = dirname(process.env.TMPDIR), allocatedEvidence = join(allocated, 'evidence');
  const managedRoot = resolve(allocated, '../../..');
  const evidence = await fs.mkdtemp(join(allocatedEvidence, 'profiles-fixture-'));
  const profile = await fs.mkdtemp(join(directory, 'playwright_chromiumdev_profile-'));
  const source = await fs.readFile(options.runtimeSource ?? join(root, 'tools/qa/runtime.mjs'), 'utf8');
  const exposed = source
    .replace("export const workspace = resolve(import.meta.dirname, '../..');", `export const workspace = ${JSON.stringify(managedRoot)};`)
    .replace('monitor.unref();', 'clearInterval(monitor);')
    .replace('const profilesExits =', 'let testBinary; const profilesExits =')
    .replace('pin: recorderFilePin, nativePin:', 'pin: path => { const pin = recorderFilePin(path); return testBinary ? testBinary(pin) : pin; }, nativePin:')
    .replace('const resources = [],', 'let testCensus; const resources = [],')
    .replace('function readCensus(phase, cap) {', 'function readCensus(phase, cap) { return testCensus(phase);')
    .replace('process.kill(target, signal);', '(inspection.test_signals ??= []).push({ target, signal });')
    .replace('return { start, execute, cleanup, signal:', 'return { profilesTest: { observe(...args) { try { return observe(...args); } catch (reason) { normalFailure(reason); throw reason; } }, freshSignals, identities, resources, inspection, helpers: helperIdentities, setProfile(fn) { const original = profilesExits.profileBoundary.bind(profilesExits); profilesExits.profileBoundary = (...args) => fn(original(...args)); }, setBinary(fn) { testBinary = fn; }, setCensus(fn) { testCensus = fn; }, register(pid, args) { const pin = nativeExecutablePin(process.execPath); resources.push({ pid, command: process.execPath, args, child: { exitCode: null, signalCode: null }, native_executable_pin: pin, native_executable_after_spawn: pin }); } }, start, execute, cleanup, signal:');
  assert.notEqual(exposed, source);
  await fs.writeFile(join(directory, 'runtime.mjs'), exposed);
  for (const name of ['ownership.mjs', 'chrome-exit.mjs', 'profiles-exit.mjs']) {
    try { await fs.copyFile(name === 'chrome-exit.mjs' && options.exitSource || join(root, 'tools/qa', name), join(directory, name)); }
    catch (error) { if (error.code !== 'ENOENT' || name !== 'profiles-exit.mjs') throw error; }
  }
  const { processOwner } = await import(pathToFileURL(join(directory, 'runtime.mjs')).href);
  const actualMarker = JSON.parse(await fs.readFile(join(allocated, 'storage-run.json'), 'utf8'));
  const storage = { id: basename(allocated), directory: allocated, runtime: process.env.TMPDIR, evidence: allocatedEvidence, ownerPid: actualMarker.ownerPid,
    ipcCleanupDelegated: true, marker: { ...actualMarker, category: 'manual', ipcCleanupDelegation: 'owned-chrome-r7', command: [process.execPath, 'tools/qa/run.mjs', 'browser'] } };
  const env = { ...process.env, STEELFLOW_QA_MANAGED: '1', STEELFLOW_EVIDENCE_DIR: evidence, STEELFLOW_E2E_RUN_DIR: directory };
  const owner = processOwner(evidence, env, storage);
  const cli = join(managedRoot, 'node_modules/@playwright/test/cli.js'), node = await fs.realpath(process.execPath);
  const anchorArgs = [cli, 'test', 'synthetic.spec.ts', '--headed', '--workers=1'];
  const naturalBrowser = options.naturalHistory?.ipc.browser_enrollment_observation;
  const anchorId = naturalBrowser?.owned_chain[2] ?? (options.guard3e89Topology ? 91948 : options.c57Topology ? 70020 : options.ffeTopology ? 42632 : anchorPid),
    workerId = naturalBrowser?.owned_chain[1] ?? (options.guard3e89Topology ? 91964 : options.c57Topology ? 70024 : options.ffeTopology ? 42635 : workerPid),
    browserId = naturalBrowser?.pid ?? (options.guard3e89Topology ? 91968 : options.c57Topology ? 70031 : options.ffeTopology ? 42639 : chromePid);
  const anchor = row(anchorId, process.pid, anchorId, [process.execPath, ...anchorArgs].join(' '), naturalBrowser ? { started: naturalBrowser.owned_chain_observations[2].started } : options.ffeTopology ? { started: 'Fri Nov 20 18:42:38 2026' } : {});
  const worker = row(workerId, anchor.pid, anchor.group, options.workerCommand ?? `${node} ${await fs.realpath(join(root, 'node_modules/playwright/lib/worker/workerProcessEntry.js'))}`, naturalBrowser ? { started: naturalBrowser.owned_chain_observations[1].started } : options.ffeTopology ? { started: 'Fri Nov 20 18:42:39 2026' } : {});
  const historicalChrome = historicMismatch.entries.find(entry => entry.pid === chromePid).expected;
  const chromeCommand = naturalBrowser ? naturalBrowser.command.replace(options.naturalHistory.ipc.candidate.profile, profile) : historicalChrome.command.replace(historicIpc.candidate.profile, profile);
  const chrome = row(browserId, worker.pid, options.inheritedGroup ? anchor.group : browserId, chromeCommand, naturalBrowser ? { started: naturalBrowser.started, state: naturalBrowser.state } : options.ffeTopology ? { started: 'Fri Nov 20 18:42:39 2026' } : {});
  const profiles = row(profilesPid, chrome.pid, chrome.group, command, { state: 'R' });
  const browser = { ...chrome, command_sha256: digest(chrome.command), owned_chain: [chrome.pid, worker.pid, anchor.pid] };
  browser.owned_chain_observations = [chrome, worker, anchor].map(value => ({ pid: value.pid, parent: value.parent, group: value.group, uid: value.uid,
    started: value.started, command_sha256: digest(value.command) }));
  const stat = await fs.stat(profile);
  const ipc = { run_id: storage.id, state: 'enrolled', candidate: { pid: chrome.pid, profile }, browser_enrollment_observation: browser,
    lease: { revoked: false, enrolled_at: '2026-11-18T14:00:00Z', browser, kernel: { pid: chrome.pid, type: 'unix', endpoint: '/synthetic/socket' }, profile: { type: 'directory', dev: stat.dev, ino: stat.ino, uid: stat.uid } },
    endpoint_observation: { verification: 'kernel_bound', acceptedKernelNames: ['/synthetic/socket'] } };
  const normalIpc = structuredClone(ipc), links = [];
  if (options.startup) { ipc.lease = historicIpc.lease; ipc.state = 'pending'; delete ipc.browser_enrollment_observation; }
  const ipcPath = join(allocatedEvidence, 'owned-chrome-ipc.json');
  await fs.writeFile(ipcPath, JSON.stringify(ipc));
  owner.profilesTest.register(anchor.pid, anchorArgs);
  const ownerRow = row(process.pid, process.ppid, process.pid, `${node} synthetic-owner`);
  let id = 0, cleanupRows = [ownerRow];
  const query = (phase, fields = {}) => {
    const now = performance.now(), lifecycle = { count: 1, truncated: false, children: [{ pid: anchor.pid }] };
    if ((options.guard3e89Topology || options.selectedExitQueries) && Number.isSafeInteger(fields.id)) id = fields.id - 1;
    return { id: ++id, phase, started_at: new Date().toISOString(), closed_at: new Date().toISOString(), started_monotonic_ms: now - 0.001,
      closed_monotonic_ms: now, duration_ms: 0.001, status: 0, signal: null, errno: null, reaped: true, parse_result: 'parsed', lifecycle_begin: lifecycle, lifecycle_close: lifecycle, ...fields };
  };
  const observe = (value = profiles, options = {}) => owner.profilesTest.observe([
    ownerRow, options.anchor ?? anchor, ...(options.worker === null ? [] : [options.worker ?? worker]),
    ...(options.chrome === null ? [] : [options.chrome ?? chrome]), ...(value ? [value] : []), ...(options.extra ?? [])], query(options.phase ?? 'monitor', options.query), options.phase ?? 'monitor');
  owner.profilesTest.setCensus(phase => Promise.resolve({ rows: cleanupRows, query: query(phase) }));
  t.after(async () => {
    for (const path of links) { assert.equal((await fs.lstat(path)).isSymbolicLink(), true); await fs.unlink(path); }
    await owner.cleanup();
    const receipts = join(dirname(process.env.TMPDIR), 'evidence/profiles-regressions');
    await fs.mkdir(receipts, { recursive: true });
    await fs.writeFile(join(receipts, basename(directory) + '.json'), JSON.stringify({ name: t.name, synthetic_census: true, signals_intercepted: true,
      system_profiles_executed: false, input_kind: inputKind, raw_null_lease: historicIpc.lease,
      historical_ipc_sha256: history ? digest(historicIpcBytes) : null, historical_mismatch_sha256: history ? digest(historicMismatchBytes) : null,
      synthetic_owned_directories_and_parent_chain: true, failure: owner.failure?.code ?? null, cleanup_verified: owner.cleanupVerified, inspection: owner.profilesTest.inspection }, null, 2));
  });
  return { owner, observe, query, profiles, chrome, worker, anchor, ipc, normalIpc, ipcPath, env, storage, profile, directory, links };
}

for (const mode of ['absent', 'zombie', 'persistent', 'live', 'pid', 'uid', 'birth', 'parent', 'group', 'parent-placeholder', 'parent-uid', 'parent-birth', 'native', 'metadata', 'stale', 'same-query', 'overlap', 'unreaped', 'errno', 'status', 'phase', 'late', 'reappeared-live', 'reappeared-zombie']) {
  test(`3e89 RuntimeOwner selected/family 4937-4938-4939 ${mode}`, async t => {
    const f = await fixture(t, { guard3e89Topology: true, runtimeSource: process.env.STEELFLOW_GUARD_RUNTIME_SOURCE });
    const helper = f.owner.profilesTest.helpers.find(value => value.role === 'renderer');
    assert.ok(helper, 'actual selected Chrome renderer metadata must be available');
    let clock = 1000;
    t.mock.method(performance, 'now', () => (clock += 0.01));
    const originals = [91984, 91986, 91987].map((pid, index) => row(pid, f.chrome.pid, f.chrome.group,
      helper.prefix + ` --renderer-client-id=${index + 6}`, { started: 'Sat Nov 21 01:17:32 2026' }));
    f.observe(null, { extra: originals, query: { id: 4935 } }); clock = 1010;
    f.observe(null, { extra: originals, query: { id: 4936 } }); clock = 1100;
    const displays = originals.map((original, index) => changed(original, { command: helper.display, state: index === 2 ? 'R' : 'S' }));
    const pending = f.observe(null, { extra: displays, query: { id: 4937 } });
    assert.equal(f.owner.failure, undefined);
    assert.deepEqual([...pending.pendingExitPids].sort(), [91984, 91986, 91987]);
    f.owner.profilesTest.freshSignals(pending, 'SIGTERM', '3e89-selected-pending');
    clock = 1200;
    const waiting = f.observe(null, { chrome: changed(f.chrome, { command: '(Google Chrome)' }),
      worker: changed(f.worker, { command: '(node)' }), extra: displays, query: { id: 4938 } });
    assert.equal(f.owner.failure, undefined, 'family first census must preserve selected pending across parent placeholders');
    assert.deepEqual([...waiting.pendingExitPids].sort(), [91984, 91986, 91987]);
    f.owner.profilesTest.freshSignals(waiting, 'SIGKILL', '3e89-family-pending');
    clock = mode === 'late' ? 1601 : 1300;
    const finalOptions = { chrome: null, extra: [], query: { id: 4939 } };
    if (mode === 'zombie') finalOptions.extra = displays.map(display => changed(display, { state: 'Z' }));
    if (mode === 'persistent') finalOptions.extra = displays;
    if (mode === 'live') finalOptions.extra = originals;
    if (['pid', 'uid', 'birth', 'parent', 'group'].includes(mode)) {
      const field = mode === 'birth' ? 'started' : mode;
      finalOptions.extra = [changed(displays[0], { state: mode === 'pid' ? 'S' : 'Z', [field]: field === 'started' ? 'recycled PID birth' : displays[0][field] + 1 })];
    }
    if (mode === 'parent-placeholder') finalOptions.chrome = changed(f.chrome, { command: '(Google Chrome)' });
    if (mode === 'parent-uid') finalOptions.chrome = changed(f.chrome, { uid: uid + 1 });
    if (mode === 'parent-birth') finalOptions.chrome = changed(f.chrome, { started: 'recycled parent birth' });
    if (mode === 'native') f.owner.profilesTest.resources[0].command = '/foreign/guard3e89-node';
    if (mode === 'metadata') helper.current = () => false;
    if (mode === 'stale') Object.assign(finalOptions.query, { started_monotonic_ms: 798, closed_monotonic_ms: 799 });
    if (mode === 'same-query') finalOptions.query.id = 4937;
    if (mode === 'overlap') finalOptions.query.started_monotonic_ms = 1100;
    if (mode === 'unreaped') finalOptions.query.reaped = false;
    if (mode === 'errno') finalOptions.query.errno = 'ETIMEDOUT';
    if (mode === 'status') finalOptions.query.status = 1;
    if (mode === 'phase') finalOptions.query.phase = 'cleanup-final';
    let ended = f.observe(null, finalOptions);
    if (mode === 'same-query') {
      assert.equal(f.owner.failure, undefined);
      assert.deepEqual([...ended.pendingExitPids].sort(), [91984, 91986, 91987], 'an insufficient query retains selected pending');
      f.owner.profilesTest.freshSignals(ended, 'SIGKILL', '3e89-insufficient-query');
      for (const group of [f.anchor.group, f.chrome.group, ...originals.map(original => original.pid)]) {
        assert.ok(ended.revokedGroups.has(group));
        assert.equal((f.owner.profilesTest.inspection.test_signals ?? []).some(signal => [group, -group].includes(signal.target)), false);
      }
      clock = 1400;
      ended = f.observe(null, { chrome: null, query: { id: 4940 } });
    }
    if (mode.startsWith('reappeared-')) {
      assert.equal(ended.pendingExitPids.size, 0);
      clock = 1400;
      ended = f.observe(null, { chrome: null, extra: [mode === 'reappeared-live' ? originals[0] : changed(displays[0], { state: 'Z' })], query: { id: 4940 } });
    }
    f.owner.profilesTest.freshSignals(ended, 'SIGKILL', '3e89-final');
    const inspection = f.owner.profilesTest.inspection;
    await f.owner.cleanup();
    for (const group of [f.anchor.group, f.chrome.group, ...originals.map(original => original.pid)]) {
      assert.ok(ended.revokedGroups.has(group), `signal suppression remains sticky for group ${group}`);
      assert.equal((inspection.test_signals ?? []).some(signal => [group, -group].includes(signal.target)), false);
    }
    if (['absent', 'zombie', 'same-query'].includes(mode)) {
      assert.equal(f.owner.failure, undefined);
      assert.equal(ended.pendingExitPids.size, 0, 'each selected pending must independently finish at4939');
      for (const original of originals) {
        assert.equal(ended.live.has(original.pid), false);
        assert.equal(ended.uncertain.has(original.pid), false);
        const confirmed = inspection.selected_exit_transitions.filter(value => value.pid === original.pid && value.kind === 'selected_exit_confirmed');
        assert.equal(confirmed.length, 1);
        assert.equal(confirmed[0].query_id, mode === 'same-query' ? 4940 : 4939);
        assert.equal(confirmed[0].decision.chain_valid, true);
        assert.equal(confirmed[0].decision.binary_current, true);
      }
    } else {
      assert.ok(f.owner.failure || ended.pendingExitPids.size || ended.uncertain.size, `${mode} must fail closed`);
    }
    if (['absent', 'zombie', 'same-query'].includes(mode)) assert.equal(f.owner.cleanupVerified, true);
    else assert.ok(f.owner.failure || !f.owner.cleanupVerified, 'RuntimeOwner must retain the negative case failure');
  });
}

for (const [name, startup, role, state, pid] of [['f0a9', false, 'base', 'U', 93645], ['9e33', true, 'alerts', '?E', 27086], ['startup-U', true, 'alerts', 'U', 27086]]) {
  for (const mode of ['absence', ...(naturalHistory.has(name) ? ['original-shape'] : []), 'repeated', 'persistent-then-absence', 'persistent', 'full-again', 'uid', 'birth', 'parent', 'group', 'display', 'new-pid', 'unknown', 'metadata', 'native', 'profile', 'parent-command', 'parent-missing', 'stale', 'overlap', 'failed', 'unreaped', 'expired-replay', 'reappearance', 'reused-confirmation']) {
    test(`natural helper ${name} ${mode} preserves sticky zero signal authority`, async t => {
      const history = mode === 'original-shape' ? naturalHistory.get(name) : null;
      const f = await fixture(t, { startup, naturalHistory: history, runtimeSource: process.env.STEELFLOW_HELPER_EXIT_RUNTIME_SOURCE, exitSource: process.env.STEELFLOW_HELPER_EXIT_TRACKER_SOURCE });
      const helper = f.owner.profilesTest.helpers.find(value => value.role === role);
      assert.ok(helper);
      let clock = 1000;
      t.mock.method(performance, 'now', () => (clock += 0.001));
      const subtype = startup ? 'mac_notifications.mojom.MacNotificationProvider' : 'on_device_model.mojom.OnDeviceModelService';
      const expected = history?.observation.mismatch.entries[0].expected;
      const original = row(pid, f.chrome.pid, f.chrome.group, expected ? expected.command.replace(history.ipc.candidate.profile, f.profile) : helper.prefix + ' --utility-sub-type=' + subtype
        + (startup ? ' --lang=ko --service-sandbox-type=none --no-sandbox --message-loop-type-ui' : ' --lang=ko --service-sandbox-type=on_device_model_execution --no-sandbox')
        + ' --user-data-dir=' + f.profile + ' --shared-files', { state: startup ? 'S' : 'R', started: startup ? 'Sun Nov 22 14:37:22 2026' : 'Sun Nov 22 13:37:48 2026' });
      f.observe(null, { extra: [original] }); clock = 1010;
      f.observe(null, { extra: [original] }); clock = 1100;
      const display = changed(original, { command: helper.display, state });
      const candidateQuery = f.query('monitor');
      let result = f.observe(null, { extra: [display], query: candidateQuery });
      assert.equal(f.owner.failure, undefined);
      assert.equal(result.pendingExitPids.has(pid), true);
      const checkSignals = snapshot => {
        for (const signal of ['SIGTERM', 'SIGKILL']) f.owner.profilesTest.freshSignals(snapshot, signal, 'natural-helper-' + mode);
        const targets = [pid, -pid, f.chrome.group, -f.chrome.group, f.anchor.group, -f.anchor.group];
        assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(value => targets.includes(value.target)), []);
      };
      checkSignals(result);
      if (['repeated', 'expired-replay'].includes(mode)) {
        clock = mode === 'expired-replay' ? 1601 : 1110;
        result = f.observe(null, { extra: [display], query: candidateQuery });
        checkSignals(result);
        if (mode === 'repeated') assert.equal(f.owner.failure, undefined);
      }
      clock = 1200;
      const options = { extra: [], query: {} };
      if (['persistent', 'persistent-then-absence'].includes(mode)) {
        result = f.observe(null, { extra: [display] }); checkSignals(result);
        assert.equal(f.owner.failure, undefined);
        clock = 1300;
        result = f.observe(null, { extra: [display] }); checkSignals(result);
        assert.equal(f.owner.failure, undefined);
        clock = 1400;
        options.extra = mode === 'persistent' ? [display] : [];
      }
      if (mode === 'full-again') options.extra = [original];
      if (['uid', 'parent', 'group'].includes(mode)) options.extra = [changed(display, { [mode]: display[mode] + 1 })];
      if (mode === 'birth') options.extra = [changed(display, { started: 'reused birth' })];
      if (mode === 'display') options.extra = [changed(display, { command: '(foreign helper)' })];
      if (mode === 'new-pid' || mode === 'unknown') options.extra = [changed(display, { pid: pid + 1 })];
      if (mode === 'metadata') helper.current = () => false;
      if (mode === 'native') f.owner.profilesTest.resources[0].command = '/foreign/node';
      if (mode === 'profile') f.owner.profilesTest.setProfile(() => null);
      if (mode === 'parent-command') options.chrome = changed(f.chrome, { command: f.chrome.command + ' --foreign-owner' });
      if (mode === 'parent-missing') options.chrome = null;
      if (mode === 'stale') options.query = { started_monotonic_ms: 598, closed_monotonic_ms: 599 };
      if (mode === 'overlap') options.query.started_monotonic_ms = 1100;
      if (mode === 'failed') options.query.status = 1;
      if (mode === 'unreaped') options.query.reaped = false;
      if (mode === 'expired-replay') clock = 1602;
      result = f.observe(null, options); checkSignals(result);
      const positive = ['absence', 'original-shape', 'repeated', 'persistent-then-absence', 'reappearance', 'reused-confirmation'].includes(mode);
      if (positive) {
        assert.equal(f.owner.failure, undefined);
        assert.equal(result.pendingExitPids.has(pid), false);
        assert.equal(result.uncertain.has(pid), false);
        assert.equal(result.live.has(pid), false);
        if (mode === 'reappearance' || mode === 'reused-confirmation') {
          const confirmed = f.owner.profilesTest.inspection.selected_exit_transitions.find(value => value.pid === pid && value.kind === 'selected_exit_confirmed');
          clock = 1450;
          result = f.observe(null, { extra: mode === 'reappearance' ? [display] : [], query: mode === 'reused-confirmation' ? { id: confirmed.query_id } : {} });
          assert.ok(f.owner.failure); checkSignals(result);
        }
      } else assert.ok(f.owner.failure, mode + ' must fail closed');
      await f.owner.cleanup();
      const forbidden = [pid, -pid, f.chrome.group, -f.chrome.group, f.anchor.group, -f.anchor.group];
      assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(value => forbidden.includes(value.target)), []);
      if (positive && !['reappearance', 'reused-confirmation'].includes(mode)) assert.equal(f.owner.cleanupVerified, true);
    });
  }
}

for (const mode of ['absent', 'reappear', 'target-reuse', 'zombie', 'worker-reuse', 'worker-uid', 'worker-parent', 'worker-group', 'nonworker', 'bad-command', 'arbitrary-state', 'unregistered', 'metadata', 'R-pending', 'natural-pending', 'stale', 'duplicate', 'overlap', 'timeout', 'unreaped', 'second-pending', 'confirmation-worker-reuse', 'confirmation-metadata', 'confirmation-run', 'confirmation-duplicate', 'confirmation-overlap', 'confirmation-stale', 'confirmation-timeout', 'confirmation-unreaped', 'late']) {
  test(`993a enrolled helper absence needs a classified worker precursor and a fresh confirmation: ${mode}`, async t => {
    const f = await fixture(t, { selectedExitQueries: true, workerCommand: mode === 'nonworker' ? `${process.execPath} /foreign/worker.js` : undefined });
    const helper = f.owner.profilesTest.helpers.find(value => value.role === 'renderer');
    assert.ok(helper);
    let clock = 1000;
    t.mock.method(performance, 'now', () => (clock += 0.01));
    const originals = [82278, 82279, 82281, 82300].map((pid, index) => row(pid, f.chrome.pid, f.chrome.group,
      helper.prefix + ` --renderer-client-id=${index + 1}`));
    f.observe(null, { extra: originals, query: { id: 4407 } }); clock = 1010;
    f.observe(null, { extra: originals, query: { id: 4408 } }); clock = 1100;
    const displays = originals.map(original => changed(original, { command: helper.display, state: mode === 'R-pending' ? 'R' : mode === 'natural-pending' ? 'U' : 'S' }));
    const pending = f.observe(null, { extra: displays, query: { id: 4409 } });
    assert.equal(f.owner.failure, undefined);
    assert.deepEqual([...pending.pendingExitPids].sort(), originals.map(value => value.pid));
    const state = f.owner.profilesTest, beforeIpc = await fs.readFile(f.ipcPath, 'utf8');
    const noSignals = snapshot => {
      state.freshSignals(snapshot, 'SIGTERM', '993a-observation');
      state.freshSignals(snapshot, 'SIGKILL', '993a-observation');
      assert.deepEqual(state.inspection.test_signals ?? [], []);
      for (const original of originals) {
        assert.equal(snapshot.live.has(original.pid), false);
        assert.equal(state.identities.get(original.pid).lastLive, original);
      }
    };
    noSignals(pending); clock = 1206;
    const worker = changed(f.worker, { command: '(node)', state: '?E' });
    const options = { worker, query: { id: 4410 } };
    if (mode === 'worker-reuse') options.worker = changed(worker, { started: 'reused-worker' });
    for (const field of ['uid', 'parent', 'group']) if (mode === 'worker-' + field) options.worker = changed(worker, { [field]: worker[field] + 1 });
    if (mode === 'bad-command') options.worker = changed(worker, { command: '(python)' });
    if (mode === 'arbitrary-state') options.worker = changed(worker, { state: 'S' });
    if (mode === 'unregistered') state.resources[0].child.exitCode = 0;
    if (mode === 'metadata') helper.current = () => false;
    if (mode === 'stale') Object.assign(options.query, { started_monotonic_ms: 698, closed_monotonic_ms: 699 });
    if (mode === 'duplicate') options.query.id = 4409;
    if (mode === 'overlap') options.query.started_monotonic_ms = 1100;
    if (mode === 'timeout') Object.assign(options.query, { status: null, errno: 'ETIMEDOUT', reaped: false });
    if (mode === 'unreaped') options.query.reaped = false;
    const precursor = f.observe(null, options);
    noSignals(precursor);
    const afterPrecursor = ['absent', 'reappear', 'target-reuse', 'zombie', 'second-pending', 'late'].includes(mode) || mode.startsWith('confirmation-');
    if (afterPrecursor) {
      assert.equal(f.owner.failure, undefined);
      assert.equal(precursor.displayPlaceholders.has(f.worker.pid), true, 'witness comes from this runtime classification');
      assert.deepEqual([...precursor.pendingExitPids].sort(), originals.map(value => value.pid));
      assert.equal(state.inspection.selected_exit_transitions.some(value => value.query_id === 4410 && value.kind === 'selected_exit_confirmed'), false);
      clock = mode === 'late' ? 1601 : 1241;
      const next = { worker: null, query: { id: 4411 } };
      if (mode === 'reappear') next.extra = displays;
      if (mode === 'target-reuse') next.extra = [changed(originals[0], { started: 'reused-target' })];
      if (mode === 'zombie') next.extra = [changed(displays[0], { state: 'Z' })];
      if (mode === 'second-pending') next.worker = worker;
      if (mode === 'confirmation-worker-reuse') next.worker = changed(f.worker, { started: 'reused-worker-after-precursor' });
      if (mode === 'confirmation-metadata') helper.current = () => false;
      if (mode === 'confirmation-run') f.storage.id = '11111111-1111-4111-8111-111111111111';
      if (mode === 'confirmation-duplicate') next.query = { ...f.query('monitor'), id: 4410, started_monotonic_ms: 1205.999, closed_monotonic_ms: 1206 };
      if (mode === 'confirmation-overlap') next.query.started_monotonic_ms = 1206;
      if (mode === 'confirmation-stale') Object.assign(next.query, { started_monotonic_ms: 739, closed_monotonic_ms: 740 });
      if (mode === 'confirmation-timeout') Object.assign(next.query, { status: null, errno: 'ETIMEDOUT', reaped: false });
      if (mode === 'confirmation-unreaped') next.query.reaped = false;
      const ended = f.observe(null, next); noSignals(ended);
      if (mode === 'absent') {
        assert.equal(f.owner.failure, undefined); assert.equal(ended.pendingExitPids.size, 0);
        assert.equal(state.inspection.selected_exit_transitions.filter(value => value.query_id === 4411 && value.kind === 'selected_exit_confirmed').length, 4);
      } else assert.ok(f.owner.failure, mode);
    } else assert.ok(f.owner.failure, mode);
    assert.equal(await fs.readFile(f.ipcPath, 'utf8'), beforeIpc);
  });
}

test('993a revoked helper consumes reappearance during first whole-browser retirement census', async t => {
  const f = await fixture(t, { selectedExitQueries: true });
  const helper = f.owner.profilesTest.helpers.find(value => value.role === 'renderer');
  assert.ok(helper);
  let clock = 1000;
  t.mock.method(performance, 'now', () => (clock += 0.01));
  const original = row(82278, f.chrome.pid, f.chrome.group, helper.prefix + ' --renderer-client-id=1');
  const snap = (id, options) => f.observe(null, { ...options, query: { id } });
  const state = f.owner.profilesTest;
  const noAuthority = snapshot => {
    assert.equal(snapshot.live.has(original.pid), false);
    assert.equal(state.identities.get(original.pid).lastLive, original);
    for (const group of [original.pid, f.chrome.group, f.anchor.group]) assert.ok(snapshot.revokedGroups.has(group));
    state.freshSignals(snapshot, 'SIGTERM', '993a-census-order');
    state.freshSignals(snapshot, 'SIGKILL', '993a-census-order');
    assert.deepEqual(state.inspection.test_signals ?? [], []);
  };
  snap(4407, { extra: [original] }); clock = 1010;
  snap(4408, { extra: [original] }); clock = 1100;
  const pending = snap(4409, { extra: [changed(original, { command: helper.display, state: 'S' })] });
  assert.equal(f.owner.failure, undefined);
  noAuthority(pending); clock = 1206;
  const precursor = snap(4410, { worker: changed(f.worker, { command: '(node)', state: '?E' }) });
  assert.equal(f.owner.failure, undefined);
  assert.ok(state.inspection.selected_exit_transitions.some(value => value.pid === original.pid
    && value.query_id === 4410 && value.kind === 'selected_exit_worker_pending'));
  noAuthority(precursor); clock = 1221;
  const reappeared = snap(4411, { chrome: changed(f.chrome, { command: '(Google Chrome)', state: 'S' }), extra: [original] });
  assert.equal(f.owner.failure?.code, 'IDENTITY_MISMATCH');
  assert.ok(state.inspection.selected_exit_transitions.some(value => value.pid === original.pid
    && value.query_id === 4411 && value.kind === 'selected_exit_rejected'));
  const failure = f.owner.failure;
  noAuthority(reappeared); clock = 1241;
  const absent = snap(4412, { chrome: null, worker: null });
  assert.equal(f.owner.failure, failure);
  assert.ok(state.inspection.selected_exit_transitions.some(value => value.pid === original.pid
    && value.query_id === 4412 && value.kind === 'selected_exit_rejected'));
  assert.equal(state.inspection.selected_exit_transitions.some(value => value.pid === original.pid
    && value.kind === 'selected_exit_confirmed'), false);
  assert.ok(absent.pendingExitPids.has(original.pid));
  noAuthority(absent);
});

for (const state of ['?E', 'S']) for (const ending of ['absence', 'zombie']) test(`selected Chrome helper ${state} exit awaits independent ${ending}`, async t => {
  const f = await fixture(t), helper = f.owner.profilesTest.helpers.find(value => value.role === 'renderer');
  assert.ok(helper, 'actual selected Chrome helper metadata must be available');
  const original = row(chromePid + 10, chromePid, chromePid, helper.prefix + ' --owned-helper');
  f.observe(null, { extra: [original] }); f.observe(null, { extra: [original] });
  const display = changed(original, { command: '(Google Chrome He)', state });
  const pending = f.observe(null, { phase: 'cleanup-initial', extra: [display] });
  assert.equal(f.owner.failure, undefined);
  assert.equal(pending.live.has(original.pid), false);
  assert.ok(pending.pendingExitPids.has(original.pid));
  assert.ok(pending.revokedGroups.has(chromePid));
  f.owner.profilesTest.freshSignals(pending, 'SIGKILL', 'helper-exit-pending');
  assert.ok((f.owner.profilesTest.inspection.test_signals ?? []).every(value => ![original.pid, -original.pid, -chromePid, -anchorPid].includes(value.target)));
  const ended = f.observe(null, { phase: 'cleanup-final', extra: ending === 'absence' ? [] : [changed(display, { state: 'Z' })] });
  assert.equal(f.owner.failure, undefined);
  assert.equal(ended.pendingExitPids.has(original.pid), false);
  assert.equal(ended.uncertain.has(original.pid), false);
  assert.equal(ended.live.has(original.pid), false);
});

for (const state of ['?E', 'R']) for (const mode of ['wrong-live-owner', 'parent-uid', 'parent-birth', 'uid', 'birth', 'parent', 'group', 'display', 'metadata', 'missing-enrollment', 'stale', 'timeout', 'persistent', 'full-again', 'reused-pid', 'wrong-zombie-uid', 'wrong-zombie-parent', 'wrong-zombie-group', 'full-uid', 'full-parent', 'full-group', 'full-started']) {
  test(`selected Chrome helper ${state} exit rejects ${mode} without signalling its group`, async t => {
    const f = await fixture(t, { startup: mode === 'missing-enrollment' });
    const helper = f.owner.profilesTest.helpers.find(value => value.role === 'renderer');
    assert.ok(helper);
    const original = row(chromePid + 10, chromePid, chromePid, helper.prefix + ' --owned-helper', { state: state === 'R' ? 'R' : 'S' });
    f.observe(null, { extra: [original] }); f.observe(null, { extra: [original] });
    let display = changed(original, { command: '(Google Chrome He)', state });
    const options = { phase: 'cleanup-initial' };
    if (mode === 'wrong-live-owner') options.chrome = changed(f.chrome, { command: f.chrome.command + ' --foreign-owner' });
    if (mode === 'parent-uid') options.chrome = changed(f.chrome, { uid: uid + 1 });
    if (mode === 'parent-birth') options.chrome = changed(f.chrome, { started: 'foreign birth' });
    if (['uid', 'parent', 'group'].includes(mode)) display = changed(display, { [mode]: display[mode] + 1 });
    if (mode === 'birth') display = changed(display, { started: 'foreign helper birth' });
    if (mode.startsWith('wrong-zombie-')) display = changed(display, { state: 'Z', [mode.slice('wrong-zombie-'.length)]: original[mode.slice('wrong-zombie-'.length)] + 1 });
    if (['full-uid', 'full-parent', 'full-group', 'full-started'].includes(mode)) {
      const field = mode.slice('full-'.length);
      display = changed(original, { [field]: field === 'started' ? 'another helper birth' : original[field] + 1 });
    }
    if (mode === 'display') display = changed(display, { command: '(Google Chrome)' });
    if (mode === 'metadata') helper.current = () => false;
    if (mode === 'stale') options.query = { started_monotonic_ms: performance.now() - 602, closed_monotonic_ms: performance.now() - 601 };
    if (mode === 'timeout') options.query = { status: null, errno: 'ETIMEDOUT', reaped: false };
    const result = f.observe(null, { ...options, extra: [display] });
    if (mode === 'persistent') f.observe(null, { phase: 'cleanup-final', extra: [display] });
    if (mode === 'full-again') f.observe(null, { phase: 'cleanup-final', extra: [original] });
    if (mode === 'reused-pid') f.observe(null, { phase: 'cleanup-final', extra: [changed(display, { state: 'Z', started: 'reused PID birth' })] });
    assert.ok(f.owner.failure, mode);
    assert.equal(result.live.has(original.pid), false);
    f.owner.profilesTest.freshSignals(result, 'SIGKILL', 'helper-exit-rejected');
    assert.ok((f.owner.profilesTest.inspection.test_signals ?? []).every(value => ![original.pid, -original.pid, -original.group].includes(value.target)));
  });
}

for (const reappear of [false, true]) test(`10f selected OnDeviceModelService exact R placeholder has no authority through independent absence (reappear ${reappear})`, async t => {
  const f = await fixture(t), helper = f.owner.profilesTest.helpers.find(value => value.role === 'base');
  assert.ok(helper);
  const original = row(chromePid + 10, chromePid, chromePid, helper.prefix + ' --utility-sub-type=on_device_model.mojom.OnDeviceModelService', { state: 'R' });
  f.observe(null, { extra: [original] }); f.observe(null, { extra: [original] });
  const display = changed(original, { command: '(Google Chrome He)', state: 'R' });
  const pending = f.observe(null, { extra: [display] });
  assert.equal(f.owner.failure, undefined);
  assert.equal(pending.live.has(original.pid), false); assert.equal(pending.pendingExitPids.has(original.pid), true);
  for (const group of [original.pid, original.group, anchorPid]) assert.equal(pending.revokedGroups.has(group), true);
  f.owner.profilesTest.freshSignals(pending, 'SIGKILL', '10f-R-pending');
  assert.ok((f.owner.profilesTest.inspection.test_signals ?? []).every(value => ![original.pid, -original.pid, -original.group, -anchorPid].includes(value.target)));
  const absent = f.observe(null);
  assert.equal(f.owner.failure, undefined); assert.equal(absent.pendingExitPids.has(original.pid), false); assert.equal(absent.live.has(original.pid), false);
  if (reappear) {
    const reused = f.observe(null, { extra: [changed(original, { started: 'recycled helper birth' })] });
    assert.ok(f.owner.failure); assert.equal(reused.live.has(original.pid), false);
    f.owner.profilesTest.freshSignals(reused, 'SIGKILL', '10f-R-reappeared');
    assert.ok((f.owner.profilesTest.inspection.test_signals ?? []).every(value => ![original.pid, -original.pid, -original.group, -anchorPid].includes(value.target)));
  }
});

for (const mode of ['late-enrollment', 'no-enrollment', 'uid', 'birth', 'parent', 'group', 'wrong-profile', 'profile-changed', 'native', 'metadata', 'missing-parent', 'wrong-live-owner', 'parent-uid', 'parent-birth', 'parent-group', 'persistent', 'full-again', 'zombie', 'reappeared', 'stale', 'bad-query', 'unexpected-state', 'late-enrollment-live']) {
  test(`c57 pre-enrollment Alerts observation ${mode} has zero signal authority`, async t => {
    const f = await fixture(t, { startup: true, c57Topology: true });
    const helper = f.owner.profilesTest.helpers.find(value => value.role === 'alerts');
    assert.ok(helper);
    const original = row(70040, f.chrome.pid, f.chrome.group, helper.prefix
      + ' --utility-sub-type=mac_notifications.mojom.MacNotificationProvider --user-data-dir='
      + (mode === 'wrong-profile' ? f.profile + '-foreign' : f.profile) + ' --shared-files', { started: 'Fri Nov 20 19:43:18 2026' });
    const first = f.observe(null, { extra: [original] });
    if (!['wrong-profile'].includes(mode)) {
      assert.equal(first.live.has(original.pid), false);
      assert.equal(first.uncertain.has(original.pid), true, 'a still-full observation cannot count as terminated');
      for (const group of [original.pid, original.group, f.anchor.group]) assert.ok(first.revokedGroups.has(group));
      f.owner.profilesTest.freshSignals(first, 'SIGKILL', 'c57-original-observation');
    }
    let display = changed(original, { command: '(Google Chrome He)', state: 'S' });
    if (['uid', 'parent', 'group'].includes(mode)) display = changed(display, { [mode]: display[mode] + 1 });
    if (mode === 'birth') display = changed(display, { started: 'reused helper birth' });
    if (mode === 'profile-changed') f.owner.profilesTest.setProfile(() => null);
    if (mode === 'native') f.owner.profilesTest.resources.find(value => value.pid === f.anchor.pid).native_executable_after_spawn = null;
    if (mode === 'metadata') helper.current = () => false;
    const options = { extra: [display] };
    if (mode === 'wrong-live-owner') options.chrome = changed(f.chrome, { command: f.chrome.command + ' --foreign-owner' });
    if (['parent-uid', 'parent-group'].includes(mode)) options.chrome = changed(f.chrome, { [mode.slice(7)]: f.chrome[mode.slice(7)] + 1 });
    if (mode === 'parent-birth') options.chrome = changed(f.chrome, { started: 'foreign parent birth' });
    if (mode === 'unexpected-state') options.extra = [changed(display, { state: 'R' })];
    if (mode === 'stale') options.query = { started_monotonic_ms: performance.now() - 602, closed_monotonic_ms: performance.now() - 601 };
    if (mode === 'bad-query') options.query = { status: null, errno: 'ETIMEDOUT', reaped: false };
    if (mode === 'late-enrollment-live') {
      await fs.writeFile(f.ipcPath, JSON.stringify(f.normalIpc));
      const stillFull = f.observe(null, { extra: [original] });
      assert.equal(stillFull.live.has(original.pid), false);
      assert.equal(stillFull.uncertain.has(original.pid), true);
      f.owner.profilesTest.freshSignals(stillFull, 'SIGKILL', 'c57-no-retroactive-authority');
    }
    const pending = mode === 'missing-parent'
      ? f.owner.profilesTest.observe([f.anchor, f.chrome, display], f.query('monitor'), 'monitor') : f.observe(null, options);
    assert.equal(pending.live.has(original.pid), false);
    if (['late-enrollment', 'no-enrollment', 'persistent', 'full-again', 'zombie', 'reappeared', 'late-enrollment-live'].includes(mode)) {
      assert.equal(f.owner.failure, undefined);
      assert.ok(pending.pendingExitPids.has(original.pid));
      if (mode === 'late-enrollment') await fs.writeFile(f.ipcPath, JSON.stringify(f.normalIpc));
      const ended = f.observe(null, { extra: mode === 'persistent' ? [display] : mode === 'full-again' ? [original] : mode === 'zombie' ? [changed(display, { state: 'Z' })] : [] });
      if (['persistent', 'full-again', 'zombie'].includes(mode)) assert.ok(f.owner.failure);
      else {
        assert.equal(f.owner.failure, undefined); assert.equal(ended.pendingExitPids.has(original.pid), false);
        assert.equal(ended.live.has(original.pid), false);
        if (mode === 'reappeared') {
          const reused = f.observe(null, { extra: [changed(original, { started: 'recycled PID' })] });
          assert.ok(f.owner.failure); assert.equal(reused.live.has(original.pid), false);
        }
      }
    } else assert.ok(f.owner.failure, mode);
    f.owner.profilesTest.freshSignals(pending, 'SIGKILL', 'c57-pending-observation');
    assert.ok((f.owner.profilesTest.inspection.test_signals ?? []).every(value => ![original.pid, -original.pid, -original.group, -f.anchor.group].includes(value.target)));
  });
}

for (const mode of ['no-original', 'missing-original-parent', 'late-enrollment-only', 'wrong-uid', 'wrong-group']) test(`c57 unknown placeholder ${mode} never owns or signals its shared groups`, async t => {
  const f = await fixture(t, { startup: true, c57Topology: true });
  const helper = f.owner.profilesTest.helpers.find(value => value.role === 'alerts');
  assert.ok(helper);
  const original = row(70040, f.chrome.pid, f.chrome.group, helper.prefix
    + ' --utility-sub-type=mac_notifications.mojom.MacNotificationProvider --user-data-dir=' + f.profile + ' --shared-files');
  if (mode === 'missing-original-parent') f.owner.profilesTest.observe([f.anchor, f.chrome, original], f.query('monitor'), 'monitor');
  else f.observe(null);
  assert.equal(f.owner.profilesTest.identities.has(original.pid), false);
  if (mode === 'late-enrollment-only') await fs.writeFile(f.ipcPath, JSON.stringify(f.normalIpc));
  const display = changed(original, { command: helper.display, state: 'S',
    ...(mode === 'wrong-uid' ? { uid: uid + 1 } : {}), ...(mode === 'wrong-group' ? { group: original.group + 1 } : {}) });
  const rejected = f.observe(null, { extra: [display] });
  assert.ok(f.owner.failure); assert.equal(rejected.live.has(original.pid), false);
  assert.equal(f.owner.profilesTest.identities.has(original.pid), false);
  assert.equal(rejected.uncertain.has(original.pid), true);
  f.owner.profilesTest.freshSignals(rejected, 'SIGKILL', 'c57-unobserved-placeholder');
  assert.ok((f.owner.profilesTest.inspection.test_signals ?? []).every(value => ![original.pid, -original.pid, -original.group, -display.group, -f.anchor.group].includes(value.target)));
});

for (const ending of ['absence', 'zombie']) test('52f5 null lease startup quarantines exact profiles until fresh ' + ending, async t => {
  assert.equal(historicIpc.lease, null);
  assert.equal(historicMismatch.entries[0].expected.command, command);
  assert.equal(historicMismatch.entries[0].actual.command_sha256, digest('(profiles)'));
  const f = await fixture(t, { startup: true });
  for (const field of ['pid', 'parent', 'group', 'uid', 'started', 'command', 'identity']) {
    const expected = historicMismatch.entries[0].expected;
    assert.equal(field === 'identity' ? digest(f.profiles.identity) : f.profiles[field], field === 'identity' ? expected.identity_sha256 : expected[field]);
  }
  const before = await fs.readFile(f.ipcPath, 'utf8');
  f.observe(); const pending = f.observe(changed(f.profiles, { command: '(profiles)', state: 'S' }));
  assert.equal(f.owner.failure, undefined, 'the real null lease must permit only profiles quarantine');
  assert.equal(pending.live.has(profilesPid), false); assert.equal(pending.uncertain.has(profilesPid), true);
  f.owner.profilesTest.freshSignals(pending, 'SIGTERM', 'startup-pending');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid].includes(s.target)), []);
  const ended = f.observe(ending === 'absence' ? null : changed(f.profiles, { command: '(profiles)', state: 'Z' }));
  assert.equal(f.owner.failure, undefined); assert.equal(ended.pendingExitPids.has(profilesPid), false);
  assert.equal(await fs.readFile(f.ipcPath, 'utf8'), before);
});

for (const ending of ['absence', 'zombie']) test('52f5 exact profiles display is quarantined until fresh ' + ending, async t => {
  const f = await fixture(t);
  f.observe();
  const pending = f.observe(changed(f.profiles, { command: '(profiles)', state: 'S' }));
  assert.equal(f.owner.failure, undefined, 'exact status-first command must enter signal-free quarantine');
  assert.equal(pending.live.has(profilesPid), false);
  assert.equal(pending.uncertain.has(profilesPid), true);
  assert.equal(f.owner.profilesTest.identities.get(profilesPid).lastLive.command, command);
  f.owner.profilesTest.freshSignals(pending, 'SIGTERM', 'pending');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid].includes(s.target)), []);
  const ended = f.observe(ending === 'absence' ? null : changed(f.profiles, { command: '(profiles)', state: 'Z' }));
  assert.equal(f.owner.failure, undefined);
  assert.equal(ended.uncertain.has(profilesPid), false);
  assert.equal(ended.live.has(profilesPid), false);
  assert.equal(ended.pendingExitPids.has(profilesPid), false);
});

for (const startup of [false, true]) for (const mode of ['uid', 'parent', 'group', 'started', 'argv', 'program', 'display', 'unknown', 'missing-parent', 'parent-argv', 'parent-uid', 'parent-birth', 'worker-uid', 'closed-anchor', 'anchor-argv', 'revoked-lease', 'foreign-profile', ...(startup ? [] : ['unbound-kernel']), 'late', 'repeated', 'failed-query']) {
  test((startup ? 'startup ' : '') + 'profiles quarantine rejects ' + mode, async t => {
    const f = await fixture(t, { startup });
    const initial = mode === 'argv' ? changed(f.profiles, { command: '/usr/bin/profiles status -type configuration' })
      : mode === 'program' ? changed(f.profiles, { command: '/tmp/profiles status -type enrollment' }) : f.profiles;
    if (mode !== 'unknown') f.observe(initial); else f.observe(null);
    let current = changed(initial, { command: '(profiles)' }), options = {};
    if (['uid', 'parent', 'group'].includes(mode)) current = changed(current, { [mode]: current[mode] + 10 });
    if (mode === 'started') current = changed(current, { started: 'another-birth' });
    if (mode === 'display') current = changed(current, { command: '(Profiles)' });
    if (mode === 'missing-parent') options.chrome = null;
    if (mode === 'unknown') options.chrome = null;
    if (mode === 'parent-argv') options.chrome = changed(f.chrome, { command: f.chrome.command + ' --foreign' });
    if (mode === 'parent-uid') options.chrome = changed(f.chrome, { uid: uid + 10 });
    if (mode === 'parent-birth') options.chrome = changed(f.chrome, { started: 'other-birth' });
    if (mode === 'worker-uid') options.worker = changed(f.worker, { uid: uid + 10 });
    if (mode === 'closed-anchor') f.owner.profilesTest.resources[0].child.exitCode = 0;
    if (mode === 'anchor-argv') options.anchor = changed(f.anchor, { command: f.anchor.command + ' --foreign' });
    if (mode === 'revoked-lease') { f.ipc.lease = f.normalIpc.lease; f.ipc.lease.revoked = true; }
    if (mode === 'foreign-profile') f.ipc.candidate.profile = '/foreign/profile';
    if (mode === 'unbound-kernel') f.ipc.endpoint_observation.verification = 'unverified';
    await fs.writeFile(f.ipcPath, JSON.stringify(f.ipc));
    if (mode === 'late') options.query = { closed_monotonic_ms: performance.now() - 501, started_monotonic_ms: performance.now() - 502 };
    if (mode === 'repeated') options.query = { id: 1 };
    if (mode === 'failed-query') options.query = { status: 1, parse_result: 'unknown', reaped: false };
    const rejected = f.observe(current, options);
    assert.ok(f.owner.failure, mode + ' must preserve rejection');
    assert.equal(rejected.live.has(profilesPid), false);
    f.owner.profilesTest.freshSignals(rejected, 'SIGKILL', 'rejected');
    assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid, -current.group].includes(s.target)), []);
  });
}

for (const startup of [false, true]) for (const mode of ['persistent', 'full-again', 'reuse', 'parent-change', 'late', 'repeated', 'failed-query']) test((startup ? 'startup ' : '') + 'next profiles census rejects ' + mode, async t => {
  const f = await fixture(t, { startup }); f.observe();
  const placeholder = changed(f.profiles, { command: '(profiles)' });
  f.observe(placeholder);
  let current = placeholder, options = {};
  if (mode === 'full-again') current = f.profiles;
  if (mode === 'reuse') current = changed(placeholder, { state: 'Z', started: 'other-birth' });
  if (mode === 'parent-change') { current = null; options.chrome = changed(f.chrome, { command: f.chrome.command + ' --changed' }); }
  if (mode === 'late') options.query = { started_monotonic_ms: performance.now() - 502, closed_monotonic_ms: performance.now() - 501 };
  if (mode === 'repeated') options.query = { id: 2 };
  if (mode === 'failed-query') options.query = { status: null, errno: 'EPERM', parse_result: 'unknown' };
  const rejected = f.observe(current, options);
  assert.ok(f.owner.failure);
  assert.equal(rejected.uncertain.has(profilesPid), true);
  f.owner.profilesTest.freshSignals(rejected, 'SIGTERM', 'unconfirmed');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid].includes(s.target)), []);
});

test('cleanup immediately after quarantine cannot signal the Chrome group', async t => {
  const f = await fixture(t, { inheritedGroup: true }); f.observe(); f.observe(changed(f.profiles, { command: '(profiles)' }));
  await f.owner.cleanup();
  assert.equal(f.owner.cleanupVerified, true);
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid, -anchorPid].includes(s.target)), []);
});

test('confirmed profiles PID cannot reappear', async t => {
  const f = await fixture(t); f.observe(); f.observe(changed(f.profiles, { command: '(profiles)' })); f.observe(null);
  const reused = f.observe(changed(f.profiles, { started: 'another-birth' }));
  assert.ok(f.owner.failure);
  assert.equal(reused.uncertain.has(profilesPid), true);
});

for (const moment of ['before-live', 'before-placeholder', 'before-confirmation']) for (const field of ['path', 'uid', 'mode', 'dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'sha256', 'unavailable']) {
  test('profiles binary pin rejects ' + field + ' ' + moment, async t => {
    const f = await fixture(t);
    const alter = () => f.owner.profilesTest.setBinary(pin => {
      if (field === 'unavailable') throw Object.assign(new Error('unavailable'), { code: 'EPERM' });
      return { ...pin, [field]: field === 'uid' ? String(uid) : field === 'mode' ? '33279' : field === 'sha256' ? '0'.repeat(64) : 'changed' };
    });
    if (moment === 'before-live') alter();
    f.observe();
    if (moment === 'before-live') f.owner.profilesTest.setBinary(undefined);
    if (moment === 'before-placeholder') alter();
    const pending = f.observe(changed(f.profiles, { command: '(profiles)' }));
    if (moment === 'before-confirmation') { alter(); f.observe(null); }
    assert.ok(f.owner.failure);
    f.owner.profilesTest.freshSignals(pending, 'SIGKILL', 'binary-rejected');
    assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid].includes(s.target)), []);
  });
}

test('stable confirmed zombies stay retired across later censuses', async t => {
  const f = await fixture(t); f.observe(); f.observe(changed(f.profiles, { command: '(profiles)' }));
  const zombie = changed(f.profiles, { command: '(profiles)', state: 'Z' });
  f.observe(zombie); const later = f.observe(zombie);
  assert.equal(f.owner.failure, undefined);
  assert.equal(later.zombies.has(profilesPid), true);
  assert.equal(later.pendingExitPids.has(profilesPid), false);
});

test('unknown process inspection during cleanup preserves quarantine and fails cleanup', async t => {
  const f = await fixture(t, { inheritedGroup: true }); f.observe(); f.observe(changed(f.profiles, { command: '(profiles)' }));
  f.owner.profilesTest.setCensus(() => Promise.reject(Object.assign(new Error('inspection unavailable'), { code: 'EPERM' })));
  await f.owner.cleanup();
  assert.equal(f.owner.cleanupVerified, false);
  assert.equal(f.owner.failure.code, 'EPERM');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid, -anchorPid].includes(s.target)), []);
});

for (const ending of ['absent', 'zombie']) test('ordinary profiles ' + ending + ' without a placeholder preserves existing exit handling', async t => {
  const f = await fixture(t); f.observe();
  const ended = f.observe(ending === 'absent' ? null : changed(f.profiles, { state: 'Z' }));
  assert.equal(f.owner.failure, undefined);
  assert.equal(ended.uncertain.has(profilesPid), false);
  assert.equal(ended.pendingExitPids.has(profilesPid), false);
});

test('profiles startup never substitutes for separate normal Chrome enrollment', async t => {
  const f = await fixture(t, { startup: true }); f.observe(); f.observe(changed(f.profiles, { command: '(profiles)' }));
  const state = f.owner.profilesTest, stat = await fs.stat(f.profile);
  const acquire = ipc => enrolledChrome(ipc, f.storage.id, f.directory, state.identities, state.helpers, stat, new Date().toISOString());
  assert.equal(acquire(JSON.parse(await fs.readFile(f.ipcPath))), null);
  const bad = structuredClone(f.normalIpc); bad.endpoint_observation.verification = 'unverified';
  assert.equal(acquire(bad), null);
  const normal = acquire(f.normalIpc); assert.ok(normal);
  const snapshot = f.observe(null);
  assert.equal(canAcquireChrome(normal, snapshot.byPid, state.identities, value => value.pid === anchorPid), true);
  assert.equal(JSON.parse(await fs.readFile(f.ipcPath)).lease, null);
});

for (const ending of ['absence', 'zombie']) test('confirmed startup profiles ' + ending + ' ignores later parent teardown', async t => {
  const f = await fixture(t, { startup: true }); f.observe(); f.observe(changed(f.profiles, { command: '(profiles)' }));
  const zombie = changed(f.profiles, { command: '(profiles)', state: 'Z' }), value = ending === 'absence' ? null : zombie;
  f.observe(value);
  const after = f.observe(value, { chrome: changed(f.chrome, { command: '(Google Chrome)' }), worker: changed(f.worker, { command: '(node)' }) });
  assert.equal(after.uncertain.has(profilesPid), false); assert.equal(after.pendingExitPids.has(profilesPid), false);
  assert.equal((f.owner.profilesTest.inspection.identity_mismatches?.entries ?? []).some(entry => entry.pid === profilesPid), false);
});

test('absent startup tombstone rejects a same-birth zombie reappearance', async t => {
  const f = await fixture(t, { startup: true }); f.observe(); f.observe(changed(f.profiles, { command: '(profiles)' })); f.observe(null);
  const reused = f.observe(changed(f.profiles, { command: '(profiles)', state: 'Z' }));
  assert.ok(f.owner.failure); assert.equal(reused.uncertain.has(profilesPid), true);
});

for (const mode of ['missing', 'outside', 'duplicate', 'quoted', 'profile-symlink', 'runtime-symlink', 'inode', 'type', 'mode', 'uid', 'gid', 'run-id', 'runtime', 'evidence', 'new-launcher', 'new-worker']) test('null lease profile boundary rejects ' + mode, async t => {
  const f = await fixture(t, { startup: true });
  if (mode === 'outside') Object.assign(f.chrome, changed(f.chrome, { command: f.chrome.command.replace(f.profile, '/foreign/playwright_chromiumdev_profile-x') }));
  if (mode === 'duplicate') Object.assign(f.chrome, changed(f.chrome, { command: f.chrome.command + ' --user-data-dir=' + f.profile }));
  if (mode === 'quoted') Object.assign(f.chrome, changed(f.chrome, { command: f.chrome.command.replace(f.profile, '"' + f.profile + '"') }));
  if (mode === 'new-launcher') { f.owner.profilesTest.resources[0].args[0] = '/foreign/cli.js'; Object.assign(f.anchor, changed(f.anchor, { command: process.execPath + ' /foreign/cli.js test --headed --workers=1' })); }
  if (mode === 'new-worker') Object.assign(f.worker, changed(f.worker, { command: process.execPath + ' /foreign/worker.js' }));
  if (mode === 'missing') await fs.rmdir(f.profile);
  f.observe();
  if (['profile-symlink', 'inode', 'type'].includes(mode)) {
    await fs.rename(f.profile, f.profile + '-before');
    if (mode === 'profile-symlink') { await fs.symlink(f.profile + '-before', f.profile); f.links.push(f.profile); }
    if (mode === 'inode') await fs.mkdir(f.profile, { mode: 0o700 });
    if (mode === 'type') await fs.writeFile(f.profile, 'fixture');
  }
  if (mode === 'runtime-symlink') { await fs.rename(f.directory, f.directory + '-before'); await fs.symlink(f.directory + '-before', f.directory); f.links.push(f.directory); }
  if (mode === 'mode') await fs.chmod(f.profile, 0o755);
  if (mode === 'uid' || mode === 'gid') f.owner.profilesTest.setProfile(pin => pin && ({ ...pin, profile: { ...pin.profile, [mode]: uid + 99 } }));
  if (mode === 'run-id') f.storage.id = '11111111-1111-4111-8111-111111111111';
  if (mode === 'runtime') f.env.STEELFLOW_E2E_RUN_DIR = dirname(f.directory);
  if (mode === 'evidence') f.env.STEELFLOW_EVIDENCE_DIR = f.directory;
  if (mode.endsWith('symlink')) {
    assert.throws(() => f.observe(changed(f.profiles, { command: '(profiles)' })), /symlinks/);
    await f.owner.cleanup(); assert.ok(f.owner.failure);
    assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid].includes(s.target)), []);
    return;
  }
  const rejected = f.observe(changed(f.profiles, { command: '(profiles)' }));
  assert.ok(f.owner.failure); assert.equal(rejected.live.has(profilesPid), false);
  f.owner.profilesTest.freshSignals(rejected, 'SIGKILL', 'bad-profile');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [profilesPid, -profilesPid, -chromePid].includes(s.target)), []);
});

test('mutable profile contents and mtime do not change directory identity', async t => {
  const f = await fixture(t, { startup: true }); f.observe();
  await fs.writeFile(join(f.profile, 'startup-state'), 'owned fixture'); await fs.utimes(f.profile, new Date(0), new Date(0));
  f.observe(changed(f.profiles, { command: '(profiles)' })); f.observe(null);
  assert.equal(f.owner.failure, undefined);
});

test('historical null lease failure remains separate from profiles quarantine', async t => {
  const f = await fixture(t, { startup: true });
  f.ipc.state = historicIpc.state; f.ipc.failures = structuredClone(historicIpc.failures);
  await fs.writeFile(f.ipcPath, JSON.stringify(f.ipc)); const before = await fs.readFile(f.ipcPath, 'utf8');
  f.observe(); f.observe(changed(f.profiles, { command: '(profiles)', state: 'S' })); f.observe(null);
  assert.equal(f.owner.failure, undefined); assert.equal(await fs.readFile(f.ipcPath, 'utf8'), before);
  assert.equal(JSON.parse(before).failures[0].code, 'KERNEL_BINDING'); assert.equal(JSON.parse(before).lease, null);
});

if (historyRoot) test('current pinned Chrome args equal historical startup args apart from the owned profile', async () => {
  const current = JSON.parse(await fs.readFile(join(historyRoot, '.artifacts/runs/e8994e73-4278-47a6-8a30-82e8c5390e92/evidence/owned-chrome-ipc.json')));
  const normalize = value => value.replace(/ --user-data-dir=[^ ]+ /, ' --user-data-dir=PROFILE ');
  assert.equal(normalize(current.browser_enrollment_observation.command), normalize(historicMismatch.entries.find(entry => entry.pid === chromePid).expected.command));
});

test('5399 first-seen exact display remains unidentified until independent absence', async t => {
  const f = await fixture(t, { startup: true }); f.observe(null);
  const unknown = row(88417, chromePid, chromePid, '(profiles)');
  const before = await fs.readFile(f.ipcPath, 'utf8');
  f.owner.profilesTest.setBinary(() => { throw new Error('unknown display must not pin or name an executable'); });
  const pending = f.observe(unknown);
  assert.equal(f.owner.failure, undefined, '5399 must hold an external observation rather than immediately reject it');
  assert.equal(f.owner.profilesTest.identities.has(unknown.pid), false); assert.equal(pending.live.has(unknown.pid), false);
  assert.equal(pending.uncertain.has(unknown.pid), true);
  f.owner.profilesTest.freshSignals(pending, 'SIGTERM', 'external-pending');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [unknown.pid, -unknown.pid, -chromePid].includes(s.target)), []);
  const absent = f.observe(null);
  assert.equal(f.owner.failure, undefined); assert.equal(absent.uncertain.has(unknown.pid), false);
  assert.equal(f.owner.profilesTest.identities.has(unknown.pid), false);
  const receipt = f.owner.profilesTest.inspection.unidentified_external_observations.find(value => value.pid === unknown.pid);
  assert.equal(receipt.owned, false); assert.equal(receipt.executable, null); assert.equal(receipt.argv, null);
  assert.equal(receipt.status, 'absent'); assert.equal(await fs.readFile(f.ipcPath, 'utf8'), before);
});

for (const startup of [true, false]) test(`ffe captured question-state topology stays unowned until controlled independent absence (startup ${startup})`, async t => {
  const f = await fixture(t, { startup, ffeTopology: true }); f.observe(null);
  const observed = row(42643, 42639, 42639, '(profiles)', { uid: 501, started: 'Fri Nov 20 18:42:39 2026', state: '?' });
  const before = await fs.readFile(f.ipcPath, 'utf8');
  f.owner.profilesTest.setBinary(() => { throw new Error('unknown observation must never pin a profiles executable'); });
  const pending = f.observe(observed);
  assert.equal(f.owner.failure, undefined);
  assert.equal(f.owner.profilesTest.identities.has(42643), false); assert.equal(pending.live.has(42643), false);
  assert.equal(pending.unidentifiedPendingPids.has(42643), true);
  f.owner.profilesTest.freshSignals(pending, 'SIGTERM', 'ffe-unowned-pending');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(value => [42643, -42643, -42639].includes(value.target)), []);
  const absent = f.observe(null);
  assert.equal(f.owner.failure, undefined); assert.equal(absent.unidentifiedPendingPids.has(42643), false);
  const receipt = f.owner.profilesTest.inspection.unidentified_external_observations.find(value => value.pid === 42643);
  assert.equal(receipt.state, '?'); assert.equal(receipt.display_sha256, 'b63813628ea03b744aeb1738ae32a65a3bbb4d05da8e142dd06dcd7953fcd3e4');
  assert.equal(receipt.owned, false); assert.equal(receipt.authority, 'none'); assert.equal(receipt.identity_original, 'unavailable');
  assert.equal(receipt.executable, null); assert.equal(receipt.argv, null); assert.equal(receipt.status, 'absent');
  assert.equal(f.owner.profilesTest.identities.has(42643), false); assert.equal(await fs.readFile(f.ipcPath, 'utf8'), before);
});

for (const initialState of ['S', '?']) for (const mode of ['uid', 'group', 'pid', 'birth', 'future-birth', 'state', 'exit-state', 'suffix-state', 'repeated-state', 'unknown-parent', 'missing-parent', 'parent-command', 'profile', 'run', 'cleanup', 'stale', 'failed']) test(`first external ${initialState} observation rejects ` + mode, async t => {
  const f = await fixture(t, { startup: true }); f.observe(null);
  let observed = row(88417, chromePid, chromePid, '(profiles)', { state: initialState }), options = {};
  if (mode === 'uid' || mode === 'group') observed = changed(observed, { [mode]: observed[mode] + 1 });
  if (mode === 'pid') observed = changed(observed, { pid: 1 });
  if (mode === 'birth') observed = changed(observed, { started: 'unavailable' });
  if (mode === 'future-birth') observed = changed(observed, { started: 'Thu Nov 19 00:43:40 2099' });
  if (mode === 'state') observed = changed(observed, { state: 'Z' });
  if (mode === 'exit-state') observed = changed(observed, { state: '?E' });
  if (mode === 'suffix-state') observed = changed(observed, { state: '?s' });
  if (mode === 'repeated-state') observed = changed(observed, { state: '??' });
  if (mode === 'unknown-parent') observed = changed(observed, { parent: 1073741001 });
  if (mode === 'missing-parent') options.chrome = null;
  if (mode === 'parent-command') options.chrome = changed(f.chrome, { command: f.chrome.command + ' --foreign' });
  if (mode === 'profile') await fs.rmdir(f.profile);
  if (mode === 'run') f.storage.id = '11111111-1111-4111-8111-111111111111';
  if (mode === 'cleanup') options.phase = 'cleanup-initial';
  if (mode === 'stale') options.query = { started_monotonic_ms: performance.now() - 502, closed_monotonic_ms: performance.now() - 501 };
  if (mode === 'failed') options.query = { status: 1, parse_result: 'unknown' };
  const rejected = f.observe(observed, options);
  assert.ok(f.owner.failure); assert.equal(f.owner.profilesTest.identities.has(observed.pid), false);
  f.owner.profilesTest.freshSignals(rejected, 'SIGTERM', 'external-refused');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [observed.pid, -observed.pid, -observed.group, -chromePid].includes(s.target)), []);
});

for (const initialState of ['S', '?']) for (const mode of ['persistent', 'full', 'other-command', 'display', 'pid', 'parent', 'group', 'uid', 'birth', 'zombie', 'repeated', 'overlap', 'late', 'failed', 'parent-exit', 'parent-command', 'parent-uid', 'parent-birth', 'selected-source', 'anchor-close', 'profile-inode', 'profile-uid', 'metadata-failed']) test(`next external ${initialState} census rejects ` + mode, async t => {
  const f = await fixture(t, { startup: true }); f.observe(null);
  const unknown = row(88417, chromePid, chromePid, '(profiles)', { state: initialState }); f.observe(unknown);
  let current = null, options = {};
  if (mode === 'persistent') current = unknown;
  if (mode === 'full' || mode === 'other-command') current = changed(unknown, { command: mode === 'full' ? command : '/foreign/process --argument' });
  if (mode === 'display') current = changed(unknown, { command: '(Profiles)' });
  if (['pid', 'parent', 'group', 'uid'].includes(mode)) current = changed(unknown, { [mode]: unknown[mode] + 1 });
  if (mode === 'birth') current = changed(unknown, { started: 'another-birth' });
  if (mode === 'zombie') current = changed(unknown, { state: 'Z' });
  if (mode === 'repeated') options.query = { id: 2 };
  if (mode === 'overlap') options.query = { started_monotonic_ms: 0 };
  if (mode === 'late') options.query = { started_monotonic_ms: performance.now() - 502, closed_monotonic_ms: performance.now() - 501 };
  if (mode === 'failed') options.query = { status: null, errno: 'EPERM', parse_result: 'unknown' };
  if (mode === 'parent-exit') options.chrome = null;
  if (mode === 'parent-command') options.chrome = changed(f.chrome, { command: f.chrome.command + ' --foreign' });
  if (mode === 'parent-uid') options.chrome = changed(f.chrome, { uid: uid + 1 });
  if (mode === 'parent-birth') options.chrome = changed(f.chrome, { started: 'another-parent-birth' });
  if (mode === 'selected-source') for (const helper of f.owner.profilesTest.helpers) helper.current = () => false;
  if (mode === 'anchor-close') f.owner.profilesTest.resources[0].child.exitCode = 0;
  if (mode === 'profile-inode') { await fs.rename(f.profile, f.profile + '-before'); await fs.mkdir(f.profile, { mode: 0o700 }); }
  if (mode === 'profile-uid') f.owner.profilesTest.setProfile(pin => pin && ({ ...pin, profile: { ...pin.profile, uid: uid + 1 } }));
  if (mode === 'metadata-failed') f.owner.profilesTest.setProfile(() => null);
  const rejected = f.observe(current, options);
  assert.ok(f.owner.failure); assert.equal(f.owner.profilesTest.identities.has(unknown.pid), false);
  f.owner.profilesTest.freshSignals(rejected, 'SIGKILL', 'external-unconfirmed');
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [unknown.pid, -unknown.pid, -chromePid, -(current?.group ?? chromePid)].includes(s.target)), []);
});

for (const initialState of ['S', '?']) for (const kind of ['same-display', 'full', 'zombie']) test(`external ${initialState} absence tombstone rejects reappearance as ` + kind, async t => {
  const f = await fixture(t, { startup: true }); f.observe(null);
  const unknown = row(88417, chromePid, chromePid, '(profiles)', { state: initialState }); f.observe(unknown); f.observe(null);
  const after = f.observe(changed(unknown, kind === 'full' ? { command } : kind === 'zombie' ? { state: 'Z' } : {}));
  assert.ok(f.owner.failure); assert.equal(after.unidentifiedPendingPids.has(unknown.pid), true);
  assert.equal(f.owner.profilesTest.identities.has(unknown.pid), false);
});

test('pending external observation blocks cleanup and its inherited parent group', async t => {
  const f = await fixture(t, { startup: true, inheritedGroup: true }); f.observe(null);
  const unknown = row(88417, chromePid, f.chrome.group, '(profiles)'), pending = f.observe(unknown);
  f.owner.profilesTest.setCensus(phase => Promise.resolve({ rows: [...pending.byPid.values()], query: f.query(phase) }));
  await f.owner.cleanup(); assert.equal(f.owner.cleanupVerified, false);
  assert.equal(f.owner.profilesTest.identities.has(unknown.pid), false);
  assert.deepEqual((f.owner.profilesTest.inspection.test_signals ?? []).filter(s => [unknown.pid, -unknown.pid, -f.chrome.group].includes(s.target)), []);
});

test('external absence preserves the independent enrollment gate and normal owned close', async t => {
  const f = await fixture(t, { startup: true }); f.observe(null);
  const unknown = row(88417, chromePid, chromePid, '(profiles)'); f.observe(unknown);
  const state = f.owner.profilesTest, stat = await fs.stat(f.profile);
  assert.equal(enrolledChrome(f.ipc, f.storage.id, f.directory, state.identities, state.helpers, stat, new Date().toISOString()), null);
  assert.equal(JSON.parse(await fs.readFile(f.ipcPath, 'utf8')).lease, null);
  await fs.writeFile(f.ipcPath, JSON.stringify(f.normalIpc)); f.observe(null);
  f.observe(null, { chrome: changed(f.chrome, { command: '(Google Chrome)' }), worker: changed(f.worker, { command: '(node)' }) });
  assert.equal(f.owner.failure, undefined); assert.equal(state.identities.has(unknown.pid), false);
  await f.owner.cleanup(); assert.equal(f.owner.cleanupVerified, true);
  assert.deepEqual((state.inspection.test_signals ?? []).filter(s => [unknown.pid, -unknown.pid, -chromePid].includes(s.target)), []);
});

if (historyRoot) test('5399 raw failure preserved without inventing its missing child identity', async () => {
  const raw = JSON.parse(await fs.readFile(join(historyRoot, '.artifacts/runs/5399f5fb-2c4a-4029-845a-93c0d1d99501/evidence/task7-first-ladle-lf/final-guard-smoke/descendants.json')));
  assert.equal(raw.inspection.failures[0].message, 'Unobserved profiles PID 88417 cannot be retired');
  assert.equal(raw.stopped.some(value => value.pid === 88417), false);
  assert.equal(raw.inspection.identity_mismatches.entries.some(value => value.pid === 88417), false);
});

test('sequential external observations under one parent each require their own disappearance', async t => {
  const f = await fixture(t, { startup: true }); f.observe(null);
  for (const pid of [88417, 88418]) {
    const pending = f.observe(row(pid, chromePid, chromePid, '(profiles)'));
    assert.equal(f.owner.failure, undefined); assert.equal(pending.unidentifiedPendingPids.has(pid), true);
    const absent = f.observe(null); assert.equal(f.owner.failure, undefined); assert.equal(absent.unidentifiedPendingPids.size, 0);
    assert.equal(f.owner.profilesTest.identities.has(pid), false);
  }
});

test('simultaneous first observations share one bounded census window without ownership', async t => {
  const f = await fixture(t, { startup: true }); f.observe(null);
  const first = row(88417, chromePid, chromePid, '(profiles)'), second = row(88418, chromePid, chromePid, '(profiles)');
  const pending = f.observe(first, { extra: [second] }); assert.equal(f.owner.failure, undefined);
  assert.deepEqual([...pending.unidentifiedPendingPids].sort(), [88417, 88418]);
  f.observe(null); assert.equal(f.owner.failure, undefined);
  assert.equal(f.owner.profilesTest.identities.has(first.pid), false); assert.equal(f.owner.profilesTest.identities.has(second.pid), false);
});

test('start census can hold the same verified external observation as monitor census', async t => {
  const f = await fixture(t, { startup: true }); f.observe(null);
  const unknown = row(88417, chromePid, chromePid, '(profiles)');
  const pending = f.observe(unknown, { phase: 'start' });
  assert.equal(f.owner.failure, undefined); assert.equal(pending.unidentifiedPendingPids.has(unknown.pid), true);
  f.observe(null); assert.equal(f.owner.failure, undefined); assert.equal(f.owner.profilesTest.identities.has(unknown.pid), false);
});
