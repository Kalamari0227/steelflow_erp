import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const NAMES = new Set(['SingletonLock', 'SingletonCookie', 'SingletonSocket']);
const VERSION_NAME = 'RunningChromeVersion';
const BUNDLE_INFO = path.join(path.dirname(CHROME), '..', 'Info.plist');
const digest = value => createHash('sha256').update(value).digest('hex');
const placeholderDiagnostics = new WeakMap();
const placeholderGuardNames = Object.freeze(['lease', 'profile', 'kernel', 'source', 'freshness', 'browser', 'profile_flags', 'launcher', 'chain', 'chain_end', 'headed']);
const inside = (root, target) => target.startsWith(`${root}${path.sep}`);
const identity = stat => ({ dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode, type: stat.isSymbolicLink() ? 'symlink' : stat.isSocket() ? 'socket' : stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other' });
const same = (left, right) => ['dev', 'ino', 'uid', 'mode', 'type'].every(key => left[key] === right[key]);

export class ChromeIpcError extends Error {
  constructor(code, message) { super(message); this.name = 'ChromeIpcError'; this.code = code; }
}
const reject = (code, message) => { throw new ChromeIpcError(code, message); };
async function statOrNull(target) {
  try { return await fs.lstat(target); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function ownedJson(file, maximum) {
  await components(path.dirname(file));
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.size < 1 || stat.size > maximum) reject('RECEIPT_FILE', 'Owned IPC receipt is unavailable or outside its bounds');
    const bytes = Buffer.alloc(maximum + 1); let length = 0;
    while (length < bytes.length) { const read = await handle.read(bytes, length, bytes.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
    if (length !== stat.size || length > maximum) reject('RECEIPT_CHANGED', 'Owned IPC receipt changed while being read');
    return JSON.parse(bytes.subarray(0, length).toString('utf8'));
  } finally { await handle.close(); }
}
async function components(target, directory = true) {
  const output = [];
  let current = path.parse(target).root;
  for (const part of path.relative(current, target).split(path.sep)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || current !== target && !stat.isDirectory() || current === target && directory && !stat.isDirectory()) reject('PATH_TYPE', 'IPC path has a symlink or invalid component');
    output.push({ path: current, ...identity(stat) });
  }
  return output;
}
async function checkComponents(pins) {
  for (const pin of pins) {
    const stat = await statOrNull(pin.path);
    if (!stat || !same(pin, identity(stat))) reject('COMPONENT_CHANGED', 'IPC path component identity changed');
  }
}
async function link(target, pin) {
  const stat = await fs.lstat(target);
  if (pin && !same(pin, identity(stat))) reject('MEMBER_CHANGED', 'Original enrolled IPC member identity changed');
  if (!stat.isSymbolicLink() || stat.uid !== process.getuid()) reject('LINK_TYPE', 'IPC member must be an owned symlink');
  const literal = await fs.readlink(target);
  if (pin && pin.literal !== literal) reject('MEMBER_CHANGED', 'Original enrolled IPC member literal changed');
  if (Buffer.byteLength(literal) > 1024) reject('LITERAL_LIMIT', 'IPC literal exceeds its fixed metadata bound');
  const after = await fs.lstat(target);
  if (!same(identity(stat), identity(after))) reject('LINK_CHANGED', 'IPC member changed during inspection');
  return { path: target, ...identity(stat), literal, bytes: Math.max(stat.size, Buffer.byteLength(literal)) + 128 };
}
function parseCensus(output) {
  const rows = new Map();
  for (const line of output.trim().split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(\d+)\s+(.*)$/);
    if (!match || rows.has(Number(match[1]))) reject('CENSUS_FORMAT', 'IPC ownership census is malformed');
    const row = { pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), state: match[4], started: match[5], uid: Number(match[6]), command: match[7] };
    if (!Number.isSafeInteger(row.pid) || row.pid < 1 || !Number.isSafeInteger(row.uid)) reject('CENSUS_FORMAT', 'IPC ownership census has an invalid PID or UID');
    rows.set(row.pid, row);
  }
  return rows;
}
function kernelSocket(output, pid, endpoints) {
  let currentPid, file;
  const matches = [];
  for (const field of output.split(/[\0\n]/).filter(Boolean)) {
    switch (field[0]) {
      case 'p': currentPid = Number(field.slice(1)); file = null; if (currentPid !== pid) reject('KERNEL_PID', 'Kernel socket query returned another PID'); break;
      case 'f': file = { fd: field.slice(1), type: null }; break;
      case 't': if (file) file.type = field.slice(1); break;
      case 'n': if (currentPid === pid && file?.type === 'unix' && endpoints.includes(field.slice(1))) matches.push({ pid, fd: file.fd, type: file.type, endpoint: field.slice(1) }); break;
      default: reject('KERNEL_FORMAT', 'Unexpected kernel socket metadata field');
    }
  }
  if (matches.length !== 1) reject('KERNEL_BINDING', 'Exact owned browser socket association is missing or ambiguous');
  return matches[0];
}

/** Created only by the allocating storage wrapper; never grants authority from environment flags. */
export class OwnedChromeIpc {
  constructor({ root, directory, runtime, evidence, qaEvidence, runId, launcher, command, onFailure }) {
    this.root = root; this.directory = directory; this.runtime = runtime; this.evidence = evidence; this.qaEvidence = qaEvidence;
    this.runId = runId; this.launcher = launcher; this.command = command; this.onFailure = onFailure;
    this.state = 'idle'; this.generation = 0; this.candidate = null; this.lease = null; this.active = null;
    this.receipt = { version: 1, run_id: runId, state: 'idle', helpers: [], accounting: [], failures: [], external_resources: [] };
    this.platform = null;
    this.absentMembers = new WeakSet();
  }
  get pending() { return this.state === 'pending'; }
  get failed() { return this.failure; }
  get externalBytes() { return this.lease?.externalBytes ?? this.endpoint?.bytes ?? 0; }
  assertCurrent(generation) {
    if (generation !== this.generation || this.failure || this.state !== 'pending' || performance.now() >= this.candidate.deadline) reject('ENROLLMENT_EXPIRED', 'IPC enrollment is no longer current');
  }
  fail(reason) {
    const error = reason instanceof Error ? reason : new ChromeIpcError('UNKNOWN', String(reason));
    if (this.failure) return;
    this.failure = error; this.state = 'failed'; this.generation += 1;
    this.receipt.failures.push({ code: error.code ?? error.name, message: error.message.slice(0, 512), at: new Date().toISOString() });
    clearTimeout(this.expiry); this.clearRefresh(); this.wake?.(); this.active?.cancel();
    this.onFailure(`Owned Chrome IPC verification failed: ${error.code ?? error.name}`);
  }
  captureWatchIdentity(query, rows, generation) {
    if (this.receipt.watch_identity_first || this.receipt.watch_identity_omitted) return;
    try {
      const expected = this.lease.browser, row = rows.get(expected.pid);
      const matches = Object.fromEntries(['pid', 'parent', 'group', 'started', 'uid'].map(key => [key, row?.[key] === expected[key]]));
      matches.all = Object.values(matches).every(Boolean);
      const bounded = value => typeof value === 'string' ? value.slice(0, 128) : value;
      const actual = { present: Boolean(row), pid: row?.pid, parent: row?.parent, group: row?.group, uid: row?.uid ?? null,
        started: bounded(row?.started), state: bounded(row?.state), zombie: row?.state.startsWith('Z') ?? false,
        executable_prefix: row?.command.startsWith(`${CHROME} `) ?? false };
      if (row && matches.all) {
        actual.command_bytes = Buffer.byteLength(row.command); actual.command_sha256 = digest(row.command);
        if (row.command === `(${path.basename(CHROME)})`) actual.safe_placeholder = `(${path.basename(CHROME)})`;
      }
      const sample = query.sample;
      const stored = placeholderDiagnostics.get(query), trace = stored?.owner === this && this.state === 'enrolled' && stored.data.generation === generation ? stored.data : null;
      const chain = Array.isArray(expected.owned_chain) ? expected.owned_chain.slice(0, 16) : [];
      const roles = Object.freeze({ browser: expected.pid, first_false: trace?.first_false?.pid ?? null, launcher: this.launcher.pid, headed: this.candidate?.phase?.pid ?? null, owner: process.pid, chain: Object.freeze(chain) });
      const critical = [...new Set([roles.browser, roles.first_false, roles.launcher, roles.headed].filter(Number.isSafeInteger))];
      const ids = [...new Set([...critical, roles.owner, ...chain])];
      const censusRows = ids.map(pid => {
        const current = rows.get(pid);
        return [pid, current ? [current.pid, current.parent, current.group, current.uid,
          current.started.slice(0, 64), current.state.slice(0, 32), digest(current.command), Buffer.byteLength(current.command),
          current.state.startsWith('Z') ? 'zombie' : current.command.length > 2 && current.command.startsWith('(') && current.command.endsWith(')') ? 'placeholder' : 'full',
          current.started.length > 64 || current.state.length > 32] : null];
      });
      const sameCensus = { roles, rows_truncated: false, chain_truncated: (expected.owned_chain?.length ?? 0) > 16,
        row_fields: Object.freeze(['pid', 'parent', 'group', 'uid', 'started', 'state', 'command_sha256', 'command_bytes', 'kind', 'text_truncated']),
        rows: censusRows };
      const pin = value => Object.freeze(['dev', 'ino', 'uid', 'mode', 'type'].map(key => bounded(value?.[key] ?? null)));
      const placeholder = Object.freeze({ same_watch_query: Boolean(trace),
        first_false: trace?.first_false ? Object.freeze({ ...trace.first_false }) : 'not_evaluated',
        first_thrown: trace?.first_thrown ? Object.freeze({ ...trace.first_thrown }) : null,
        guard_names: placeholderGuardNames,
        guard_passed: Object.freeze(trace ? { ...trace.guard_passed } : Object.fromEntries(placeholderGuardNames.map(name => [name, 'not_evaluated']))),
        guard_evaluations: Object.freeze(placeholderGuardNames.map(name => trace?.guard_evaluations[name] ?? 0)),
        freshness: trace?.freshness ? Object.freeze({ ...trace.freshness }) : 'not_evaluated' });
      const identifiers = Object.freeze({ candidate_pid: this.candidate?.pid ?? null,
        candidate_profile_sha256: typeof this.candidate?.profile === 'string' ? digest(this.candidate.profile) : null,
        profile_fields: Object.freeze(['dev', 'ino', 'uid', 'mode', 'type']), candidate_profile: pin(this.candidate?.profileIdentity), lease_profile: pin(this.lease.profile),
        kernel_pid: this.lease.kernel?.pid ?? null, kernel_type: bounded(this.lease.kernel?.type ?? null), kernel_fd: bounded(this.lease.kernel?.fd ?? null),
        original_chain_sha256: digest(JSON.stringify(expected.owned_chain_observations ?? [])),
        native_executable_pin: 'not_retained' });
      const extension = { version: 1, last_full_query_started_ms: this.lastFresh?.started_ms ?? null,
        placeholder_exit: placeholder, pin_identifiers: identifiers, same_census: sameCensus };
      const snapshot = { version: 1, run_id: this.runId, captured_at: new Date().toISOString(), captured_ms: performance.now(),
        watch_generation: generation, validation_generation: this.generation, state: this.state, failure_code: 'CHROME_IDENTITY',
        lease: Object.freeze({ enrolled_at: this.lease.enrolledAt, generation: this.lease.generation, revoked: this.lease.revoked ?? false }),
        expected: Object.freeze({ pid: expected.pid, parent: expected.parent, group: expected.group, started: bounded(expected.started), uid: expected.uid ?? null, command_sha256: digest(expected.command) }),
        actual: Object.freeze(actual), matches: Object.freeze(matches),
        helper: Object.freeze({ phase: sample.phase, pid: sample.pid, started_at: sample.started_at, started_ms: sample.started_ms,
          completed_ms: sample.started_ms + sample.duration_ms, duration_ms: sample.duration_ms, reaped: sample.reaped, exit_code: sample.exit_code, signal: sample.signal }),
        launcher: Object.freeze({ kind: 'allocated-qa-launcher', pid: this.launcher.pid, exit_code: this.launcher.exitCode, signal: this.launcher.signalCode }),
        watch_diagnostic_encoding: 'json-v1', watch_diagnostic: JSON.stringify(extension) };
      while (censusRows.length > critical.length && Buffer.byteLength(JSON.stringify(snapshot, null, 2)) > 4096) {
        censusRows.pop(); sameCensus.rows_truncated = true; snapshot.watch_diagnostic = JSON.stringify(extension);
      }
      Object.freeze(sameCensus);
      if (Buffer.byteLength(JSON.stringify(snapshot, null, 2)) > 4096) { this.receipt.watch_identity_omitted = 'snapshot_limit'; return; }
      this.receipt.watch_identity_first = Object.freeze(snapshot);
    } catch { this.receipt.watch_identity_omitted = 'capture_failed'; }
  }
  async persist(authorize = () => {}) {
    authorize();
    this.receipt.state = this.state;
    this.receipt.candidate = this.candidate ? { profile: this.candidate.profile, pid: this.candidate.pid, first_observed_ms: this.candidate.firstObserved, deadline_ms: this.candidate.deadline, members: [...this.candidate.members.values()] } : null;
    this.receipt.lease = this.lease ? { browser: this.lease.browser, profile: this.lease.profile, kernel: this.lease.kernel, enrolled_at: this.lease.enrolledAt, revoked: this.lease.revoked ?? false } : null;
    this.receipt.version_pin = this.versionPin ?? null;
    this.receipt.version_absent = this.versionAbsent ?? false;
    this.receipt.bundle_metadata = this.bundleMetadata ?? null;
    this.receipt.endpoint_observation = this.endpoint ? { verification: this.lease ? 'kernel_bound' : 'metadata_only_not_enrolled', ...this.endpoint } : null;
    const destination = path.join(this.evidence, 'owned-chrome-ipc.json');
    const temporary = `${destination}.${randomUUID()}.tmp`;
    let payload = `${JSON.stringify(this.receipt, null, 2)}\n`;
    if (Buffer.byteLength(payload) > 128 * 1024 && (this.receipt.watch_identity_first || this.receipt.watch_identity_omitted)) {
      const { watch_identity_first, watch_identity_omitted, ...base } = this.receipt;
      payload = `${JSON.stringify({ ...base, watch_identity_omitted: 'receipt_limit' }, null, 2)}\n`;
      if (Buffer.byteLength(payload) > 128 * 1024) {
        payload = `${JSON.stringify(base, null, 2)}\n`;
        if (!this.diagnosticOmissionReported) {
          this.diagnosticOmissionReported = true;
          try { console.error('Owned Chrome IPC watch diagnostic omitted: receipt_limit'); } catch {}
        }
      }
    }
    if (Buffer.byteLength(payload) > 128 * 1024) reject('RECEIPT_LIMIT', 'IPC receipt exceeds its bounded evidence size');
    this.persisting = (this.persisting ?? Promise.resolve()).then(async () => {
      try {
        authorize();
        await fs.writeFile(temporary, payload, { flag: 'wx', mode: 0o600 });
        authorize();
        await fs.rename(temporary, destination);
      }
      finally { authorize(); await fs.rm(temporary, { force: true }); }
    });
    await this.persisting;
  }
  async query(command, args, phase, deadline, limit = 2 * 1024 * 1024) {
    if (this.active) reject('HELPER_OVERLAP', 'IPC metadata helpers cannot overlap');
    const cap = Math.max(0, Math.min(500, Math.floor(deadline - performance.now() - 100)));
    if (cap < 1) reject('HELPER_BUDGET', 'IPC helper has no remaining execution and close budget');
    const started = performance.now(), sample = { phase, cap_ms: cap, started_at: new Date().toISOString(), started_ms: started, pid: null, reaped: false };
    this.receipt.helpers.push(sample);
    if (this.receipt.helpers.length > 64) { this.receipt.helpers.shift(); this.receipt.helpers_truncated = true; }
    return await new Promise((resolve, rejectPromise) => {
      const child = spawn(command, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      sample.pid = child.pid;
      const stdout = [], stderr = []; let bytes = 0, failure, settled = false, executionTimer, closeTimer;
      const settle = (error, value) => { if (settled) return; settled = true; if (error) rejectPromise(error); else resolve(value); };
      const cancel = () => {
        failure ??= new ChromeIpcError('HELPER_CANCELLED', `IPC ${phase} helper cancelled`);
        if (child.exitCode === null && child.signalCode === null) {
          try { sample.kill_sent = child.kill('SIGKILL'); }
          catch (error) { sample.kill_error = error.code ?? error.name; }
        }
      };
      this.active = { child, cancel, sample };
      const data = (destination, chunk) => {
        bytes += chunk.length;
        if (bytes > limit) { failure = new ChromeIpcError('HELPER_OUTPUT', 'IPC helper output bound exceeded'); cancel(); }
        else destination.push(chunk);
      };
      child.stdout.on('data', chunk => data(stdout, chunk)); child.stderr.on('data', chunk => data(stderr, chunk));
      child.once('error', error => { failure = error; });
      child.once('close', (code, signal) => {
        clearTimeout(executionTimer); clearTimeout(closeTimer); sample.reaped = true; sample.exit_code = code; sample.signal = signal; sample.duration_ms = performance.now() - started;
        if (this.active?.child === child) this.active = null;
        if (code !== 0) failure ??= new ChromeIpcError('HELPER_FAILED', `IPC ${phase} helper failed (${code ?? signal})`);
        sample.error = failure?.code ?? null;
        if (stderr.length) sample.stderr = Buffer.concat(stderr).toString('utf8').slice(0, 512);
        settle(failure, { stdout: Buffer.concat(stdout).toString('utf8'), sample: Object.freeze({ ...sample }) });
      });
      executionTimer = setTimeout(() => { failure = new ChromeIpcError('HELPER_TIMEOUT', `IPC ${phase} helper exceeded ${cap}ms`); cancel(); }, cap);
      closeTimer = setTimeout(() => { failure ??= new ChromeIpcError('HELPER_UNREAPED', `IPC ${phase} helper close unverified`); sample.error = failure.code; cancel(); settle(failure); }, Math.max(0, deadline - performance.now()));
    });
  }
  async platformRoot(deadline) {
    if (this.platform) return this.platform;
    const literal = (await this.query('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], 'platform-temp-root', deadline, 4096)).stdout.trim();
    if (!path.isAbsolute(literal) || literal.includes('\0')) reject('PLATFORM_ROOT', 'Platform temp root is unavailable');
    const canonical = await fs.realpath(literal);
    const pins = await components(canonical), stat = await fs.lstat(canonical);
    if (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) reject('PLATFORM_ROOT', 'Platform temp root is not private to this user');
    this.platform = { literal: path.resolve(literal), canonical, pins, provenance: '/usr/bin/getconf DARWIN_USER_TEMP_DIR' };
    return this.platform;
  }
  async profileMembers(profile) {
    const members = new Map();
    for (const name of NAMES) if (await statOrNull(path.join(profile, name))) members.set(name, await link(path.join(profile, name)));
    if (!members.has('SingletonLock')) reject('LOCK_REQUIRED', 'IPC candidate has no exact profile lock');
    if ([...members.values()].reduce((bytes, item) => bytes + Buffer.byteLength(item.literal), 0) > 2048) reject('METADATA_LIMIT', 'IPC aggregate literal bound exceeded');
    const lock = members.get('SingletonLock').literal, match = lock.match(new RegExp(`^${hostname().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)$`));
    const pid = match ? Number(match[1]) : 0;
    if (!Number.isSafeInteger(pid) || pid < 2 || pid > 2147483647) reject('LOCK_PID', 'IPC lock is not bound to this hostname and a valid PID');
    const cookie = members.get('SingletonCookie')?.literal;
    if (cookie !== undefined && (!/^\d{1,20}$/.test(cookie) || BigInt(cookie) > 18446744073709551615n)) reject('COOKIE_FORMAT', 'IPC cookie is not a bounded decimal uint64');
    const socket = members.get('SingletonSocket')?.literal;
    if (socket !== undefined && (!path.isAbsolute(socket) || path.normalize(socket) !== socket || path.basename(socket) !== 'SingletonSocket')) reject('SOCKET_PATH', 'IPC socket literal is not a normalized absolute endpoint');
    return { members, pid };
  }
  async selectedVersion() {
    if (this.bundleMetadata) {
      await checkComponents(this.bundleMetadata.pins);
      const stat = await fs.lstat(BUNDLE_INFO);
      if (stat.size !== this.bundleMetadata.bytes || stat.mtimeMs !== this.bundleMetadata.mtime_ms || stat.ctimeMs !== this.bundleMetadata.ctime_ms) reject('CHROME_BUNDLE_CHANGED', 'Selected Chrome bundle metadata changed during the run');
      return this.bundleMetadata.version;
    }
    const pins = await components(BUNDLE_INFO, false), handle = await fs.open(BUNDLE_INFO, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || ![0, process.getuid()].includes(stat.uid) || stat.size < 1 || stat.size > 256 * 1024) reject('CHROME_BUNDLE_METADATA', 'Selected Chrome bundle metadata is outside its fixed bounds');
      const bytes = Buffer.alloc(stat.size + 1); let length = 0;
      while (length < bytes.length) { const row = await handle.read(bytes, length, bytes.length - length, null); if (!row.bytesRead) break; length += row.bytesRead; }
      const after = await handle.stat();
      if (length !== stat.size || !same(identity(stat), identity(after)) || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs) reject('CHROME_BUNDLE_CHANGED', 'Selected Chrome metadata changed while being read');
      const data = bytes.subarray(0, length), xml = data.toString('utf8');
      if (!Buffer.from(xml, 'utf8').equals(data) || !/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">\s*<plist version="1\.0">\s*<dict>[\s\S]*<\/dict>\s*<\/plist>\s*$/.test(xml)) reject('CHROME_BUNDLE_METADATA', 'Selected Chrome metadata is not the supported bounded XML plist shape');
      const document = xml.replace(/<!--[\s\S]*?-->/g, ''), stack = [], rootKeys = new Set(); let rootSeen = false;
      for (const tag of document.matchAll(/<[^>]*>/g)) {
        if (tag[0].startsWith('<?xml') || tag[0].startsWith('<!DOCTYPE')) continue;
        const parsed = tag[0].match(/^<(\/?)(plist|dict|array|key|string|integer|real|data|date|true|false)([^>]*)>$/);
        if (!parsed) reject('CHROME_BUNDLE_METADATA', 'Selected Chrome plist has unsupported markup');
        const [, closing, name, attributes] = parsed, selfClosing = attributes.trim() === '/';
        if (closing) {
          if (attributes.trim() || stack.pop() !== name) reject('CHROME_BUNDLE_METADATA', 'Selected Chrome plist tags are unbalanced');
        } else {
          if (attributes.trim() && !selfClosing && !(name === 'plist' && attributes.trim() === 'version="1.0"')) reject('CHROME_BUNDLE_METADATA', 'Selected Chrome plist attributes are unsupported');
          if (stack.length === 0) { if (rootSeen || name !== 'plist') reject('CHROME_BUNDLE_METADATA', 'Selected Chrome plist root is ambiguous'); rootSeen = true; }
          if (name === 'key' && stack.join('/') === 'plist/dict') rootKeys.add(tag.index);
          if (!selfClosing) stack.push(name);
        }
      }
      if (stack.length) reject('CHROME_BUNDLE_METADATA', 'Selected Chrome plist is incomplete');
      const field = key => {
        const values = [...document.matchAll(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`, 'g'))];
        if (values.length !== 1 || document.split(`<key>${key}</key>`).length !== 2 || !rootKeys.has(values[0].index)) reject('CHROME_BUNDLE_METADATA', 'Selected Chrome bundle field is missing, nested or ambiguous');
        return values[0][1];
      };
      const bundleId = field('CFBundleIdentifier'), version = field('CFBundleShortVersionString');
      if (bundleId !== 'com.google.Chrome' || !/^[0-9]+(?:\.[0-9]+){3}$/.test(version) || Buffer.byteLength(version + ':1') > 1024) reject('CHROME_BUNDLE_METADATA', 'Selected Chrome bundle ID or exact four-component version is invalid');
      await checkComponents(pins);
      this.bundleMetadata = { path: BUNDLE_INFO, bundle_id: bundleId, version, ...identity(stat), bytes: data.length, mtime_ms: stat.mtimeMs, ctime_ms: stat.ctimeMs, sha256: digest(data), pins };
      return version;
    } finally { await handle.close(); }
  }
  localPins() { return [...(this.candidate?.members.values() ?? []), ...(this.versionPin ? [this.versionPin] : [])]; }
  async knownMember({ candidate, lease, pin }, authorize) {
    const isVersion = path.basename(pin.path) === VERSION_NAME;
    const changed = isVersion ? 'CHROME_VERSION_CHANGED' : 'MEMBER_CHANGED';
    const reappeared = isVersion ? 'CHROME_VERSION_REAPPEARED' : 'MEMBER_CHANGED';
    const revoked = isVersion ? 'CHROME_VERSION_REVOKED' : 'MEMBER_REVOKED';
    const retired = () => this.absentMembers.has(pin) || isVersion && this.versionAbsent;
    const normalCleanup = () => lease.revoked && !this.failure && (
      this.state === 'exit-pending' && this.exitPending?.lease === lease && this.exitPending.candidate === candidate && this.exitPending.generation === this.generation
      || this.state === 'cleanup-only' && (authorize || this.launcher.exitCode !== null || this.launcher.signalCode !== null || this.receipt.browser_exit_observed_at));
    const context = () => {
      authorize?.();
      if (this.failure) throw this.failure;
      if (!lease || this.candidate !== candidate || this.lease !== lease || !isVersion && !same(candidate.profileIdentity, lease.profile)
          || pin.path !== path.join(candidate.profile, path.basename(pin.path))
          || (isVersion ? this.versionPin !== pin || pin.generation !== lease.generation : !NAMES.has(path.basename(pin.path)) || candidate.members.get(path.basename(pin.path)) !== pin))
        reject(revoked, 'Known IPC metadata lost its original enrolled context');
      if (this.state === 'enrolled') {
        if (lease.revoked || this.generation !== lease.generation || !Number.isFinite(this.lastFresh?.started_ms) || performance.now() - this.lastFresh.started_ms > 500) reject('LEASE_STALE', 'Known IPC metadata lacks its original fresh live lease');
      } else if (!normalCleanup()) reject(revoked, 'Known IPC metadata is outside normal enrolled cleanup');
    };
    const parent = async () => {
      const stat = await statOrNull(candidate.profile);
      if (stat) {
        if (!same(candidate.profileIdentity, identity(stat))) reject('COMPONENT_CHANGED', 'Known IPC profile identity changed');
        await checkComponents(candidate.pins);
      }
      else {
        if (!normalCleanup()) reject('COMPONENT_CHANGED', 'Known IPC profile disappeared outside normal cleanup');
        await checkComponents(candidate.pins.slice(0, -1));
        if (await statOrNull(candidate.profile)) reject('COMPONENT_CHANGED', 'Known IPC profile slot reappeared');
      }
    };
    const absent = async error => {
      context();
      await parent();
      if (await statOrNull(pin.path)) { if (error) throw error; reject(reappeared, 'Known IPC metadata reappeared after absence'); }
      await parent();
      if (await statOrNull(pin.path)) reject(reappeared, 'Known IPC metadata reappeared during absence confirmation');
      await parent(); context(); this.absentMembers.add(pin);
      if (isVersion) this.versionAbsent = true;
      return { ...pin, bytes: 0, absent: true };
    };
    context(); await parent();
    const stat = await statOrNull(pin.path);
    if (!stat) return await absent();
    if (retired()) reject(reappeared, 'Retired IPC metadata reappeared');
    if (!same(pin, identity(stat))) reject(changed, 'Known IPC metadata identity changed');
    const read = async () => {
      try { return await link(pin.path, pin); }
      catch (error) {
        if (error.code === 'ENOENT') return await absent(error);
        throw error;
      }
    };
    const current = await read();
    if (current.absent) return current;
    await parent(); context();
    const checked = await read();
    await parent(); context();
    if (!checked.absent && retired()) reject(reappeared, 'Retired IPC metadata reappeared before byte classification');
    return checked;
  }
  async knownSingletons({ candidate, lease }) {
    const members = new Map();
    for (const [name, pin] of candidate.members) {
      members.set(name, await this.knownMember({ candidate, lease, pin }));
    }
    return members;
  }
  async knownVersion(known) {
    await this.knownMember(known);
    await this.knownSingletons(known);
    return await this.knownMember(known);
  }
  async observeVersion(observed) {
    const known = { candidate: this.candidate, lease: this.lease, pin: this.versionPin };
    if (known.lease && known.pin && known.pin.generation === known.lease.generation) return await this.knownVersion(known);
    const target = path.join(this.candidate.profile, VERSION_NAME), stat = await statOrNull(target);
    if (!stat) { if (this.versionPin) this.versionAbsent = true; return null; }
    if (this.versionAbsent) reject('CHROME_VERSION_REAPPEARED', 'An absent version metadata pin reappeared');
    if (!this.versionPin && this.state !== 'pending' && this.state !== 'enrolled') reject('REVOKED_NEW_MEMBER', 'A revoked lease cannot enroll version metadata');
    if (observed.members.size !== 3 || [...observed.members.values()].some(member => member.absent)) reject('CHROME_VERSION_REQUIRED_SET', 'Version metadata requires the complete eligible singleton set');
    const generation = this.generation;
    const version = await this.selectedVersion(), current = await link(target);
    if (current.literal !== version + ':1') reject('CHROME_VERSION_MISMATCH', 'Profile version metadata differs from the selected Chrome bundle version');
    if ([...observed.members.values(), current].reduce((bytes, item) => bytes + Buffer.byteLength(item.literal), 0) > 2048) reject('METADATA_LIMIT', 'IPC aggregate literal bound exceeded');
    if (this.versionPin && (!same(this.versionPin, current) || this.versionPin.literal !== current.literal)) reject('CHROME_VERSION_CHANGED', 'Version metadata inode or literal changed');
    if (generation !== this.generation || this.failure || !['pending', 'enrolled'].includes(this.state)) reject('CHROME_VERSION_REVOKED', 'Version metadata observation lost its original lease generation');
    if (this.state === 'pending') this.assertCurrent(generation);
    else if (!this.lease || this.lease.revoked || this.lease.generation !== generation || performance.now() - this.lastFresh.started_ms > 500) reject('LEASE_STALE', 'Version metadata lacks the same fresh live browser lease');
    const checked = await link(target);
    if (!same(current, checked) || current.literal !== checked.literal) reject('CHROME_VERSION_CHANGED', 'Version metadata changed before pin commit');
    if (generation !== this.generation || this.failure || !['pending', 'enrolled'].includes(this.state)) reject('CHROME_VERSION_REVOKED', 'Version metadata generation changed before pin commit');
    if (this.state === 'pending') this.assertCurrent(generation);
    else if (performance.now() - this.lastFresh.started_ms > 500) reject('LEASE_STALE', 'Version metadata live observation expired before pin commit');
    this.versionPin ??= { ...checked, first_observed_at: new Date().toISOString(), first_observed_ms: performance.now(), generation };
    return checked;
  }
  async observe(target, stat) {
    const firstObserved = performance.now(), isVersion = path.basename(target) === VERSION_NAME;
    if (!stat.isSymbolicLink() || !NAMES.has(path.basename(target)) && !isVersion) return null;
    const profile = path.dirname(target), qaRoot = path.dirname(profile);
    if (!inside(this.runtime, profile) || path.dirname(qaRoot) !== this.runtime || !/^qa-[A-Za-z0-9]+$/.test(path.basename(qaRoot)) || !/^playwright_chromiumdev_profile-[A-Za-z0-9]+$/.test(path.basename(profile))) return null;
    try {
      if (this.failure) return null;
      if (isVersion && this.versionPin && this.lease && this.versionPin.generation === this.lease.generation) {
        if (profile !== this.candidate.profile) reject('SECOND_PROFILE', 'Known version metadata belongs to another profile');
        if (!same(this.versionPin, identity(stat))) reject('MEMBER_RACE', 'Scanned version metadata differs from its original enrolled pin');
        const known = await this.observeVersion({ members: this.candidate.members });
        if (!known || !same(known, identity(stat))) reject('MEMBER_RACE', 'Known version metadata identity differs from the scanned entry');
        return known.bytes;
      }
      if (!isVersion && this.lease && ['enrolled', 'cleanup-only', 'exit-pending'].includes(this.state)) {
        const known = { candidate: this.candidate, lease: this.lease, pin: this.candidate?.members.get(path.basename(target)) };
        if (profile !== known.candidate?.profile || !known.pin || target !== known.pin.path) reject('REVOKED_NEW_MEMBER', 'Enrolled IPC lease cannot classify a new object');
        if (!same(known.pin, identity(stat))) reject('MEMBER_RACE', 'Scanned IPC member differs from its original enrolled pin');
        const members = await this.knownSingletons(known);
        if (this.state === 'enrolled') {
          await this.observeVersion({ members, pid: known.candidate.pid });
          if (this.state === 'enrolled') this.endpoint = await this.endpointMetadata(this.platform);
        }
        return (await this.knownMember(known)).bytes;
      }
      if (this.state === 'cleanup-only' || this.state === 'exit-pending') {
        reject('REVOKED_NEW_MEMBER', 'Revoked IPC lease cannot classify a new object');
      }
      if (this.state === 'enrolled' && performance.now() - this.lastFresh.started_ms > 500) reject('LEASE_STALE', 'Chrome ownership observation exceeded its 500ms freshness bound');
      if (this.state !== 'cleanup-only' && (this.launcher.exitCode !== null || this.launcher.signalCode !== null)) reject('LAUNCHER_EXIT', 'QA launcher exited before IPC classification');
      const profileStat = await fs.lstat(profile);
      if (!profileStat.isDirectory() || profileStat.uid !== process.getuid() || (profileStat.mode & 0o077) !== 0) reject('PROFILE_PRIVATE', 'IPC profile must be a private owned directory');
      const pins = await components(profile);
      const observed = await this.profileMembers(profile);
      if (isVersion && !this.candidate && observed.members.size !== 3) reject('CHROME_VERSION_REQUIRED_SET', 'Version-first inspection requires all three eligible singleton members');
      if (!isVersion && (!observed.members.has(path.basename(target)) || !same(observed.members.get(path.basename(target)), identity(stat)))) reject('MEMBER_RACE', 'Observed IPC member changed');
      if (!this.candidate) {
        await this.verifyContext();
        const phase = await this.browserPhase();
        const now = firstObserved;
        this.candidate = { profile, profileIdentity: identity(profileStat), pins, pid: observed.pid, members: observed.members, phase, firstObserved: now, deadline: now + 1500 };
        this.state = 'pending'; const generation = ++this.generation;
        this.expiry = setTimeout(() => this.fail(new ChromeIpcError('ENROLLMENT_EXPIRED', 'IPC enrollment absolute deadline expired')), Math.max(0, this.candidate.deadline - performance.now()));
        await this.observeVersion(observed);
        this.verification = Promise.resolve().then(() => this.verify(generation)).catch(error => this.fail(error));
      } else {
        if (profile !== this.candidate.profile || observed.pid !== this.candidate.pid || !same(this.candidate.profileIdentity, identity(profileStat))) reject('SECOND_PROFILE', 'IPC profile/PID identity changed or a second profile appeared');
        await checkComponents(this.candidate.pins);
        for (const [name, pin] of this.candidate.members) {
          const current = observed.members.get(name);
          if (!current && this.state === 'cleanup-only') continue;
          if (!current || !same(pin, current) || current.literal !== pin.literal) reject('MEMBER_CHANGED', 'IPC member disappeared or changed before revocation');
        }
        for (const [name, current] of observed.members) if (!this.candidate.members.has(name)) {
          if (this.state !== 'pending') reject('MEMBER_CHANGED', 'IPC set grew after enrollment');
          this.candidate.members.set(name, current);
        }
        this.wake?.();
      }
      const version = await this.observeVersion(observed);
      if (isVersion && (!version || !same(version, identity(stat)))) reject('MEMBER_RACE', 'Observed version metadata changed');
      if (this.state === 'enrolled') this.endpoint = await this.endpointMetadata(this.platform);
      return isVersion ? version.bytes : observed.members.get(path.basename(target)).bytes;
    } catch (error) { this.fail(error); return null; }
  }
  async browserPhase() {
    const rows = await ownedJson(path.join(this.qaEvidence, 'processes.json'), 128 * 1024);
    if (!Array.isArray(rows)) reject('BROWSER_PHASE', 'Owned browser launch receipt must be a process journal');
    const headed = rows.filter(row => Number.isSafeInteger(row.pid) && row.command === process.execPath && Array.isArray(row.args) && row.args[0] === path.join(this.root, 'node_modules/@playwright/test/cli.js') && row.args.includes('--headed') && row.args.includes('--workers=1') && Number.isFinite(Date.parse(row.started_at)));
    if (headed.length !== 1) reject('BROWSER_PHASE', 'Exactly one owned headed browser launch is required');
    return { pid: headed[0].pid, started_at: headed[0].started_at, command_sha256: digest(`${headed[0].command} ${headed[0].args.join(' ')}`) };
  }
  async verifyContext() {
    if (this.directory !== path.join(this.root, '.artifacts', 'runs', this.runId) || this.runtime !== path.join(this.directory, 'runtime') || this.evidence !== path.join(this.directory, 'evidence') || !inside(this.evidence, this.qaEvidence)) reject('RUN_CONTEXT', 'IPC verifier is not attached to the allocated run');
    await components(this.directory);
    const file = path.join(this.directory, 'storage-run.json'), stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.size > 64 * 1024) reject('RUN_CONTEXT', 'IPC allocation marker is invalid');
    const marker = JSON.parse(await fs.readFile(file, 'utf8'));
    if (marker.version !== 1 || marker.runId !== this.runId || marker.ownerPid !== process.pid || marker.category !== 'manual' || marker.status !== 'running' || marker.finishedAt !== null
        || marker.ipcCleanupDelegation !== 'owned-chrome-r7' || JSON.stringify(marker.command) !== JSON.stringify(this.command)
        || path.resolve(this.root, this.command[1] ?? '') !== path.join(this.root, 'tools/qa/run.mjs') || this.command[2] !== 'browser') reject('RUN_CONTEXT', 'IPC marker does not authenticate the actual manual browser allocation');
  }
  ownedBrowser(rows, pinned) {
    const root = rows.get(this.launcher.pid), browser = rows.get(this.candidate.pid);
    if (!root || root.uid !== process.getuid() || root.parent !== process.pid || root.group !== this.launcher.pid || root.state.startsWith('Z') || this.launcher.exitCode !== null || this.launcher.signalCode !== null) reject('LAUNCHER_IDENTITY', 'IPC QA launcher ownership is unavailable');
    if (root.command !== `${process.execPath} ${this.command.slice(1).join(' ')}`) reject('LAUNCHER_COMMAND', 'IPC launcher executable or command differs from the allocated Node command');
    if (!browser || browser.state.startsWith('Z') || !browser.command.startsWith(`${CHROME} `)) reject('CHROME_IDENTITY', 'Selected live Chrome executable is unavailable');
    const flags = [...browser.command.matchAll(/(?:^|\s)--user-data-dir=([^\s]+)/g)];
    if (flags.length !== 1 || flags[0][1] !== this.candidate.profile) reject('PROFILE_BINDING', 'Chrome user-data-dir differs from the pinned managed profile');
    const chain = [], seen = new Set(); let row = browser;
    while (row && row.pid !== this.launcher.pid && !seen.has(row.pid)) {
      if (row.uid !== root.uid || row.state.startsWith('Z')) reject('CHROME_ANCESTRY', 'Chrome ancestry UID or live identity differs from the allocated owner');
      seen.add(row.pid); chain.push(row.pid); row = rows.get(row.parent);
    }
    if (!row || row.pid !== this.launcher.pid || !chain.includes(this.candidate.phase.pid)) reject('CHROME_ANCESTRY', 'Chrome lacks current owned headed-launch ancestry');
    const headed = rows.get(this.candidate.phase.pid);
    if (headed.pid === browser.pid || headed.pid === this.launcher.pid || headed.parent !== this.launcher.pid || headed.group !== headed.pid || headed.state.startsWith('Z')
        || digest(headed.command) !== this.candidate.phase.command_sha256 || Math.abs(Date.parse(headed.started) - Date.parse(this.candidate.phase.started_at)) > 1000
        || !Number.isFinite(Date.parse(headed.started))) reject('HEADED_IDENTITY', 'Fresh headed-launch command, birth or direct ownership differs from its captured launch receipt');
    const observations = chain.map(pid => {
      const current = rows.get(pid);
      return { pid, parent: current.parent, group: current.group, uid: current.uid, started: current.started, command_sha256: digest(current.command) };
    });
    if (pinned && (['pid', 'parent', 'group', 'started', 'uid', 'command'].some(key => pinned[key] !== browser[key])
        || JSON.stringify(pinned.owned_chain_observations) !== JSON.stringify(observations))) reject('CHROME_CHANGED', 'Pinned Chrome or original parent-chain identity changed');
    return { ...browser, command_sha256: digest(browser.command), owned_chain: chain, owned_chain_observations: observations };
  }
  async endpointMetadata(platform) {
    const members = this.candidate.members, literal = members.get('SingletonSocket').literal;
    const roots = [platform.literal, platform.canonical];
    const base = roots.find(root => inside(root, literal));
    if (!base) reject('ENDPOINT_ROOT', 'Chrome endpoint is outside the platform-owned OS temp root');
    const relative = path.relative(base, literal), pieces = relative.split(path.sep);
    if (pieces.length !== 2 || !/^com\.google\.Chrome\.[A-Za-z0-9]+$/.test(pieces[0]) || pieces[1] !== 'SingletonSocket') reject('ENDPOINT_PATH', 'Chrome endpoint is not an exact private protocol child');
    const directory = path.join(platform.canonical, pieces[0]), socket = path.join(directory, pieces[1]);
    await checkComponents(platform.pins); const pins = await components(directory), stat = await fs.lstat(directory);
    if (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) reject('ENDPOINT_PRIVATE', 'Chrome endpoint directory is not private to this user');
    const names = await fs.readdir(directory);
    if (names.length !== 2 || !names.includes('SingletonSocket') || !names.includes('SingletonCookie')) reject('ENDPOINT_MEMBERS', 'Chrome endpoint has unknown or incomplete immediate entries');
    const socketStat = await fs.lstat(socket);
    if (!socketStat.isSocket() || socketStat.uid !== process.getuid()) reject('ENDPOINT_TYPE', 'Literal Chrome endpoint is not an owned Unix socket');
    const cookie = await link(path.join(directory, 'SingletonCookie'));
    if (cookie.literal !== members.get('SingletonCookie').literal) reject('ENDPOINT_COOKIE', 'Chrome endpoint cookie does not match the profile cookie');
    const result = { directory, directoryIdentity: identity(stat), socket: { path: socket, ...identity(socketStat) }, cookie, pins,
      acceptedKernelNames: [...new Set([literal, socket])], bytes: stat.size + socketStat.size + cookie.bytes + 256 };
    if (this.endpoint && (!same(this.endpoint.directoryIdentity, result.directoryIdentity) || !same(this.endpoint.socket, result.socket) || !same(this.endpoint.cookie, result.cookie) || this.endpoint.cookie.literal !== cookie.literal)) reject('ENDPOINT_CHANGED', 'Pinned Chrome endpoint metadata changed');
    return result;
  }
  async verify(generation) {
    const deadline = this.candidate.deadline;
    const platform = await this.platformRoot(deadline); this.assertCurrent(generation);
    const executablePins = await components(CHROME, false);
    if (executablePins.at(-1)?.type !== 'file') reject('CHROME_EXECUTABLE', 'Selected installed Chrome executable is not a real file');
    const beforeQuery = await this.query('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='], 'enroll-before', deadline);
    const before = this.ownedBrowser(parseCensus(beforeQuery.stdout));
    const workerPin = before.owned_chain_observations.find(row => row.pid === before.parent);
    let workerSource = null, workerPins = [];
    const selectedWorker = path.join(this.root, 'node_modules/playwright/lib/worker/workerProcessEntry.js');
    if (workerPin && JSON.stringify(before.owned_chain) === JSON.stringify([before.pid, workerPin.pid, this.candidate.phase.pid])) {
      let canonical;
      try { canonical = await fs.realpath(selectedWorker); }
      catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
      if (canonical) {
        workerPins = await components(canonical, false);
        if (workerPins.at(-1)?.type !== 'file') reject('WORKER_SOURCE', 'Selected canonical Playwright worker is not a real file');
        workerSource = Object.freeze({ path: canonical, sha256: digest(await fs.readFile(canonical)),
          command_sha256: digest(`${process.execPath} ${canonical}`), identity: Object.freeze(identity(await fs.lstat(canonical))) });
      }
    }
    this.receipt.browser_enrollment_observation = { ...before, query_started_ms: beforeQuery.sample.started_ms };
    while (this.candidate.members.size < 3) { this.assertCurrent(generation); await new Promise(resolve => { this.wake = resolve; }); this.wake = null; }
    this.assertCurrent(generation);
    this.endpoint = await this.endpointMetadata(platform);
    const kernel = kernelSocket((await this.query('/usr/sbin/lsof', ['-nP', '-a', '-p', String(before.pid), '-U', '-F0pftn'], 'enroll-kernel', deadline, 64 * 1024)).stdout, before.pid, this.endpoint.acceptedKernelNames);
    this.assertCurrent(generation);
    const afterQuery = await this.query('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='], 'enroll-after', deadline);
    const after = this.ownedBrowser(parseCensus(afterQuery.stdout), before);
    await checkComponents(this.candidate.pins);
    const current = await this.profileMembers(this.candidate.profile);
    for (const [name, pin] of this.candidate.members) if (!current.members.has(name) || !same(pin, current.members.get(name)) || pin.literal !== current.members.get(name).literal) reject('MEMBER_CHANGED', 'IPC member changed around kernel enrollment');
    await this.observeVersion(current);
    if (workerSource) {
      await checkComponents(workerPins);
      if (await fs.realpath(selectedWorker) !== workerSource.path || digest(await fs.readFile(workerSource.path)) !== workerSource.sha256)
        reject('WORKER_SOURCE_CHANGED', 'Selected canonical Playwright worker changed during enrollment');
    }
    this.endpoint = await this.endpointMetadata(platform); await checkComponents(executablePins); this.assertCurrent(generation);
    if (performance.now() - afterQuery.sample.started_ms > 500) reject('LEASE_STALE', 'Final Chrome ownership observation expired before lease commit');
    this.lease = { browser: after, profile: this.candidate.profileIdentity, kernel, externalBytes: this.endpoint.bytes, enrolledAt: new Date().toISOString(), generation };
    const workerMatched = Boolean(workerSource && workerPin?.command_sha256 === workerSource.command_sha256);
    this.lease.worker = workerMatched ? Object.freeze({ ...workerPin, source: workerSource }) : null;
    if (workerSource) this.receipt.worker_source = { ...workerSource, enrolled_match: workerMatched };
    this.lastFresh = afterQuery.sample;
    this.receipt.external_resources = [{ directory: this.endpoint.directory, socket: this.endpoint.socket, cookie: this.endpoint.cookie, platform_root: platform }];
    this.state = 'enrolled'; clearTimeout(this.expiry); await this.persist();
    this.scheduleRefresh(generation, this.lease);
  }
  placeholderExit(rows, query, generation) {
    const lease = this.lease, browser = rows.get(this.candidate.pid), root = rows.get(this.launcher.pid), pinned = lease?.browser;
    const data = { generation, guard_passed: Object.fromEntries(placeholderGuardNames.map(name => [name, 'not_evaluated'])),
      guard_evaluations: {}, first_false: null, first_thrown: null, freshness: null };
    if (query && (typeof query === 'object' || typeof query === 'function')) placeholderDiagnostics.set(query, { owner: this, data });
    const rejected = (name, operation, current) => {
      data.guard_evaluations[name] = (data.guard_evaluations[name] ?? 0) + 1;
      let result;
      try { result = operation(); }
      catch (error) { data.guard_passed[name] = 'threw'; data.first_thrown ??= { guard: name, pid: current?.pid ?? null }; throw error; }
      data.guard_passed[name] = !result;
      if (result && data.first_false === null) data.first_false = { guard: name, pid: current?.pid ?? null };
      return result;
    };
    const age = (now, started) => {
      const elapsed = now - started;
      data.freshness = { used_monotonic_ms: now, last_full_started_ms: started, age_ms: elapsed, threshold_ms: 500 };
      return elapsed;
    };
    if (rejected('lease', () => !lease || lease.revoked || generation !== this.generation || generation !== lease.generation || this.state !== 'enrolled')
        || rejected('profile', () => this.candidate.pid !== pinned.pid || !same(lease.profile, this.candidate.profileIdentity))
        || rejected('kernel', () => lease.kernel.pid !== pinned.pid || lease.kernel.type !== 'unix' || !lease.kernel.fd)
        || rejected('source', () => !pinned.command.startsWith(`${CHROME} `))
        || rejected('freshness', () => age(performance.now(), this.lastFresh.started_ms) > 500)
        || rejected('browser', () => !browser || browser.state.startsWith('Z') || browser.command !== `(${path.basename(CHROME)})`
          || ['pid', 'parent', 'group', 'started', 'uid'].some(key => browser[key] !== pinned[key]))) return false;
    const flags = [...pinned.command.matchAll(/(?:^|\s)--user-data-dir=([^\s]+)/g)];
    if (rejected('profile_flags', () => flags.length !== 1 || flags[0][1] !== this.candidate.profile)
        || rejected('launcher', () => !root || root.parent !== process.pid
          || root.uid !== pinned.uid || root.group !== this.launcher.pid || root.state.startsWith('Z') || this.launcher.exitCode !== null || this.launcher.signalCode !== null
          || root.command !== `${process.execPath} ${this.command.slice(1).join(' ')}`)) return false;
    const workerPin = pinned.owned_chain_observations?.find(value => value.pid === pinned.parent);
    const dualWorker = workerPin && lease.worker && rows.get(workerPin.pid)?.command === '(node)'
      && workerPin.parent === this.candidate.phase.pid && workerPin.command_sha256 === lease.worker.source.command_sha256
      && ['pid', 'parent', 'group', 'started', 'uid', 'command_sha256'].every(key => workerPin[key] === lease.worker[key])
      && JSON.stringify(pinned.owned_chain) === JSON.stringify([pinned.pid, workerPin.pid, this.candidate.phase.pid]) ? workerPin : null;
    const chain = [], seen = new Set(); let row = browser;
    while (row && row.pid !== this.launcher.pid && !seen.has(row.pid)) {
      const original = pinned.owned_chain_observations?.find(value => value.pid === row.pid);
      if (rejected('chain', () => row.state.startsWith('Z') || !original || ['pid', 'parent', 'group', 'started', 'uid'].some(key => row[key] !== original[key])
          || row.pid !== pinned.pid && digest(row.command) !== original.command_sha256 && !(row.pid === dualWorker?.pid && row.command === '(node)'), row)) return false;
      seen.add(row.pid); chain.push(row.pid); row = rows.get(row.parent);
    }
    if (rejected('chain_end', () => !row || row.pid !== this.launcher.pid || JSON.stringify(chain) !== JSON.stringify(pinned.owned_chain))) return false;
    const headed = rows.get(this.candidate.phase.pid);
    if (rejected('headed', () => !headed || headed.pid === browser.pid || headed.pid === this.launcher.pid || headed.parent !== this.launcher.pid || headed.group !== headed.pid
        || headed.state.startsWith('Z') || digest(headed.command) !== this.candidate.phase.command_sha256
        || Math.abs(Date.parse(headed.started) - Date.parse(this.candidate.phase.started_at)) > 1000 || !Number.isFinite(Date.parse(headed.started)))) return false;
    const pair = dualWorker ? Object.freeze([pinned, dualWorker].map(value => Object.freeze(Object.fromEntries(
      ['pid', 'parent', 'group', 'started', 'uid', 'command_sha256'].map(key => [key, value[key]]))))) : null;
    this.exitPending = { lease, candidate: this.candidate, generation, started_ms: query.sample.started_ms,
      pair, deadline_ms: query.sample.started_ms + 500, observation: { helper_pid: query.sample.pid, query_started_ms: query.sample.started_ms,
        query_completed_ms: query.sample.started_ms + query.sample.duration_ms } };
    lease.revoked = true; this.state = 'exit-pending'; this.clearRefresh();
    this.receipt.placeholder_observation = Object.freeze({ authority: 'revoked_pending_exit', exit_confirmed: false, generation,
      pid: pinned.pid, parent: pinned.parent, group: pinned.group, uid: pinned.uid, started: pinned.started, command_sha256: digest(browser.command),
      helper_pid: query.sample.pid, query_started_ms: query.sample.started_ms, query_duration_ms: query.sample.duration_ms,
      ...(pair ? { pending_pair: pair, worker_observation: Object.freeze({ ...dualWorker, state: rows.get(dualWorker.pid).state,
        original_command_sha256: dualWorker.command_sha256, command_sha256: digest(rows.get(dualWorker.pid).command) }) } : {}),
      chain_sha256: digest(JSON.stringify(chain)), chain: Object.freeze(chain.slice(0, 16).map(pid => { const current = rows.get(pid); return Object.freeze({ pid, parent: current.parent, group: current.group, uid: current.uid, started: current.started, state: current.state, command_sha256: digest(current.command), prior_intermediate_birth_pin: pid === this.candidate.phase.pid ? 'headed_launch_receipt' : pid === pinned.pid ? 'enrolled_browser' : 'enrolled_chain_observation' }); })), chain_truncated: chain.length > 16,
      last_full_query_started_ms: this.lastFresh.started_ms, observed_at: new Date().toISOString() });
    // Only this verified single Ss census can seed the 57e2 temporal transition.
    const sample = query.sample, completed = sample.started_ms + sample.duration_ms;
    if (!pair && browser.state === 'Ss' && lease.worker && workerPin
        && JSON.stringify(chain) === JSON.stringify([pinned.pid, workerPin.pid, this.candidate.phase.pid])
        && ['pid', 'parent', 'group', 'started', 'uid', 'command_sha256'].every(key => workerPin[key] === lease.worker[key])
        && workerPin.command_sha256 === lease.worker.source.command_sha256
        && Number.isSafeInteger(sample.pid) && sample.pid > 1 && sample.reaped === true && sample.exit_code === 0 && sample.signal === null && !sample.error
        && Number.isFinite(sample.started_ms) && Number.isFinite(sample.duration_ms) && sample.duration_ms >= 0 && completed <= performance.now()) {
      this.exitPending.single = { pins: this.singleExitPins(), launcher: this.launcher, rows: [root, ...chain.map(pid => rows.get(pid))].map(current =>
        Object.fromEntries(['pid', 'parent', 'group', 'started', 'uid', 'command'].map(key => [key, current[key]]))) };
    }
    return true;
  }
  singleExitPins() {
    return digest(JSON.stringify([this.lease, { ...this.candidate, members: [...this.candidate.members] }, this.lastFresh,
      this.launcher.pid, this.launcher.exitCode, this.launcher.signalCode, this.command]));
  }
  singleExitObservation(pending, query, previous = pending.observation) {
    const sample = query.sample, now = performance.now(), completed = sample.started_ms + sample.duration_ms;
    if (pending !== this.exitPending || pending.lease !== this.lease || pending.candidate !== this.candidate || this.failure
        || this.state !== 'exit-pending' || pending.generation !== this.generation || pending.generation !== this.lease.generation
        || !this.lease.revoked || !pending.single || pending.single.launcher !== this.launcher || pending.single.pins !== this.singleExitPins())
      reject('SINGLE_EXIT_REVOKED', 'Original single Chrome exit pins are no longer current');
    if (pending.deadline_ms !== pending.observation.query_started_ms + 500 || pending.started_ms !== pending.observation.query_started_ms
        || now < pending.started_ms || now >= pending.deadline_ms)
      reject('LEASE_STALE', 'Original single Chrome exit deadline expired');
    if (!Number.isSafeInteger(sample.pid) || sample.pid < 2 || sample.pid === previous.helper_pid || sample.pid === pending.observation.helper_pid
        || sample.reaped !== true || sample.exit_code !== 0 || sample.signal !== null || sample.error
        || !Number.isFinite(sample.started_ms) || !Number.isFinite(sample.duration_ms) || sample.duration_ms < 0
        || !Number.isFinite(previous.query_completed_ms) || sample.started_ms <= previous.query_started_ms || sample.started_ms < previous.query_completed_ms
        || completed > now || completed >= pending.deadline_ms)
      reject('SINGLE_EXIT_QUERY', 'A subsequent independent completed single Chrome census is required');
    return parseCensus(query.stdout);
  }
  pairExitObservation(pending, query, previous = pending.observation) {
    const sample = query.sample, now = performance.now(), completed = sample.started_ms + sample.duration_ms;
    if (pending !== this.exitPending || pending.lease !== this.lease || pending.candidate !== this.candidate
        || pending.generation !== this.lease.generation || !this.lease.revoked || !pending.pair)
      reject('PAIR_EXIT_REVOKED', 'Pending browser and worker pins are no longer current');
    if (!Number.isFinite(pending.started_ms) || !Number.isFinite(pending.deadline_ms) || pending.deadline_ms !== pending.observation.query_started_ms + 500
        || now - pending.started_ms < 0 || now - pending.started_ms > 500 || now >= pending.deadline_ms)
      reject('LEASE_STALE', 'Pending browser and worker exit observation expired');
    if (!Number.isSafeInteger(sample.pid) || sample.pid < 2 || sample.pid === previous.helper_pid || sample.pid === pending.observation.helper_pid
        || sample.reaped !== true || sample.exit_code !== 0 || sample.signal !== null || sample.error
        || !Number.isFinite(sample.started_ms) || !Number.isFinite(sample.duration_ms) || sample.duration_ms < 0
        || !Number.isFinite(previous.query_completed_ms) || sample.started_ms < previous.query_completed_ms
        || completed > now || completed >= pending.deadline_ms || now - sample.started_ms > 500)
      reject('PAIR_EXIT_QUERY', 'Independent fresh completed OS census is required for pending exit');
    const rows = parseCensus(query.stdout);
    const states = pending.pair.map(pin => {
      const row = rows.get(pin.pid);
      if (!row) return Object.freeze({ pid: pin.pid, state: 'absent' });
      if (previous.states?.some(value => value.pid === pin.pid && value.state === 'absent'))
        reject('PAIR_EXIT_REAPPEARED', 'An absent pending browser or worker reappeared');
      if (['pid', 'parent', 'group', 'started', 'uid'].some(key => row[key] !== pin[key]))
        reject('PAIR_EXIT_CHANGED', 'Pending browser or worker OS identity changed');
      if (!row.state.startsWith('Z')) reject('PAIR_EXIT_PRESENT', 'Pending browser or worker exit remains unconfirmed');
      return Object.freeze({ pid: pin.pid, state: 'zombie' });
    });
    return Object.freeze({ helper_pid: sample.pid, phase: sample.phase, query_started_ms: sample.started_ms,
      query_completed_ms: completed, observed_ms: now, states: Object.freeze(states) });
  }
  async confirmPairExit(query, deadline, authorize) {
    const pending = this.exitPending;
    authorize();
    const first = this.pairExitObservation(pending, query);
    this.receipt.placeholder_exit_queries = [first];
    const followup = await this.query('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='],
      'pair-exit-confirm', Math.min(deadline, pending.deadline_ms));
    authorize();
    const second = this.pairExitObservation(pending, followup, first);
    authorize();
    if (performance.now() >= Math.min(deadline, pending.deadline_ms)) reject('LEASE_STALE', 'Pending dual exit confirmation expired before commit');
    pending.confirmed = true;
    this.receipt.placeholder_exit_queries = [first, second];
    this.receipt.placeholder_resolution = { kind: 'dual-exit', exit_confirmed: true, generation: this.generation,
      confirmations: [first, second], observed_at: new Date().toISOString() };
    return followup;
  }
  clearRefresh() {
    clearTimeout(this.refresh?.timer); this.refresh = null;
  }
  scheduleRefresh(generation, lease) {
    if (generation !== this.generation || lease !== this.lease || lease.generation !== generation || lease.revoked || this.failure || this.state !== 'enrolled') return;
    const candidate = this.candidate;
    this.clearRefresh();
    const refresh = { timer: null };
    this.refresh = refresh;
    refresh.timer = setTimeout(() => {
      if (this.refresh !== refresh) return;
      this.refresh = null;
      if (generation !== this.generation || lease !== this.lease || candidate !== this.candidate || lease.revoked || this.failure || this.state !== 'enrolled') return;
      this.pulse();
    }, Math.max(0, this.lastFresh.started_ms + 100 - performance.now()));
  }
  pulse() {
    if (!['enrolled', 'exit-pending'].includes(this.state) || this.watch || this.active) return;
    this.clearRefresh();
    const freshness = this.state === 'exit-pending' ? this.exitPending.started_ms : this.lastFresh.started_ms;
    if (performance.now() - freshness > 500) { this.fail(new ChromeIpcError('LEASE_STALE', 'Chrome ownership observation expired')); return; }
    const generation = this.generation, lease = this.lease, candidate = this.candidate;
    const single = this.state === 'exit-pending' && this.exitPending.single ? this.exitPending : null;
    if (single) single.singleChecking = true;
    let verified = false;
    const watch = (async () => {
      const watchDeadline = this.state === 'exit-pending' && (this.exitPending.pair || single) ? this.exitPending.deadline_ms : performance.now() + 600;
      const query = await this.query('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='], 'lease-watch', watchDeadline);
      if (generation !== this.generation || lease !== this.lease || candidate !== this.candidate || this.failure || !['enrolled', 'exit-pending'].includes(this.state)) return;
      if (performance.now() - query.sample.started_ms > 500) reject('LEASE_STALE', 'Chrome ownership observation expired before watch commit');
      const resolving = this.state === 'exit-pending';
      if (resolving && (this.exitPending.generation !== generation || this.exitPending.lease !== this.lease || performance.now() - this.exitPending.started_ms > 500)) reject('LEASE_STALE', 'Pending Chrome exit observation expired');
      let rows = single ? this.singleExitObservation(single, query) : parseCensus(query.stdout), row = rows.get(this.lease.browser.pid);
      if (resolving && this.exitPending.pair) {
        const authorize = () => {
          if (generation !== this.generation || lease !== this.lease || candidate !== this.candidate || this.failure || this.state !== 'exit-pending')
            reject('PAIR_EXIT_REVOKED', 'Pending exit confirmation was cancelled');
        };
        await this.confirmPairExit(query, this.exitPending.deadline_ms, authorize);
        authorize();
        this.state = 'cleanup-only'; this.clearRefresh(); this.receipt.browser_exit_observed_at = new Date().toISOString();
        return;
      }
      if (single && row?.state === '?Es' && single.single.rows.every(pin => {
        const current = rows.get(pin.pid);
        return current && !current.state.startsWith('Z') && Object.keys(pin).every(key => current[key] === pin[key]);
      })) {
        const previous = { helper_pid: query.sample.pid, query_started_ms: query.sample.started_ms,
          query_completed_ms: query.sample.started_ms + query.sample.duration_ms };
        const followup = await this.query('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='],
          'single-exit-confirm', single.deadline_ms);
        rows = this.singleExitObservation(single, followup, previous); row = rows.get(lease.browser.pid);
        if (row && (!row.state.startsWith('Z') || ['pid', 'parent', 'group', 'started', 'uid'].some(key => row[key] !== lease.browser[key])))
          reject('CHROME_IDENTITY', 'Single Chrome exit remains unconfirmed after its one immediate observation');
        single.singleConfirmed = true;
        this.lease.revoked = true; this.state = 'cleanup-only'; this.clearRefresh(); this.receipt.browser_exit_observed_at = new Date().toISOString();
        this.receipt.placeholder_resolution = { kind: row ? 'zombie' : 'absent', helper_pid: followup.sample.pid,
          query_started_ms: followup.sample.started_ms, observed_at: this.receipt.browser_exit_observed_at };
        return;
      }
      if (!row || row.state.startsWith('Z') && ['pid', 'parent', 'group', 'started', 'uid'].every(key => row[key] === this.lease.browser[key])) {
        if (single) single.singleConfirmed = true;
        this.lease.revoked = true; this.state = 'cleanup-only'; this.clearRefresh(); this.receipt.browser_exit_observed_at = new Date().toISOString();
        if (resolving) this.receipt.placeholder_resolution = { kind: row ? 'zombie' : 'absent', helper_pid: query.sample.pid, query_started_ms: query.sample.started_ms, observed_at: this.receipt.browser_exit_observed_at };
      } else {
        try {
          if (resolving) reject('CHROME_IDENTITY', 'Revoked Chrome exit remains unconfirmed');
          if (this.placeholderExit(rows, query, generation)) return;
          this.ownedBrowser(rows, this.lease.browser);
        }
        catch (error) {
          if (error instanceof ChromeIpcError && error.code === 'CHROME_IDENTITY') this.captureWatchIdentity(query, rows, generation);
          throw error;
        }
        this.lastFresh = query.sample;
        verified = true;
      }
    })().catch(error => { if (generation === this.generation && lease === this.lease && candidate === this.candidate && ['enrolled', 'exit-pending'].includes(this.state)) this.fail(error); }).finally(() => {
      if (this.watch !== watch) return;
      this.watch = null;
      if (verified && candidate === this.candidate) this.scheduleRefresh(generation, lease);
    });
    this.watch = watch;
  }
  accounting(sample) {
    this.receipt.accounting.push({ ...sample, ipc_state: this.state, ipc_pending: this.pending, external_metadata_bytes: this.externalBytes });
    if (this.receipt.accounting.length > 64) this.receipt.accounting.shift();
    if (this.pending) { this.receipt.enrollment_accounting ??= []; if (this.receipt.enrollment_accounting.length < 16) this.receipt.enrollment_accounting.push({ ...sample }); }
  }
  cancel(reason) {
    this.clearRefresh();
    if (this.state === 'pending') this.fail(new ChromeIpcError('ENROLLMENT_CANCELLED', reason));
    else { this.generation += 1; this.active?.cancel(); if (this.lease) { this.lease.revoked = true; this.state = 'cleanup-only'; } }
  }
  async cleanupMember(target, stat) {
    if (!this.lease || !stat.isSymbolicLink()) return null;
    const pin = this.localPins().find(member => member.path === target);
    if (!pin || !same(pin, identity(stat))) return null;
    return (await this.knownMember({ candidate: this.candidate, lease: this.lease, pin })).bytes;
  }
  async closeHelper(deadline) {
    const active = this.active;
    if (!active) return true;
    active.cancel();
    const remaining = Math.max(0, deadline - performance.now());
    if (remaining > 0) await new Promise(resolve => {
      const timer = setTimeout(resolve, remaining);
      active.child.once('close', () => { clearTimeout(timer); resolve(); });
    });
    return active.sample.reaped;
  }
  async cleanup(deadline, verifyTree = async () => {}) {
    const wasPending = this.pending, candidate = this.candidate, lease = this.lease;
    this.cancel('QA launcher ended before IPC enrollment completed');
    const generation = this.generation;
    const authorize = () => {
      if (performance.now() >= deadline) reject('CLEANUP_DEADLINE', 'IPC cleanup shutdown deadline expired; preserving remaining objects');
      if (this.generation !== generation || this.candidate !== candidate || this.lease !== lease) reject('CLEANUP_CANCELLED', 'IPC cleanup authority was revoked; preserving remaining objects');
    };
    if (!await this.closeHelper(deadline)) { this.receipt.cleanup = { complete: false, reason: 'helper_close_unverified' }; await this.persist(); return false; }
    let settled = false, timer;
    await Promise.race([
      Promise.allSettled([this.verification, this.watch].filter(Boolean)).then(() => { settled = true; }),
      new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, deadline - performance.now())); }),
    ]);
    clearTimeout(timer);
    if (!settled) { this.receipt.cleanup = { complete: false, reason: 'verification_settle_unverified' }; await this.persist(); return false; }
    if (wasPending || this.failure && !this.lease) { this.receipt.cleanup = { complete: false, reason: 'unenrolled_resources' }; await this.persist(); return false; }
    try {
      if (this.exitPending?.singleChecking && !this.exitPending.singleConfirmed)
        reject('SINGLE_EXIT_UNCONFIRMED', 'An interrupted single Chrome exit observation cannot authorize final cleanup');
      const proof = await ownedJson(path.join(this.qaEvidence, 'cleanup.json'), 256 * 1024);
      const descendants = await ownedJson(path.join(this.qaEvidence, 'descendants.json'), 512 * 1024);
      const roots = await ownedJson(path.join(this.qaEvidence, 'processes.json'), 256 * 1024);
      const resources = await ownedJson(path.join(this.qaEvidence, 'resources.json'), 128 * 1024);
      const owner = await ownedJson(path.join(this.qaEvidence, '.qa-owner.json'), 4096);
      if (proof.storage_run_id !== this.runId || proof.storage_root !== this.directory || proof.evidence_root !== this.qaEvidence || proof.launcher_pid !== this.launcher.pid
          || resources.storage_run_id !== this.runId || resources.runtime !== proof.runtime_root || path.dirname(proof.runtime_root ?? '') !== this.runtime || !/^qa-[A-Za-z0-9]+$/.test(path.basename(proof.runtime_root ?? ''))
          || owner.pid !== this.launcher.pid || typeof owner.token !== 'string' || !/^[a-f0-9-]{36}$/.test(owner.token)) reject('RUNNER_ALLOCATION', 'Cleanup receipts do not belong to the actual allocated browser run');
      if (proof.complete !== true || proof.processes_complete !== true || proof.runtime_cleanup_delegated !== true || !Array.isArray(proof.stopped) || proof.stopped.length === 0
          || proof.stopped.some(row => row.terminated !== true || row.owned !== true || !Number.isSafeInteger(row.pid) || row.pid < 2)
          || descendants.complete !== true || descendants.owner_pid !== this.launcher.pid || descendants.storage_run_id !== this.runId || descendants.evidence_root !== this.qaEvidence
          || JSON.stringify(descendants.stopped) !== JSON.stringify(proof.stopped) || !Array.isArray(roots) || roots.length === 0
          || roots.some(root => !Number.isSafeInteger(root.pid) || !proof.stopped.some(row => row.pid === root.pid))) reject('RUNNER_CLEANUP', 'Runner root and descendant coverage is missing, truncated or unverified');
      if (this.exitPending?.pair?.some(pin => !proof.stopped.some(row => row.pid === pin.pid) || !descendants.stopped.some(row => row.pid === pin.pid)))
        reject('RUNNER_PAIR_COVERAGE', 'Authenticated runner cleanup does not cover every pending pair PID');
      authorize();
      const absenceDeadline = this.exitPending?.pair && !this.exitPending.confirmed ? Math.min(deadline, this.exitPending.deadline_ms) : deadline;
      const absence = await this.query('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='], 'cleanup-absence', absenceDeadline);
      authorize();
      let rows = parseCensus(absence.stdout);
      const ids = new Set([this.launcher.pid, ...(this.lease ? [this.lease.browser.pid] : []),
        ...(this.exitPending?.pair ?? []).map(pin => pin.pid), ...proof.stopped.map(row => row.pid)]);
      for (const pid of ids) if (rows.has(pid)) reject('CLEANUP_OWNER_PRESENT', 'An owned PID is still present or reused; IPC deletion is not authorized');
      if (this.exitPending?.pair && !this.exitPending.confirmed) {
        rows = parseCensus((await this.confirmPairExit(absence, deadline, authorize)).stdout);
        authorize();
        for (const pid of ids) if (rows.has(pid)) reject('CLEANUP_OWNER_PRESENT', 'An owned PID reappeared before IPC deletion');
      }
      if (this.exitPending && !this.receipt.placeholder_resolution) this.receipt.placeholder_resolution = { kind: 'final-absence', observed_at: new Date().toISOString() };
      this.receipt.cleanup = { complete: false, processes_complete: true, all_owned_pids_absent: [...ids] };
      await verifyTree();
      authorize();
      if (!this.candidate) { this.receipt.cleanup = { ...this.receipt.cleanup, complete: true, reason: 'no_ipc_candidate' }; this.state = 'complete'; await this.persist(authorize); authorize(); return true; }
      if (path.dirname(this.candidate.profile) !== proof.runtime_root) reject('RUNNER_RUNTIME', 'Browser profile does not match the runner runtime receipt');
      const removals = [];
      const profileStat = await statOrNull(this.candidate.profile);
      if (profileStat) {
        await checkComponents(this.candidate.pins);
        const versionStat = await statOrNull(path.join(this.candidate.profile, VERSION_NAME));
        if (versionStat && (!this.versionPin || this.versionAbsent)) reject('CLEANUP_UNKNOWN_VERSION', 'Unknown or reappeared profile version metadata is preserved');
        for (const pin of this.localPins()) {
          const current = await this.knownMember({ candidate, lease, pin }, authorize);
          if (current.absent) continue;
          removals.push(pin);
        }
      } else {
        for (const pin of this.localPins()) await this.knownMember({ candidate, lease, pin }, authorize);
      }
      const endpointStat = await statOrNull(this.endpoint.directory);
      if (endpointStat) {
        await checkComponents(this.endpoint.pins);
        const names = await fs.readdir(this.endpoint.directory);
        if (names.some(name => !['SingletonSocket', 'SingletonCookie'].includes(name))) reject('CLEANUP_UNKNOWN', 'Unknown external IPC entry is preserved');
        for (const pin of [this.endpoint.socket, this.endpoint.cookie]) {
          const stat = await statOrNull(pin.path); if (!stat) continue;
          if (!same(pin, identity(stat)) || pin.type === 'symlink' && (await fs.readlink(pin.path)) !== pin.literal) reject('CLEANUP_REPLACED', 'External IPC inode or literal changed; preserving it');
          removals.push(pin);
        }
      }
      // Validate the entire enrolled set before unlinking any exact object.
      const checkRetired = async () => {
        for (const pin of this.localPins()) if (this.absentMembers.has(pin) || pin === this.versionPin && this.versionAbsent) {
          await this.knownMember({ candidate, lease, pin }, authorize);
        }
      };
      await checkRetired();
      for (const pin of removals) {
        if (this.absentMembers.has(pin)) reject('CLEANUP_REPLACED', 'Retired IPC member reappeared before unlink');
        const stat = await fs.lstat(pin.path);
        if (!same(pin, identity(stat)) || pin.type === 'symlink' && await fs.readlink(pin.path) !== pin.literal) reject('CLEANUP_REPLACED', 'IPC object changed before unlink');
      }
      for (const pin of removals) {
        if (this.absentMembers.has(pin)) reject('CLEANUP_REPLACED', 'Retired IPC member reappeared at unlink');
        const stat = await fs.lstat(pin.path);
        if (!same(pin, identity(stat)) || pin.type === 'symlink' && await fs.readlink(pin.path) !== pin.literal) reject('CLEANUP_REPLACED', 'IPC object changed at unlink');
        authorize();
        await fs.unlink(pin.path);
      }
      if (endpointStat) { await checkComponents(this.endpoint.pins); authorize(); await fs.rmdir(this.endpoint.directory); }
      const externalAbsent = !await statOrNull(this.endpoint.directory);
      await checkRetired();
      authorize();
      this.receipt.cleanup = { ...this.receipt.cleanup, complete: true, exact_unlinked: removals.map(pin => ({ path: pin.path, dev: pin.dev, ino: pin.ino })), external_directory_absent: externalAbsent };
      this.state = 'complete'; this.lease.externalBytes = 0; await this.persist(authorize); authorize(); return true;
    } catch (error) {
      this.fail(error); this.receipt.cleanup = { ...this.receipt.cleanup, complete: false, reason: error.code ?? error.name }; await this.persist(); return false;
    }
  }
}
