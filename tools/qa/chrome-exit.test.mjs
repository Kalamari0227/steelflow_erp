import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ChromeExitTracker, SelectedBinaryExitTracker, enrolledChrome, canAcquireChrome, canRetireChrome } from './chrome-exit.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const browser = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const runtime = '/owned/runtime';
const runId = '11111111-1111-1111-1111-111111111111';
function fixture() {
  const row = (pid, parent, group, command) => ({ pid, parent, group, command, uid: 501, state: 'S', started: 'one-birth', identity: group + ' one-birth ' + command });
  const root = row(100, 90, 100, browser + ' --user-data-dir=/owned/runtime/profile --remote-debugging-pipe');
  const parent = row(90, 80, 80, '/node worker'), anchor = row(80, 1, 80, '/node cli');
  const helper = row(101, 100, 100, '/selected/helper --type=renderer --flag');
  const sibling = row(102, 100, 100, '/selected/helper --type=renderer --sibling');
  const pins = new Map([root, parent, anchor, helper, sibling].map(value => [value.pid, { lastLive: value }]));
  const helpers = [{ browser, prefix: '/selected/helper --type=renderer', display: '(Google Chrome He)', current: () => true }];
  const registered = { ...root, command_sha256: hash(root.command), owned_chain: [100, 90, 80] };
  registered.owned_chain_observations = [root, parent, anchor].map(value => ({ pid: value.pid, parent: value.parent, group: value.group, uid: value.uid,
    started: value.started, command_sha256: hash(value.command) }));
  const ipc = { run_id: runId, state: 'enrolled', candidate: { pid: 100, profile: runtime + '/profile' }, browser_enrollment_observation: registered,
    lease: { revoked: false, enrolled_at: '2026-11-11T11:00:00Z', browser: registered, kernel: { pid: 100, type: 'unix', endpoint: '/owned/socket' }, profile: { type: 'directory', ino: 1, dev: 2, uid: 501 } },
    endpoint_observation: { verification: 'kernel_bound', acceptedKernelNames: ['/owned/socket'] } };
  const rows = new Map([root, parent, anchor, helper, sibling].map(value => [value.pid, { ...value }]));
  rows.get(100).command = '(Google Chrome)';
  rows.get(90).command = '(node)';
  rows.get(101).command = '(Google Chrome He)';
  rows.get(102).command = '(Google Chrome He)';
  for (const value of rows.values()) value.identity = value.group + ' one-birth ' + value.command;
  const direct = value => value.pid === 80;
  const nodeDisplay = (pin, current) => pin.command.startsWith('/node ') && current.command === '(node)';
  return { root, pins, helpers, ipc, rows, direct, nodeDisplay };
}
function register(f) {
  return enrolledChrome(f.ipc, runId, runtime, f.pins, f.helpers, { ino: 1, dev: 2, uid: 501 }, '2026-11-11T11:00:01Z');
}

test('one census revokes known browser/helpers even with a Node parent placeholder and full sibling', () => {
  const f = fixture(), tracker = new ChromeExitTracker();
  Object.assign(f.rows.get(102), f.pins.get(102).lastLive);
  const enrollment = register(f);
  assert.ok(canRetireChrome(enrollment, f.rows, f.pins, f.direct, f.nodeDisplay));
  assert.equal(tracker.retire(enrollment, f.rows, f.pins, f.helpers, 1), true);
  const first = tracker.observe(f.rows, 1);
  assert.deepEqual([...first.pending].sort(), [100, 101, 102]);
  assert.deepEqual([...first.failures], []);
  assert.equal(tracker.groups.has(100), true);
  for (const pid of [100, 101, 102]) f.rows.delete(pid);
  const later = tracker.observe(f.rows, 2);
  assert.equal(later.pending.size, 0);
  assert.equal(later.failures.size, 0);
  assert.equal(tracker.transitions.filter(value => value.kind === 'chrome_exit_confirmed').length, 3);
});

for (const mode of ['run', 'argv', 'profile', 'kernel', 'chain', 'metadata']) test('unregistered Chrome retirement is refused for ' + mode, () => {
  const f = fixture();
  if (mode === 'run') f.ipc.run_id = 'foreign';
  if (mode === 'argv') f.ipc.browser_enrollment_observation.command_sha256 = '0'.repeat(64);
  if (mode === 'profile') f.ipc.candidate.profile = '/foreign/profile';
  if (mode === 'kernel') f.ipc.lease.kernel.pid = 999;
  if (mode === 'chain') f.ipc.browser_enrollment_observation.owned_chain = [100, 80];
  if (mode === 'metadata') f.helpers[0].current = () => false;
  const enrollment = register(f);
  assert.ok(!enrollment || !canRetireChrome(enrollment, f.rows, f.pins, f.direct, f.nodeDisplay));
});

for (const field of ['parent', 'group', 'started', 'command', 'uid']) test('changed current browser ' + field + ' cannot enter pending exit', () => {
  const f = fixture();
  f.rows.get(100)[field] = field === 'parent' || field === 'group' ? 999 : 'foreign';
  const enrollment = register(f);
  assert.equal(canRetireChrome(enrollment, f.rows, f.pins, f.direct, f.nodeDisplay), false);
});

for (const mode of ['placeholder', 'full-again', 'reuse', 'new-child', 'new-group-member']) test('next census rejects ' + mode, () => {
  const f = fixture(), tracker = new ChromeExitTracker(), enrollment = register(f);
  assert.ok(tracker.retire(enrollment, f.rows, f.pins, f.helpers, 1));
  if (mode === 'full-again') Object.assign(f.rows.get(100), { command: f.root.command, identity: f.root.identity });
  if (mode === 'reuse') f.rows.get(100).started = 'new-birth';
  if (mode === 'new-child' || mode === 'new-group-member') {
    for (const pid of [100, 101, 102]) f.rows.delete(pid);
    f.rows.set(103, { pid: 103, parent: mode === 'new-child' ? 102 : 1, group: mode === 'new-child' ? 103 : 100, state: 'S' });
  }
  const result = tracker.observe(f.rows, 2);
  assert.ok(result.failures.size > 0);
  assert.ok(result.pending.size > 0);
  assert.ok(result.blocked.has(mode.startsWith('new-') ? 103 : 100));
});

test('stable zombies resolve but later PID reuse stays revoked', () => {
  const f = fixture(), tracker = new ChromeExitTracker(), enrollment = register(f);
  assert.ok(tracker.retire(enrollment, f.rows, f.pins, f.helpers, 1));
  for (const pid of [100, 101, 102]) f.rows.get(pid).state = 'Z';
  assert.equal(tracker.observe(f.rows, 2).pending.size, 0);
  f.rows.get(100).state = 'S';
  f.rows.get(100).started = 'new-birth';
  assert.ok(tracker.observe(f.rows, 3).failures.has(100));
});

test('acquisition requires a prior full census, never a closing or foreign-chain table', () => {
  const f = fixture(), enrollment = register(f);
  assert.equal(canAcquireChrome(enrollment, f.rows, f.pins, f.direct), false);
  const fullRows = new Map([...f.pins].map(([pid, pin]) => [pid, { ...pin.lastLive }]));
  assert.equal(canAcquireChrome(enrollment, fullRows, f.pins, f.direct), true);
  fullRows.get(90).identity = 'foreign node argv';
  assert.equal(canAcquireChrome(enrollment, fullRows, f.pins, f.direct), false);
});
for (const mode of ['completed', 'revoked', 'candidate-pid', 'kernel-verification', 'substring-names', 'future-enrollment', 'profile-device', 'profile-owner']) test('registration refuses ' + mode, () => {
  const f = fixture();
  if (mode === 'completed') f.ipc.state = 'complete';
  if (mode === 'revoked') f.ipc.lease.revoked = true;
  if (mode === 'candidate-pid') f.ipc.candidate.pid = 999;
  if (mode === 'kernel-verification') f.ipc.endpoint_observation.verification = 'metadata-only';
  if (mode === 'substring-names') f.ipc.endpoint_observation.acceptedKernelNames = '/other/owned/socket';
  if (mode === 'future-enrollment') f.ipc.lease.enrolled_at = '2026-11-11T11:00:02Z';
  if (mode === 'profile-device') f.ipc.lease.profile.dev = 9;
  if (mode === 'profile-owner') f.ipc.lease.profile.uid = 9;
  assert.equal(register(f), null);
});
test('cross-group unknown child suppresses that PGID without declaring it owned', () => {
  const f = fixture(), tracker = new ChromeExitTracker();
  assert.ok(tracker.retire(register(f), f.rows, f.pins, f.helpers, 1));
  f.rows.set(103, { pid: 103, parent: 101, group: 200, state: 'S' });
  const observed = tracker.observe(f.rows, 1);
  assert.ok(observed.failures.has(103));
  assert.ok(tracker.signalSuppressedGroups.has(200));
  assert.equal(tracker.groups.has(200), false);
});

test('bounded diagnostics preserve every pending descendant and its final confirmation', () => {
  const f = fixture(), tracker = new ChromeExitTracker();
  for (let pid = 103; pid < 143; pid++) {
    const row = { ...f.pins.get(101).lastLive, pid };
    f.pins.set(pid, { lastLive: row });
    f.rows.set(pid, { ...row });
  }
  assert.ok(tracker.retire(register(f), f.rows, f.pins, f.helpers, 1));
  assert.equal(tracker.observe(f.rows, 1).pending.size, 43);
  for (const [pid, row] of f.rows) if (row.group === 100) f.rows.delete(pid);
  const final = tracker.observe(f.rows, 2);
  assert.equal(final.pending.size, 0);
  assert.equal(final.failures.size, 0);
  assert.ok(tracker.transitions.length <= 32);
  assert.equal(tracker.transitionsTruncated, true);
  assert.ok(tracker.signalSuppressedGroups.has(100));
});

for (const mode of ['absence', 'third-absence', 'persistent', 'repeated', 'expired-replay', 'deadline', 'rolling-deadline', 'full-again', 'uid', 'parent', 'group', 'birth', 'display', 'zombie', 'parent-missing', 'parent-display', 'current', 'profile', 'overlap', 'stale', 'failed', 'unreaped', 'parse', 'signal', 'errno', 'old-query', 'legacy-first']) test(`bounded selected natural exit ${mode}`, t => {
  let clock = 1000;
  t.mock.method(performance, 'now', () => clock);
  const f = fixture(), original = { ...f.pins.get(101).lastLive, uid: 501 }, parent = { ...f.root, uid: 501 };
  let current = true, profile = true;
  const tracker = new SelectedBinaryExitTracker('darwin', 501);
  const query = (id, time) => ({ id, phase: 'monitor', started_monotonic_ms: time - 1, closed_monotonic_ms: time,
    parse_result: 'parsed', status: 0, signal: null, errno: null, reaped: true });
  tracker.capture(original, { kind: 'chrome-helper', display: '(Google Chrome He)', states: ['S'], naturalExitStates: ['U'],
    chain: [parent], current: () => current, naturalCurrent: () => profile }, query(1, 990), 'monitor');
  const display = { ...original, command: '(Google Chrome He)', state: 'U' };
  const rows = new Map([[parent.pid, parent], [original.pid, mode === 'legacy-first' ? { ...display, state: 'S' } : display]]);
  const candidate = query(2, 1000);
  assert.equal(tracker.inspect(original.pid, rows, candidate, 'monitor'), 'pending');
  if (mode === 'legacy-first') rows.set(original.pid, display);
  clock = 1100;
  if (['third-absence', 'persistent', 'rolling-deadline', 'old-query'].includes(mode)) {
    assert.equal(tracker.inspect(original.pid, rows, query(3, clock), 'monitor'), 'pending');
    clock = 1200;
    assert.equal(tracker.inspect(original.pid, rows, query(4, clock), 'monitor'), 'pending');
    clock = mode === 'rolling-deadline' ? 1501 : 1300;
  }
  let next = query(5, clock);
  if (['absence', 'third-absence', 'deadline', 'overlap', 'stale', 'failed', 'unreaped', 'parse', 'signal', 'errno', 'parent-missing', 'parent-display', 'current', 'profile', 'rolling-deadline', 'old-query'].includes(mode)) rows.delete(original.pid);
  if (mode === 'full-again') rows.set(original.pid, original);
  for (const field of ['uid', 'parent', 'group']) if (mode === field) rows.set(original.pid, { ...display, [field]: display[field] + 1 });
  if (mode === 'birth') rows.set(original.pid, { ...display, started: 'another birth' });
  if (mode === 'display') rows.set(original.pid, { ...display, command: '(unknown)' });
  if (mode === 'zombie') rows.set(original.pid, { ...display, state: 'Z' });
  if (mode === 'parent-missing') rows.delete(parent.pid);
  if (mode === 'parent-display') rows.set(parent.pid, { ...parent, command: '(Google Chrome)' });
  if (mode === 'current') current = false;
  if (mode === 'profile') profile = false;
  if (mode === 'overlap') next.started_monotonic_ms = 1000;
  if (mode === 'stale') next = query(5, 599);
  if (mode === 'failed') next.status = 1;
  if (mode === 'unreaped') next.reaped = false;
  if (mode === 'parse') next.parse_result = 'failed';
  if (mode === 'signal') next.signal = 'SIGTERM';
  if (mode === 'errno') next.errno = 'ETIMEDOUT';
  if (['repeated', 'expired-replay', 'old-query'].includes(mode)) next = candidate;
  if (mode === 'expired-replay') clock = 1501;
  if (mode === 'deadline') { clock = 1501; next = query(5, clock); }
  const expected = ['absence', 'third-absence'].includes(mode) ? 'absent' : ['repeated', 'legacy-first'].includes(mode) ? 'pending' : 'rejected';
  assert.equal(tracker.inspect(original.pid, rows, next, 'monitor'), expected);
  for (const group of [original.pid, original.group, parent.group]) assert.ok(tracker.signalSuppressedGroups.has(group));
  if (expected === 'rejected') {
    rows.delete(original.pid); clock += 10;
    assert.equal(tracker.inspect(original.pid, rows, query(6, clock), 'monitor'), 'rejected');
  }
});

for (const mode of ['reused-confirmation-query', 'zombie-after-absence', 'live-after-absence']) test(`selected exit tombstone rejects ${mode}`, () => {
  const f = fixture(), original = { ...f.pins.get(101).lastLive, uid: 501 }, parent = { ...f.root, uid: 501 };
  const tracker = new SelectedBinaryExitTracker('darwin', 501), now = performance.now();
  const query = (id, offset) => ({ id, phase: 'monitor', started_monotonic_ms: now + offset, closed_monotonic_ms: now + offset + 1,
    parse_result: 'parsed', status: 0, signal: null, errno: null, reaped: true });
  tracker.capture(original, { kind: 'chrome-helper', display: '(Google Chrome He)', states: ['S'], chain: [parent], current: () => true }, query(1, -30), 'monitor');
  const rows = new Map([[parent.pid, parent], [original.pid, { ...original, command: '(Google Chrome He)' }]]);
  assert.equal(tracker.inspect(original.pid, rows, query(2, -20), 'monitor'), 'pending');
  rows.delete(original.pid);
  assert.equal(tracker.inspect(original.pid, rows, query(3, -10), 'monitor'), 'absent');
  if (mode === 'zombie-after-absence') rows.set(original.pid, { ...original, state: 'Z' });
  if (mode === 'live-after-absence') rows.set(original.pid, original);
  assert.equal(tracker.inspect(original.pid, rows, mode === 'reused-confirmation-query' ? query(3, -10) : query(4, -5), 'monitor'), 'rejected');
});
