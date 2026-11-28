import { spawn, execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync, readFileSync, readdirSync, lstatSync, existsSync, realpathSync, openSync, readSync, fstatSync, closeSync, accessSync, renameSync, rmSync, mkdtempSync, constants } from 'node:fs';
import { join, resolve, dirname, basename, isAbsolute } from 'node:path';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { assertAllowedPort, assertOwnedHealth, fingerprintDatabase, portAvailable, assertNoSymlink } from './ownership.mjs';
import { ChromeExitTracker, SelectedBinaryExitTracker, enrolledChrome, canAcquireChrome, canRetireChrome } from './chrome-exit.mjs';
import { ProfilesExitTracker } from './profiles-exit.mjs';

export const workspace = resolve(import.meta.dirname, '../..');
export function json(path, value) {
  assertNoSymlink(path);
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}
export function appendLog(path, value) {
  assertNoSymlink(path);
  if (existsSync(path) && lstatSync(path).nlink > 1) throw new Error('QA log must not be a hard link');
  appendFileSync(path, value, { flag: constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW });
}
export const hash = data => createHash('sha256').update(data).digest('hex');

export function snapshot(paths) {
  const entries = {};
  const visit = path => {
    if (!existsSync(path)) { entries[path] = null; return; }
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) { entries[path] = 'symlink'; return; }
    if (stat.isDirectory()) {
      for (const child of readdirSync(path).sort()) {
        if (!['.venv', '__pycache__', '.pytest_cache', 'node_modules'].includes(child)) visit(join(path, child));
      }
    } else if (stat.isFile()) entries[path] = { bytes: stat.size, sha256: hash(readFileSync(path)) };
  };
  paths.forEach(visit);
  return entries;
}

export function assertFrozenSnapshot(before, paths) {
  const after = snapshot(paths);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('Source changed during verification; rerun against frozen source');
  return after;
}

export function assertBrowserResults(result, discoveredCount) {
  if (result?.status !== 'passed' || !Number.isSafeInteger(discoveredCount) || discoveredCount < 1
      || !Array.isArray(result.tests) || result.tests.length !== discoveredCount
      || !Array.isArray(result.assertions) || result.assertions.length === 0 || result.assertion_count !== result.assertions.length
      || result.assertions.some(assertion => assertion.passed !== true)
      || result.tests.some(test => test.status !== 'passed' || test.expectedStatus !== 'passed' || test.retry !== 0
        || !result.assertions.some(assertion => JSON.stringify(assertion.test) === JSON.stringify(test.title)))) {
    throw new Error('Missing assertions, skipped, retried, forged, or nonpassing tests');
  }
}

function recorderFilePin(path, contents = true) {
  if (!isAbsolute(path) || realpathSync(path) !== path) throw new Error('Noncanonical recorder dependency');
  assertNoSymlink(path);
  const metadata = stat => Object.fromEntries(['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(stat[key])]));
  const before = lstatSync(path, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || ![0n, BigInt(process.getuid())].includes(before.uid) || before.size > 128n * 1024n * 1024n) throw new Error('Unsafe recorder dependency');
  const pin = { path, ...metadata(before) };
  if (!contents) return pin;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (JSON.stringify(metadata(fstatSync(fd, { bigint: true }))) !== JSON.stringify(metadata(before))) throw new Error('Recorder dependency changed before read');
    const data = readFileSync(fd);
    if (BigInt(data.length) !== before.size || JSON.stringify(recorderFilePin(path, false)) !== JSON.stringify(pin)) throw new Error('Recorder dependency changed during read');
    return { ...pin, sha256: hash(data) };
  } finally { closeSync(fd); }
}

// Serialized into a private, per-owner preload. OS ownership is established
// independently by the owner's census before these events gain any authority.
function recorderLifecyclePreload(config, approveOutput) {
  const fs = require('node:fs'), crypto = require('node:crypto'), cp = require('node:child_process');
  if (process.argv.length !== 2 || realpathSync(process.execPath) !== config.node || process.argv[1] !== config.worker) return;
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const workerInstance = crypto.randomUUID(), watched = new WeakMap(), active = new Map();
  const append = fs.appendFileSync.bind(fs), now = process.hrtime.bigint.bind(process.hrtime);
  const originalSpawn = cp.spawn, originalKill = cp.ChildProcess.prototype.kill, originalProcessKill = process.kill;
  const emit = (record, kind, data = {}) => {
    const payload = { ...record.base, seq: record.seq++, previous: record.previous, kind, at_ns: String(now()), ...data };
    const mac = crypto.createHmac('sha256', config.key).update(JSON.stringify(payload)).digest('hex');
    record.previous = mac;
    append(config.journal, JSON.stringify({ payload, mac }) + '\n', { flag: fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW });
  };
  const enrollment = record => {
    const path = join(config.directory, record.base.instance + '.enrollment.json');
    try {
      assertNoSymlink(path);
      const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o600 || stat.size > 16 * 1024) return null;
        const data = fs.readFileSync(fd), value = JSON.parse(data);
        return data.length === stat.size && value.token === config.token && value.instance === record.base.instance
          && value.recorder.pid === record.base.pid ? digest(data) : null;
      } finally { fs.closeSync(fd); }
    } catch { return null; }
  };
  cp.ChildProcess.prototype.kill = function (...args) {
    const record = watched.get(this);
    if (record) emit(record, 'kill');
    return Reflect.apply(originalKill, this, args);
  };
  process.kill = function (target, signal) {
    for (const [pid, record] of active) if ([pid, process.pid, process.ppid].includes(Math.abs(target))) emit(record, 'kill');
    return Reflect.apply(originalProcessKill, this, [target, signal]);
  };
  cp.spawn = function (file, args, options) {
    let output;
    if (file === config.binary.path && Array.isArray(args) && args.every(value => typeof value === 'string')
        && options?.detached === true && !options.shell && options.argv0 === undefined) {
      output = approveOutput([file, ...args].join(' '), { binary: config.binary }, config.evidence);
    }
    const child = Reflect.apply(originalSpawn, this, arguments);
    if (!output || child.spawnfile !== file || JSON.stringify(child.spawnargs) !== JSON.stringify([file, ...args])) return child;
    const record = { seq: 0, previous: '', base: { token: config.token, instance: crypto.randomUUID(), worker_instance: workerInstance,
      worker: process.pid, worker_parent: process.ppid, uid: process.getuid(), pid: child.pid,
      command_sha256: digest([file, ...args].join(' ')), output_sha256: digest(output), binary_sha256: config.binary.sha256 } };
    watched.set(child, record); active.set(child.pid, record);
    child.once('spawn', () => emit(record, 'spawn'));
    child.on('error', () => emit(record, 'error'));
    for (const kind of ['exit', 'close']) child.once(kind, (code, signal) => {
      emit(record, kind, { code, signal, handle_code: child.exitCode, handle_signal: child.signalCode, enrollment_sha256: enrollment(record) });
      if (kind === 'close') active.delete(child.pid);
    });
    return child;
  };
  require('node:module').syncBuiltinESMExports();
}

class RecorderLifecycleProofs {
  constructor(selection, evidence, stable) {
    this.selection = selection; this.evidence = evidence; this.sessions = []; this.records = new Map();
    this.signalled = new Set(); this.diagnostics = [];
    this.stable = stable;
  }
  noteSignal(target) { this.signalled.add(target); }
  prepare(runtime) {
    assertNoSymlink(runtime);
    if (realpathSync(runtime) !== runtime || lstatSync(runtime).uid !== process.getuid()) throw new Error('Unsafe recorder runtime');
    const directory = mkdtempSync(join(runtime, 'recorder-lifecycle-'));
    const journal = join(directory, 'events.jsonl'), preload = join(directory, 'observe.cjs');
    const session = { directory, journal, preload, key: randomBytes(32).toString('hex'), token: randomBytes(32).toString('hex'),
      created_ns: process.hrtime.bigint(), entries: new Map(), prefix: '', failed: false };
    writeFileSync(journal, '', { flag: 'wx', mode: 0o600 });
    const selection = this.selection;
    const config = { key: session.key, token: session.token, journal, directory, evidence: this.evidence, binary: selection.binary, worker: selection.worker, node: selection.node };
    const imports = `const {join,resolve,dirname,basename}=require('node:path');const {realpathSync,existsSync,lstatSync}=require('node:fs');const assertNoSymlink=${assertNoSymlink.toString()};\n`;
    writeFileSync(preload, `${imports}(${recorderLifecyclePreload.toString()})(${JSON.stringify(config)}, ${recorderOutput.toString()});\n`, { flag: 'wx', mode: 0o600 });
    session.sourcePin = recorderFilePin(preload);
    session.directoryPin = this.transportIdentity(directory, true);
    session.journalPin = this.transportIdentity(journal);
    this.sessions.push(session);
    return session;
  }
  transportIdentity(path, directory = false) {
    assertNoSymlink(path);
    const stat = lstatSync(path);
    if (!(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) || stat.uid !== process.getuid()
        || (stat.mode & 0o777) !== (directory ? 0o700 : 0o600)) throw new Error('Unsafe recorder lifecycle transport');
    return { dev: stat.dev, ino: stat.ino, uid: stat.uid, mode: stat.mode };
  }
  read() {
    for (const session of this.sessions) {
      if (session.failed) continue;
      try {
        if (JSON.stringify(recorderFilePin(session.preload)) !== JSON.stringify(session.sourcePin)
            || JSON.stringify(this.transportIdentity(session.directory, true)) !== JSON.stringify(session.directoryPin)
            || JSON.stringify(this.transportIdentity(session.journal)) !== JSON.stringify(session.journalPin)) throw new Error('Recorder transport changed');
        for (const record of this.records.values()) if (record.session === session
            && JSON.stringify(recorderFilePin(record.enrollmentPin.path)) !== JSON.stringify(record.enrollmentPin)) throw new Error('Recorder enrollment changed');
        const fd = openSync(session.journal, constants.O_RDONLY | constants.O_NOFOLLOW);
        let data;
        try {
          const before = fstatSync(fd);
          if (before.size > 256 * 1024 || before.nlink !== 1 || before.ino !== session.journalPin.ino || before.dev !== session.journalPin.dev) throw new Error('Unsafe recorder receipt');
          const buffer = Buffer.alloc(before.size + 1);
          const bytes = readSync(fd, buffer, 0, buffer.length, 0), after = fstatSync(fd);
          if (bytes !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error('Recorder receipt changed during read');
          data = buffer.subarray(0, bytes).toString('utf8');
          if (!Buffer.from(data).equals(buffer.subarray(0, bytes))) throw new Error('Malformed recorder receipt');
        } finally { closeSync(fd); }
        if (!data.startsWith(session.prefix) || data && !data.endsWith('\n')) throw new Error('Mutated recorder receipt');
        for (const line of data.slice(session.prefix.length).split('\n').filter(Boolean)) this.acceptEvent(session, JSON.parse(line));
        session.prefix = data;
      } catch (reason) { session.failed = true; session.failure = reason instanceof SyntaxError ? 'MALFORMED_JSON' : reason.code ?? 'RECORDER_TRANSPORT_INVALID'; }
      for (const record of this.records.values()) if (record.session === session) {
        const events = record.entry.events.map(value => value.payload);
        record.diagnostic.transport_valid = !session.failed;
        record.diagnostic.events = events.map(value => ({ kind: value.kind, at_ns: value.at_ns, code: value.code, signal: value.signal, enrollment_sha256: value.enrollment_sha256 }));
        const close = events.find(value => value.kind === 'close');
        if (close) record.diagnostic.close = { code: close.code, signal: close.signal, handle_code: close.handle_code, handle_signal: close.handle_signal };
      }
    }
  }
  acceptEvent(session, envelope) {
    const payload = envelope.payload;
    if (Object.keys(envelope).sort().join() !== 'mac,payload' || !payload || payload.token !== session.token
        || typeof envelope.mac !== 'string' || envelope.mac !== createHmac('sha256', session.key).update(JSON.stringify(payload)).digest('hex')) throw new Error('Unauthenticated recorder receipt');
    const baseKeys = ['token', 'instance', 'worker_instance', 'worker', 'worker_parent', 'uid', 'pid', 'command_sha256', 'output_sha256', 'binary_sha256'];
    const eventKeys = ['seq', 'previous', 'kind', 'at_ns', ...(['exit', 'close'].includes(payload.kind) ? ['code', 'signal', 'handle_code', 'handle_signal', 'enrollment_sha256'] : [])];
    if (Object.keys(payload).sort().join() !== [...baseKeys, ...eventKeys].sort().join()
        || !['spawn', 'exit', 'close', 'kill', 'error'].includes(payload.kind)
        || !['instance', 'worker_instance'].every(key => typeof payload[key] === 'string' && /^[a-f0-9-]{36}$/.test(payload[key]))
        || !['worker', 'worker_parent', 'pid', 'uid'].every(key => Number.isSafeInteger(payload[key]) && payload[key] >= (key === 'uid' ? 0 : 2))
        || !['command_sha256', 'output_sha256', 'binary_sha256'].every(key => typeof payload[key] === 'string' && /^[a-f0-9]{64}$/.test(payload[key]))
        || typeof payload.at_ns !== 'string' || !/^\d{1,24}$/.test(payload.at_ns)
        || BigInt(payload.at_ns) < session.created_ns || BigInt(payload.at_ns) > process.hrtime.bigint()) throw new Error('Malformed recorder lifecycle');
    const base = Object.fromEntries(baseKeys.map(key => [key, payload[key]]));
    let entry = session.entries.get(payload.instance);
    if (!entry) {
      if (session.entries.size >= 64 || payload.kind !== 'spawn' || payload.seq !== 0 || payload.previous !== ''
          || [...session.entries.values()].some(value => value.base.pid === payload.pid)) throw new Error('Reused recorder instance');
      entry = { base, events: [] };
      session.entries.set(payload.instance, entry);
    }
    const previous = entry.events.at(-1);
    if (JSON.stringify(base) !== JSON.stringify(entry.base) || payload.seq !== entry.events.length
        || payload.previous !== (previous?.mac ?? '') || previous && BigInt(payload.at_ns) <= BigInt(previous.payload.at_ns)
        || entry.events.length >= 4 || previous && (payload.kind === 'spawn' || previous.payload.kind === 'close')
        || payload.kind === 'close' && previous?.payload.kind !== 'exit') throw new Error('Changed recorder instance or lifecycle');
    entry.events.push(envelope);
  }
  fresh(query, phase) {
    return query.parse_result === 'parsed' && query.status === 0 && query.signal === null && query.errno === null && query.reaped === true
      && phase === query.phase && Number.isSafeInteger(query.id) && query.id > 0
      && query.started_monotonic_ms <= query.closed_monotonic_ms && query.closed_monotonic_ms <= performance.now()
      && performance.now() - query.closed_monotonic_ms <= 500;
  }
  bind(selected, query, phase) {
    const row = selected?.original;
    if (!row || selected.kind !== 'ffmpeg' || selected.status !== 'live' || row.group !== row.pid || this.records.has(row.pid) || !this.fresh(query, phase)) return;
    for (const session of this.sessions) for (const entry of session.entries.values()) {
      const base = entry.base;
      if (session.failed || entry.events.length !== 1 || base.pid !== row.pid || base.worker !== row.parent || base.uid !== row.uid
          || base.worker_parent !== selected.chain[0]?.parent || session.anchorPid !== selected.chain.at(-1)?.pid
          || base.command_sha256 !== hash(row.command) || base.output_sha256 !== hash(recorderOutput(row.command, this.selection, this.evidence) ?? '')
          || base.binary_sha256 !== this.selection.binary.sha256 || !selected.current()
          || !query.started_hrtime_ns || BigInt(entry.events[0].payload.at_ns) > BigInt(query.started_hrtime_ns)) continue;
      const diagnostic = { pid: row.pid, parent: row.parent, group: row.group, uid: row.uid, started: row.started, worker: row.parent,
        instance_sha256: hash(base.instance), command_sha256: base.command_sha256, output_sha256: base.output_sha256,
        binary_sha256: base.binary_sha256, preload_sha256: session.sourcePin.sha256, bound_query: query.id, status: 'bound',
        instrumentation_installed: true, spawn_observed: true, owner_bound: true, rs_fallback_used: false };
      this.diagnostics.push(diagnostic);
      const enrollment = join(session.directory, base.instance + '.enrollment.json');
      const pinRow = value => ({ pid: value.pid, parent: value.parent, group: value.group, uid: value.uid, started: value.started, command_sha256: hash(value.command) });
      writeFileSync(enrollment, JSON.stringify({ token: session.token, instance: base.instance, recorder: pinRow(row), chain: selected.chain.map(pinRow),
        binary_sha256: base.binary_sha256, command_sha256: base.command_sha256, output_sha256: base.output_sha256, query: query.id }), { flag: 'wx', mode: 0o600 });
      const enrollmentPin = recorderFilePin(enrollment);
      diagnostic.enrollment_sha256 = enrollmentPin.sha256;
      this.records.set(row.pid, { selected, session, entry, enrollmentPin, original: { ...row }, first: query, status: 'bound', diagnostic });
    }
  }
  inspect(pid, rows, query, phase, members) {
    const record = this.records.get(pid);
    if (!record) return null;
    const { original, selected, entry, session } = record, row = rows.get(pid);
    const unsignalled = [original, ...selected.chain].every(value => !this.signalled.has(value.pid) && !this.signalled.has(-value.group));
    const events = entry.events.map(value => value.payload);
    const badEvent = events.some(value => ['kill', 'error'].includes(value.kind) || ['exit', 'close'].includes(value.kind)
      && (value.code !== 0 || value.signal !== null || value.handle_code !== 0 || value.handle_signal !== null || value.enrollment_sha256 !== record.enrollmentPin.sha256));
    const chain = selected.chain.every(parent => { const current = rows.get(parent.pid); return this.stable(current, parent) && current.identity === parent.identity && !current.state.startsWith('Z'); });
    const alone = members.length === 0;
    const later = previous => query.id > previous.id && query.started_monotonic_ms > previous.closed_monotonic_ms;
    const valid = !session.failed && !badEvent && unsignalled && alone && selected.current() && this.fresh(query, phase);
    const reject = () => {
      record.status = record.diagnostic.status = 'rejected'; record.diagnostic.rejected_query ??= query.id;
      record.diagnostic.rejection ??= session.failure ?? (!unsignalled ? 'OWNER_SIGNAL' : badEvent ? 'CHILD_LIFECYCLE' : !alone ? 'SURVIVING_MEMBER' : 'IDENTITY_OR_CENSUS');
      return 'rejected';
    };
    if (record.status === 'rejected' || !valid) return reject();
    if (record.status === 'confirmed') {
      if (!row && later(record.confirmed)) { record.confirmed = query; return 'absent'; }
      return reject();
    }
    if (!chain || !later(record.pending ?? record.first)) return reject();
    if (record.status === 'bound') {
      if (!this.stable(row, original)) return reject();
      record.status = record.diagnostic.status = 'pending'; record.pending = query; record.diagnostic.pending_query = query.id;
      record.diagnostic.rs_fallback_used = true; record.diagnostic.trigger_state = row.state;
      return 'pending';
    }
    if (!row && events.length === 3 && events.map(value => value.kind).join() === 'spawn,exit,close'
        && query.started_hrtime_ns && BigInt(events[2].at_ns) < BigInt(query.started_hrtime_ns)
        && query.closed_monotonic_ms - record.pending.closed_monotonic_ms <= 500) {
      record.status = record.diagnostic.status = 'confirmed'; record.confirmed = query;
      record.diagnostic.close = { code: events[2].code, signal: events[2].signal, handle_code: events[2].handle_code, handle_signal: events[2].handle_signal };
      record.diagnostic.events_sha256 = hash(JSON.stringify(entry.events));
      record.diagnostic.absence_query = query.id;
      return 'absent';
    }
    return reject();
  }
}

function selectedRecorderIdentity(root, env) {
  if (process.platform !== 'darwin' || env.PLAYWRIGHT_BROWSERS_PATH !== process.env.PLAYWRIGHT_BROWSERS_PATH) return null;
  try {
    const require = createRequire(join(root, 'package.json'));
    const bundle = require.resolve('playwright-core/lib/coreBundle');
    const registry = require(bundle).registry.registry;
    const selected = registry.findExecutable('ffmpeg');
    const binary = recorderFilePin(selected.executablePath());
    accessSync(binary.path, constants.X_OK);
    const corePackage = require.resolve('playwright-core/package.json');
    const playwrightPackage = require.resolve('playwright/package.json');
    const worker = realpathSync(join(dirname(playwrightPackage), 'lib/worker/workerProcessEntry.js'));
    const node = realpathSync(process.execPath), cli = join(root, 'node_modules/@playwright/test/cli.js');
    const dependencies = [...new Set([bundle, corePackage, join(dirname(corePackage), 'browsers.json'), playwrightPackage, worker, node, realpathSync(cli)])].map(path => recorderFilePin(path));
    const same = (pin, full) => JSON.stringify(recorderFilePin(pin.path, full)) === JSON.stringify(full ? pin : Object.fromEntries(Object.entries(pin).filter(([key]) => key !== 'sha256')));
    return { binary, worker, node, cli, revision: selected.revision, dependencies,
      current(full = false) {
        try {
          const current = registry.findExecutable('ffmpeg');
          accessSync(binary.path, constants.X_OK);
          return current.executablePath() === binary.path && current.revision === selected.revision
            && same(binary, full) && dependencies.every(pin => same(pin, false));
        } catch { return false; }
      } };
  } catch { return null; }
}

function recorderOutput(command, selection, evidence) {
  if (!selection || /[\s\x00-\x1f\x7f]/.test(selection.binary.path) || /[\x00-\x20\x7f]/.test(evidence)) return null;
  const tokens = command.split(' ');
  if (tokens.length !== 44 || tokens.some(token => !token || /[\s\x00-\x1f\x7f]/.test(token)) || tokens[0] !== selection.binary.path) return null;
  const fixed = '-loglevel error -f matroska -fpsprobesize 0 -probesize 32 -analyzeduration 0 -i pipe:0 -y -an -r FPS -c:v libvpx-vp9 -qmin 0 -qmax 50 -crf 8 -deadline realtime -cpu-used 8 -lag-in-frames 0 -b:v BITRATE -threads THREADS -tile-columns TILES -row-mt 1 -vf FILTER -metadata CREATION OUTPUT'.split(' ');
  const variables = new Set(['FPS', 'BITRATE', 'THREADS', 'TILES', 'FILTER', 'CREATION', 'OUTPUT']);
  if (fixed.some((token, index) => !variables.has(token) && tokens[index + 1] !== token)) return null;
  const value = name => tokens[fixed.indexOf(name) + 1];
  const fps = Number(value('FPS')), filter = value('FILTER').match(/^pad=([1-9]\d{0,3}):([1-9]\d{0,3}):0:0:gray,crop=\1:\2:0:0$/);
  if (!/^[1-9]\d{0,2}$/.test(value('FPS')) || fps > 120 || !filter) return null;
  const width = Number(filter[1]), height = Number(filter[2]);
  if (width > 8192 || height > 8192) return null;
  const scale = Math.max(1, width * height * fps / (800 * 450 * 25)), threads = Math.min(8, Math.ceil(scale / 4));
  if (value('BITRATE') !== `${Math.round(scale * 1000)}k` || value('THREADS') !== String(threads) || value('TILES') !== String(Math.ceil(Math.log2(threads)))) return null;
  const creation = value('CREATION').match(/^creation_time=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/);
  if (!creation || !Number.isFinite(Date.parse(creation[1])) || new Date(creation[1]).toISOString() !== creation[1]) return null;
  const output = value('OUTPUT'), results = join(evidence, 'test-results');
  if (resolve(output) !== output || dirname(dirname(output)) !== results || !/^\.playwright-artifacts-\d+$/.test(basename(dirname(output))) || !/^page@[a-f0-9]{32}\.webm$/.test(basename(output))) return null;
  try {
    assertNoSymlink(output);
    if (realpathSync(results) !== results || realpathSync(dirname(output)) !== dirname(output)) return null;
    if (existsSync(output)) {
      const stat = lstatSync(output);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid()) return null;
    }
    return output;
  } catch { return null; }
}

const selectedHelperRoles = [
  { role: 'base', executable: 'Google Chrome Helper (Aperitif)', id: 'com.google.Chrome.helper', type: 'utility' },
  { role: 'gpu', executable: 'Google Chrome Helper (Aperitif GPU)', id: 'com.google.Chrome.helper', type: 'gpu-process' },
  { role: 'renderer', executable: 'Google Chrome Helper (Aperitif Renderer)', id: 'com.google.Chrome.helper.renderer', type: 'renderer' },
  { role: 'alerts', executable: 'Google Chrome Helper (Aperitif Alerts)', id: 'com.google.Chrome.framework.AlertNotificationService', type: 'utility' },
];
function selectedHelperIdentity(role) {
  if (process.platform !== 'darwin') return null;
  const invalid = () => { throw Object.assign(new Error('Selected Chrome alert metadata is invalid or changed'), { code: 'CHROME_METADATA' }); };
  const file = (path, executable = false) => {
    if (realpathSync(path) !== path) invalid();
    const stat = lstatSync(path);
    if (!stat.isFile() || !executable && stat.nlink !== 1 || ![0, process.getuid()].includes(stat.uid)) invalid();
    if (executable) accessSync(path, constants.X_OK);
    return { path, executable, dev: stat.dev, ino: stat.ino, uid: stat.uid, nlink: stat.nlink, mode: stat.mode, bytes: stat.size, mtime_ms: stat.mtimeMs, ctime_ms: stat.ctimeMs };
  };
  const equal = (a, b) => ['dev', 'ino', 'uid', 'nlink', 'mode', 'bytes', 'mtime_ms', 'ctime_ms'].every(key => a[key] === b[key]);
  const plist = (path, keys) => {
    const pin = file(path), fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = fstatSync(fd);
      if (stat.dev !== pin.dev || stat.ino !== pin.ino || stat.size < 1 || stat.size > 256 * 1024) invalid();
      const buffer = Buffer.alloc(256 * 1024 + 1); let length = 0, read;
      while (length < buffer.length && (read = readSync(fd, buffer, length, buffer.length - length, null))) length += read;
      if (length !== stat.size || !equal(pin, file(path))) invalid();
      const data = buffer.subarray(0, length), xml = data.toString('utf8').replace(/<!--[\s\S]*?-->/g, '');
      if (!Buffer.from(data.toString('utf8')).equals(data) || !/^<\?xml[^?]*\?>\s*<!DOCTYPE plist[^>]*>\s*<plist version="1\.0">\s*<dict>[\s\S]*<\/dict>\s*<\/plist>\s*$/.test(xml)) invalid();
      const stack = [], rootKeys = new Set();
      for (const tag of xml.matchAll(/<[^>]*>/g)) {
        if (tag[0].startsWith('<?xml') || tag[0].startsWith('<!DOCTYPE')) continue;
        const part = tag[0].match(/^<(\/?)(plist|dict|array|key|string|integer|real|data|date|true|false)([^>]*)>$/);
        if (!part) invalid();
        const [, closing, name, attributes] = part, selfClosing = attributes.trim() === '/';
        if (closing) { if (attributes.trim() || stack.pop() !== name) invalid(); }
        else {
          if (attributes.trim() && !selfClosing && !(name === 'plist' && attributes.trim() === 'version="1.0"')) invalid();
          if (name === 'key' && stack.join('/') === 'plist/dict') rootKeys.add(tag.index);
          if (!selfClosing) stack.push(name);
        }
      }
      if (stack.length) invalid();
      const values = Object.fromEntries(keys.map(key => {
        const matches = [...xml.matchAll(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`, 'g'))];
        if (matches.length !== 1 || xml.split(`<key>${key}</key>`).length !== 2 || !rootKeys.has(matches[0].index)) invalid();
        return [key, matches[0][1]];
      }));
      return { pin: { ...pin, sha256: hash(data) }, values };
    } finally { closeSync(fd); }
  };
  try {
    const selectedApp = '/Applications/Google Chrome.app';
    if (realpathSync(selectedApp) !== selectedApp) invalid();
    const app = plist(join(selectedApp, 'Contents/Info.plist'), ['CFBundleIdentifier', 'CFBundleShortVersionString']);
    const version = app.values.CFBundleShortVersionString, executable = role.executable;
    if (app.values.CFBundleIdentifier !== 'com.google.Chrome' || !/^[0-9]+(?:\.[0-9]+){3}$/.test(version)) invalid();
    const contents = join(selectedApp, 'Contents/Frameworks/Google Chrome Framework.framework/Versions', version, `Helpers/${executable}.app/Contents`);
    const helper = plist(join(contents, 'Info.plist'), ['CFBundleIdentifier', 'CFBundleShortVersionString', 'CFBundleExecutable']);
    if (helper.values.CFBundleIdentifier !== role.id || helper.values.CFBundleShortVersionString !== version || helper.values.CFBundleExecutable !== executable) invalid();
    const binary = file(join(contents, 'MacOS', executable), true), browser = file(join(selectedApp, 'Contents/MacOS/Google Chrome'), true);
    const pins = [app.pin, helper.pin, binary, browser];
    return { role: role.role, executable: binary.path, browser: browser.path, prefix: binary.path + ' --type=' + role.type, display: `(${Buffer.from(executable, 'ascii').subarray(0, 16).toString('ascii')})`,
      provenance: { role: role.role, type: role.type, version, app: app.pin, helper: helper.pin, binary, browser },
      current: () => { try { return pins.every(pin => equal(pin, file(pin.path, pin.executable))); } catch { return false; } } };
  } catch (reason) {
    if (['CHROME_METADATA', 'ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG'].includes(reason.code)) return null;
    throw reason;
  }
}

export function processOwner(evidence, env, storageRun) {
  const recorderSelection = selectedRecorderIdentity(workspace, env);
  const helperIdentities = selectedHelperRoles.map(selectedHelperIdentity).filter(Boolean);
  const alertIdentity = helperIdentities.find(identity => identity.role === 'alerts');
  const canonicalNode = (() => {
    try {
      const node = realpathSync(process.execPath);
      return isAbsolute(node) && !/[\s\x00-\x1f\x7f]/.test(node) ? node : null;
    } catch (reason) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(reason.code)) return null;
      throw reason;
    }
  })();
  const selectedPython = join(workspace, 'backend/.venv/bin/python');
  const selectedEsbuild = (() => {
    try { return realpathSync(join(workspace, 'node_modules/@esbuild/darwin-arm64/bin/esbuild')); }
    catch (reason) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(reason.code)) return null;
      throw reason;
    }
  })();
  function nativeExecutablePin(command) {
    if (command !== process.execPath && command !== selectedPython && command !== selectedEsbuild) return null;
    const metadata = value => Object.fromEntries(['dev', 'ino', 'uid', 'gid', 'mode', 'nlink', 'size', 'mtimeNs', 'ctimeNs'].map(key => [key, String(value[key])]));
    try {
      const canonical = realpathSync(command), configured = lstatSync(command, { bigint: true }), binary = lstatSync(canonical, { bigint: true });
      if (!isAbsolute(command) || !isAbsolute(canonical) || !binary.isFile()) return null;
      accessSync(canonical, constants.X_OK);
      return { configured: command, canonical, configured_metadata: metadata(configured), binary_metadata: metadata(binary) };
    } catch (reason) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(reason.code)) return null;
      throw reason;
    }
  }
  const resources = [], identities = new Map(), queries = new Set(), pendingExits = new Set(), transitionKeys = new Set();
  const chromeExits = new ChromeExitTracker();
  const selectedExits = new SelectedBinaryExitTracker(process.platform, process.getuid());
  const recorderProofs = new RecorderLifecycleProofs(recorderSelection, evidence, (a, b) => !!a && stableFields(a, b));
  const profilesExits = new ProfilesExitTracker({ platform: process.platform, uid: process.getuid(), node: process.execPath, pin: recorderFilePin, nativePin: nativeExecutablePin,
    workspace, worker: recorderSelection?.worker });
  const chromeEnrollments = new Map();
  const esbuildExits = new Map(), esbuildSuppressedGroups = new Set();
  const recorderSuppressedGroups = new Set();
  const failureController = new AbortController();
  const inspection = { calls: 0, queries: [], queries_truncated: false, signals: [], signals_truncated: false, failures: [] };
  inspection.recorder_lifecycle = recorderProofs.diagnostics;
  inspection.chrome_alert_helper = alertIdentity ? { available: true, ...alertIdentity.provenance, display: alertIdentity.display } : { available: false };
  inspection.chrome_helper_roles = helperIdentities.map(identity => ({ ...identity.provenance, display: identity.display }));
  inspection.ffmpeg_recorder_selection = recorderSelection ? { available: true, binary: recorderSelection.binary, revision: recorderSelection.revision,
    worker: recorderSelection.worker, node: recorderSelection.node, cli: recorderSelection.cli, dependencies: recorderSelection.dependencies } : { available: false };
  const mismatchDiagnostics = { entries: [], truncated: false, registry_epoch: 'unavailable' };
  const mismatchedPids = new Set();
  let inFlight, cleanupPromise, cleanupVerified, inspectionFailure, monitorBusy = false;
  const log = join(evidence, 'command.log');
  const record = () => json(join(evidence, 'processes.json'), resources.map(({ child, done, inspected, ...receipt }) => receipt));
  const remember = (list, value, limit, flag) => { list.push(value); if (list.length > limit) { list.shift(); inspection[flag] = true; } };
  const error = (code, message) => Object.assign(new Error(message), { name: 'QaProcessError', code });
  const lifecycle = () => Object.freeze({ count: resources.length, truncated: resources.length > 16,
    children: Object.freeze(resources.slice(0, 16).map(resource => Object.freeze({ pid: resource.pid ?? null,
      spawned_at: resource.started_at, spawned_monotonic_ms: resource.spawned_monotonic_ms,
      closed_at: resource.closed_at ?? null, closed_monotonic_ms: resource.closed_monotonic_ms ?? null,
      child_exit_code: resource.child.exitCode, child_signal_code: resource.child.signalCode,
      receipt_exit_code: resource.exit_code, receipt_signal: resource.signal, error: resource.error?.slice(0, 256) ?? null }))) });
  function mismatch(expected, actual, query, consumerPhase) {
    if (mismatchDiagnostics.truncated || mismatchedPids.has(expected.pid)) return;
    const boundary = snapshot => ({ count: snapshot.count, truncated: snapshot.truncated,
      registered_pids: snapshot.children.map(child => child.pid),
      child: snapshot.children.find(child => child.pid === expected.pid) ?? { registered: snapshot.truncated ? 'unknown' : false } });
    const credential = /(?:password|secret|token|authorization|api[-_]?key)\b[=\s:]+|Bearer\s+/i.exec(expected.command);
    const expectedCommand = credential ? `${expected.command.slice(0, credential.index)}[REDACTED_CREDENTIAL_ARGUMENTS]` : expected.command;
    const safePlaceholder = ['(node)', '(python)', '<defunct>', '<exiting>', '[node]', '[python]'].includes(actual.command) ? actual.command : null;
    const row = value => ({ pid: value.pid, parent: value.parent, group: value.group, uid: value.uid, state: value.state.slice(0, 64), state_truncated: value.state.length > 64,
      started: value.started.slice(0, 128), started_truncated: value.started.length > 128, identity_sha256: hash(value.identity), command_sha256: hash(value.command), command_bytes: Buffer.byteLength(value.command) });
    const entry = { pid: expected.pid, observed_at: new Date().toISOString(), observed_monotonic_ms: performance.now(),
      expected: { ...row(expected), command: expectedCommand.slice(0, 2048), command_truncated: expectedCommand.length > 2048, credential_redaction_applied: expectedCommand !== expected.command },
      actual: { ...row(actual), safe_exit_placeholder: safePlaceholder, command_redacted: true },
      query: { id: query.id, phase: query.phase, consumer_phase: consumerPhase, started_at: query.started_at,
        started_monotonic_ms: query.started_monotonic_ms, closed_at: query.closed_at, closed_monotonic_ms: query.closed_monotonic_ms,
        duration_ms: query.duration_ms, rows: query.rows, parse_result: query.parse_result, registry_epoch: 'unavailable' },
      lifecycle: { begin: boundary(query.lifecycle_begin), close: boundary(query.lifecycle_close), observe: boundary(lifecycle()) } };
    if (mismatchDiagnostics.entries.length >= 16 || Buffer.byteLength(`${JSON.stringify({ ...mismatchDiagnostics, entries: [...mismatchDiagnostics.entries, entry] }, null, 2)}\n`) > 16 * 1024) mismatchDiagnostics.truncated = true;
    else { mismatchDiagnostics.entries.push(entry); mismatchedPids.add(expected.pid); }
    inspection.identity_mismatches = mismatchDiagnostics;
    try { json(join(evidence, 'identity-mismatch-first.json'), mismatchDiagnostics); }
    catch (reason) { inspection.identity_diagnostic_failure ??= { code: reason instanceof Error ? reason.code ?? reason.name : 'UNKNOWN', message: reason instanceof Error ? reason.message.slice(0, 256) : 'Diagnostic persistence failed' }; }
  }
  function latch(reason) {
    if (reason?.code === 'CANCELLED_FOR_CLEANUP') return;
    const failure = reason instanceof Error ? reason : error('UNKNOWN', String(reason));
    const first = !inspectionFailure;
    inspectionFailure ??= failure;
    if (!failureController.signal.aborted) failureController.abort(failure);
    remember(inspection.failures, { code: failure.code ?? failure.name, message: failure.message, at: new Date().toISOString() }, 32, 'failures_truncated');
    if (first) queueMicrotask(() => { void cleanup(); });
  }
  const liveHandle = resource => resource.pid > 1 && resource.pid !== process.pid && resource.child.exitCode === null && resource.child.signalCode === null && !resource.error;
  function utilitySignal(query) {
    if (!query.child?.pid || query.closedDone) return;
    const receipt = { phase: query.sample.phase, signal: 'SIGKILL', target_kind: 'census-helper', target: query.child.pid, at_ms: performance.now() };
    try { receipt.sent = query.child.kill('SIGKILL'); }
    catch (reason) { receipt.errno = reason.code ?? reason.name; latch(error(receipt.errno, `Owned census helper ${query.child.pid} signal failed: ${receipt.errno}`)); }
    remember(inspection.signals, receipt, 128, 'signals_truncated');
  }
  function readCensus(phase, cap) {
    if (inFlight) return inFlight.promise;
    const timeout = Math.max(0, Math.min(500, Math.floor(cap)));
    if (timeout < 1) return Promise.reject(error('BUDGET_EXHAUSTED', `Owned process inspection budget exhausted: ${phase}`));
    const started = performance.now();
    const sample = { id: inspection.calls + 1, phase, timeout_ms: timeout, started_at: new Date().toISOString(), started_monotonic_ms: started, started_hrtime_ns: String(process.hrtime.bigint()), duration_ms: null, status: null, signal: null, errno: null, reaped: false };
    const lifecycleBegin = lifecycle();
    inspection.calls += 1;
    remember(inspection.queries, sample, 32, 'queries_truncated');
    let resolveQuery, rejectQuery, resolveClosed;
    const query = { sample, settled: false, closedDone: false, reason: null, stdout: [], stderr: [], bytes: 0,
      promise: new Promise((resolve, reject) => { resolveQuery = resolve; rejectQuery = reject; }),
      closed: new Promise(resolve => { resolveClosed = resolve; }) };
    const reject = reason => {
      query.reason ??= reason;
      if (query.settled) return;
      query.settled = true; sample.errno = reason.code ?? reason.name; sample.duration_ms = performance.now() - started;
      rejectQuery(reason);
    };
    inFlight = query; queries.add(query);
    try { query.child = spawn('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,stat=,lstart=,uid=,command='], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (reason) {
      query.closedDone = true; queries.delete(query); inFlight = undefined; resolveClosed();
      reject(error(reason.code ?? reason.name, `Owned process inspection failed: ${reason.code ?? reason.name}`)); return query.promise;
    }
    sample.pid = query.child.pid;
    const data = (destination, chunk) => {
      query.bytes += chunk.length;
      if (query.bytes > 2 * 1024 * 1024) { reject(error('OUTPUT_LIMIT', 'Owned process inspection output limit exceeded')); utilitySignal(query); return; }
      destination.push(chunk);
    };
    query.child.stdout.on('data', chunk => data(query.stdout, chunk));
    query.child.stderr.on('data', chunk => data(query.stderr, chunk));
    query.child.once('error', reason => reject(error(reason.code ?? reason.name, `Owned process inspection failed: ${reason.code ?? reason.name}`)));
    query.child.once('close', (status, signal) => {
      clearTimeout(query.timer); query.closedDone = true; queries.delete(query);
      if (inFlight === query) inFlight = undefined;
      sample.reaped = true; sample.status = status; sample.signal = signal; sample.duration_ms = performance.now() - started;
      sample.closed_at = new Date().toISOString(); sample.closed_monotonic_ms = performance.now();
      const lifecycleClose = lifecycle();
      resolveClosed();
      if (query.settled) return;
      try {
        if (status !== 0) {
          const stderr = Buffer.concat(query.stderr).toString('utf8');
          const code = /EPERM|Operation not permitted/.test(stderr) ? 'EPERM' : `EXIT_${status ?? signal}`;
          throw error(code, `Owned process inspection failed: ${code}`);
        }
        const output = Buffer.concat(query.stdout).toString('utf8');
        const rows = [], seen = new Set();
        for (const line of output.trim().split('\n')) {
          const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(\d+)\s+(.*)$/);
          if (!match) throw error('MALFORMED', 'Owned process inspection contains a malformed or truncated row');
          const row = { pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), state: match[4], started: match[5], uid: Number(match[6]), command: match[7] };
          if (row.pid < 1 || seen.has(row.pid)) throw error('MALFORMED', 'Owned process inspection contains duplicate or invalid PIDs');
          seen.add(row.pid); row.identity = `${row.group} ${row.started} ${row.command}`; rows.push(row);
        }
        if (!seen.has(process.pid)) throw error('MISSING_OWNER', 'Owned process inspection omitted the owner');
        query.settled = true; sample.rows = rows.length;
        resolveQuery({ rows, query: Object.freeze({ ...sample, parse_result: 'parsed', lifecycle_begin: lifecycleBegin, lifecycle_close: lifecycleClose }) });
      } catch (reason) { reject(reason); }
    });
    query.timer = setTimeout(() => { reject(error('ETIMEDOUT', `Owned process inspection failed: ETIMEDOUT (${timeout}ms, ${phase})`)); utilitySignal(query); }, timeout);
    query.cancel = () => { reject(error('CANCELLED_FOR_CLEANUP', 'Owned census cancelled for cleanup')); utilitySignal(query); };
    return query.promise;
  }
  const zombie = row => row.state.startsWith('Z');
  const fullLive = row => !zombie(row) && row.command.length > 0 && !/^\(.+\)$/.test(row.command);
  const stableFields = (row, pinned) => row.pid === pinned.pid && row.parent === pinned.parent && row.group === pinned.group && row.started === pinned.started && row.uid === pinned.uid;
  const recorderFields = (row, pinned) => row.pid === pinned.pid && row.parent === pinned.parent && row.started === pinned.started && row.uid === pinned.uid;
  const recorderState = (row, leader) => /^[RS][s+<NLXW]*$/.test(row.state) && new Set(row.state.slice(1)).size === row.state.length - 1
    && row.state.includes('s') === leader && fullLive(row);
  const recorderRow = row => ({ pid: row.pid, parent: row.parent, group: row.group, uid: row.uid, started: row.started, state: row.state,
    command_sha256: hash(row.command), command_bytes: Buffer.byteLength(row.command), identity_sha256: hash(row.identity) });
  const recorderQuery = query => ({ id: query.id, phase: query.phase, started_at: query.started_at, closed_at: query.closed_at,
    started_monotonic_ms: query.started_monotonic_ms, closed_monotonic_ms: query.closed_monotonic_ms });
  const normalRecorderQuery = (query, phase) => !cleanupPromise && !inspectionFailure && phase === 'monitor' && query.phase === 'monitor'
    && query.parse_result === 'parsed' && query.started_monotonic_ms <= query.closed_monotonic_ms
    && performance.now() >= query.closed_monotonic_ms && performance.now() - query.closed_monotonic_ms <= 500;
  function recorderChain(row, byPid) {
    if (!recorderSelection || row.uid !== process.getuid()) return null;
    const worker = byPid.get(row.parent);
    if (!worker || worker.command !== `${recorderSelection.node} ${recorderSelection.worker}`) return null;
    const chain = [], visited = new Set([row.pid]);
    for (let parent = worker; parent && !visited.has(parent.pid); parent = byPid.get(parent.parent)) {
      visited.add(parent.pid);
      const pin = identities.get(parent.pid)?.lastLive;
      if (!pin || !fullLive(parent) || parent.uid !== row.uid || !stableFields(parent, pin) || parent.identity !== pin.identity
          || pendingExits.has(parent.pid) || identities.get(parent.pid).recorder?.pending) return null;
      chain.push({ ...parent });
      const direct = resources.find(resource => resource.pid === parent.pid);
      if (direct) {
        const original = direct.native_executable_pin;
        return liveHandle(direct) && parent.parent === process.pid && parent.group === parent.pid
          && direct.command === process.execPath && realpathSync(direct.command) === recorderSelection.node
          && direct.args[0] === recorderSelection.cli && direct.args[1] === 'test'
          && parent.command === [direct.command, ...direct.args].join(' ')
          && original && JSON.stringify(original) === JSON.stringify(direct.native_executable_after_spawn)
          && JSON.stringify(original) === JSON.stringify(nativeExecutablePin(direct.command)) ? chain : null;
      }
    }
    return null;
  }
  function recorderCandidate(row, byPid, query, phase) {
    if (!normalRecorderQuery(query, phase) || env.STEELFLOW_QA_MANAGED !== '1' || env.STEELFLOW_EVIDENCE_DIR !== evidence
        || !recorderSelection || !row.command.startsWith(recorderSelection.binary.path + ' ')
        || !recorderState(row, false) || row.group === row.pid || !recorderSelection.current()) return null;
    const output = recorderOutput(row.command, recorderSelection, evidence), chain = output && recorderChain(row, byPid);
    return chain && row.group === chain[0].group ? { first: recorderQuery(query), original: { ...row }, chain, output, used: false, pending: null } : null;
  }
  function sameRecorderChain(candidate, row, byPid) {
    const current = recorderChain(row, byPid);
    return !!current && current.length === candidate.chain.length && current.every((parent, index) => stableFields(parent, candidate.chain[index]) && parent.identity === candidate.chain[index].identity);
  }
  function suppressRecorder(candidate) {
    candidate.quarantined = true;
    recorderSuppressedGroups.add(candidate.original.group);
    recorderSuppressedGroups.add(candidate.original.pid);
  }
  function releaseRecorder(candidate) {
    candidate.quarantined = false;
    recorderSuppressedGroups.clear();
    for (const receipt of identities.values()) if (receipt.recorder?.quarantined) {
      recorderSuppressedGroups.add(receipt.recorder.original.group);
      recorderSuppressedGroups.add(receipt.recorder.original.pid);
    }
  }
  const recorderGroupAlone = (row, byPid) => ![...byPid.values()].some(other => other.pid !== row.pid && other.group === row.pid);
  function recorderTransition(receipt, row, byPid, query, phase) {
    const candidate = receipt.recorder;
    if (!candidate || candidate.used || candidate.retired || !normalRecorderQuery(query, phase)
        || query.id <= candidate.first.id || query.started_monotonic_ms <= candidate.first.closed_monotonic_ms
        || query.closed_monotonic_ms - candidate.first.closed_monotonic_ms > 500
        || !recorderFields(row, candidate.original) || row.command !== candidate.original.command || row.group !== row.pid
        || !recorderState(row, true) || !recorderGroupAlone(row, byPid) || !sameRecorderChain(candidate, row, byPid)
        || recorderOutput(row.command, recorderSelection, evidence) !== candidate.output || !recorderSelection.current(true)
        || (inspection.ffmpeg_group_transitions?.length ?? 0) >= 16) return false;
    suppressRecorder(candidate);
    const diagnostic = { status: 'pending', original: recorderRow(candidate.original), proposed: recorderRow(row), first_query: candidate.first,
      observed_query: recorderQuery(query), binary_pin: recorderSelection.binary, parent_chain: candidate.chain.map(recorderRow), output: candidate.output };
    inspection.ffmpeg_group_transitions ??= [];
    inspection.ffmpeg_group_transitions.push(diagnostic);
    candidate.pending = { row: { ...row }, query: recorderQuery(query), diagnostic };
    return true;
  }
  function closedDuringQuery(direct, query) {
    const begin = query.lifecycle_begin.children.find(child => child.pid === direct?.pid);
    const closed = query.lifecycle_close.children.find(child => child.pid === direct?.pid);
    return direct?.closed_monotonic_ms !== undefined && begin?.spawned_monotonic_ms === direct.spawned_monotonic_ms
      && begin.child_exit_code === null && begin.child_signal_code === null && begin.closed_monotonic_ms === null
      && closed?.closed_monotonic_ms === direct.closed_monotonic_ms
      && query.started_monotonic_ms <= direct.closed_monotonic_ms && direct.closed_monotonic_ms <= query.closed_monotonic_ms;
  }
  function nativePinMatches(direct, pinned, query) {
    const before = direct?.native_executable_pin;
    if (!before || pinned.command !== direct.command && !pinned.command.startsWith(direct.command + ' ')) return false;
    const current = nativeExecutablePin(direct.command);
    const matched = JSON.stringify(before) === JSON.stringify(direct.native_executable_after_spawn) && JSON.stringify(before) === JSON.stringify(current);
    direct.native_executable_decision = { query_id: query.id, matched, current, original_pin_sha256: hash(JSON.stringify(before)) };
    record();
    if (!matched) latch(error('NATIVE_EXECUTABLE_CHANGED', 'Selected native executable identity changed; refusing canonical exit display'));
    return matched;
  }
  function nativeExitDisplay(direct, pinned, row, query) {
    return !!direct?.native_executable_pin && row.command === `(${basename(direct.native_executable_pin.canonical)})`
      && nativePinMatches(direct, pinned, query);
  }
  const helperForPin = pinned => {
    const matches = helperIdentities.filter(identity => (pinned.command === identity.prefix || pinned.command.startsWith(identity.prefix + ' ')) && identity.current());
    return matches.length === 1 ? matches[0] : null;
  };
  function displayPlaceholder(pinned) {
    const direct = resources.find(resource => resource.pid === pinned.pid);
    const helper = !direct && helperForPin(pinned);
    if (helper) return helper.display;
    if (!direct && canonicalNode && (pinned.command === canonicalNode
        || pinned.command.startsWith(canonicalNode + ' ') && /^\S/.test(pinned.command.slice(canonicalNode.length + 1)))) return '(node)';
    const executable = direct && (pinned.command === direct.command || pinned.command.startsWith(`${direct.command} `))
      ? direct.command : pinned.command.match(/^(\/\S+)(?:\s+(?=-)|$)/)?.[1];
    if (!direct && executable && basename(executable) === 'node') return null;
    return executable && isAbsolute(executable) ? `(${basename(executable)})` : null;
  }
  function freshOwnedChain(row, live, visited = new Set()) {
    if (visited.has(row.pid)) return false;
    visited.add(row.pid);
    const direct = resources.find(resource => resource.pid === row.pid);
    if (direct) return liveHandle(direct) && row.parent === process.pid && row.group === row.pid;
    const parent = live.get(row.parent);
    return !!parent && freshOwnedChain(parent, live, visited);
  }
  function freshHelperParent(row, live) {
    const pinned = identities.get(row.pid)?.lastLive, parent = live.get(row.parent), prior = identities.get(row.parent)?.lastLive;
    const helper = pinned && helperForPin(pinned);
    return !!helper && !!parent && !!prior && fullLive(parent) && parent.identity === prior.identity && stableFields(parent, prior)
      && (parent.command === helper.browser || parent.command.startsWith(helper.browser + ' '))
      && row.group === parent.group && freshOwnedChain(parent, live);
  }
  function transition(kind, row, query) {
    const key = `${row.pid}:${kind}`;
    if (transitionKeys.has(key)) return;
    if (transitionKeys.size >= 32) { inspection.identity_transitions_truncated = true; return; }
    transitionKeys.add(key);
    inspection.identity_transitions ??= [];
    inspection.identity_transitions.push({ kind, pid: row.pid, parent: row.parent, group: row.group, started: row.started.slice(0, 128), state: row.state.slice(0, 64),
      display_placeholder: row.command.slice(0, 256), display_truncated: row.command.length > 256,
      pinned_identity_sha256: hash(identities.get(row.pid).lastLive.identity), query_id: query.id, query_started_at: query.started_at, query_closed_at: query.closed_at });
  }
  function observe(rows, query, consumerPhase) {
    recorderProofs.read();
    const byPid = new Map(rows.map(row => [row.pid, row])), live = new Map(), uncertain = new Set(), zombies = new Set(), placeholders = new Map(), displayPlaceholders = new Set(), alertCandidates = new Set(), alertPlaceholders = new Set(), exitRaced = new Set();
    const profilesEnrollments = new Map(), selectedObservations = []; let profilesIpc;
    for (const row of rows) if (profilesExits.concerns(row, identities)) {
      profilesExits.suppress({ original: identities.get(row.pid)?.lastLive ?? profilesExits.external.get(row.pid)?.observed ?? row }, row);
      const parentGroup = identities.get(row.parent)?.lastLive.group;
      if (parentGroup > 1) profilesExits.signalSuppressedGroups.add(parentGroup);
    }
    const assignedEvidence = storageRun?.ipcCleanupDelegated === true && evidence.startsWith(storageRun.evidence + '/') ? storageRun.evidence : null;
    const ipcFile = assignedEvidence && join(assignedEvidence, 'owned-chrome-ipc.json');
    const directLive = row => {
      const direct = resources.find(resource => resource.pid === row.pid);
      return !!direct && liveHandle(direct) && row.parent === process.pid && row.group === row.pid;
    };
    const nodeDisplay = (pinned, row) => !!canonicalNode && row.command === '(node)'
      && (pinned.command === canonicalNode || pinned.command.startsWith(canonicalNode + ' '));
    if (process.platform === 'darwin' && ipcFile && existsSync(ipcFile)) {
      assertNoSymlink(ipcFile);
      const stat = lstatSync(ipcFile);
      if (stat.isFile() && stat.nlink === 1 && stat.size <= 2 * 1024 * 1024) {
        let ipc;
        try { ipc = JSON.parse(readFileSync(ipcFile, 'utf8')); } catch (reason) { if (!(reason instanceof SyntaxError)) throw reason; }
        profilesIpc = ipc;
        let profileIdentity;
        const profile = ipc?.candidate?.profile;
        if (typeof profile === 'string' && dirname(profile) === env.STEELFLOW_E2E_RUN_DIR) {
          try {
            assertNoSymlink(profile);
            const identity = lstatSync(profile);
            if (identity.isDirectory()) profileIdentity = identity;
          } catch (reason) { if (!['ENOENT', 'ENOTDIR'].includes(reason.code)) throw reason; }
        }
        const enrollment = enrolledChrome(ipc, storageRun.id, env.STEELFLOW_E2E_RUN_DIR, identities, helperIdentities, profileIdentity, query.started_at);
        if (enrollment && canAcquireChrome(enrollment, byPid, identities, directLive)) {
          chromeEnrollments.set(enrollment.browser.pid, { enrollment, queryId: query.id });
          profilesEnrollments.set(enrollment.browser.pid, { enrollment, queryId: query.id });
        }
      }
    }
    for (const { enrollment, queryId } of chromeEnrollments.values()) {
      if (queryId < query.id && !chromeExits.pins.has(enrollment.browser.pid)
          && canRetireChrome(enrollment, byPid, identities, directLive, nodeDisplay)) {
        chromeExits.retire(enrollment, byPid, identities, helperIdentities, query.id);
      }
    }
    const retiring = chromeExits.observe(byPid, query.id);
    inspection.chrome_exit_transitions = chromeExits.transitions;
    inspection.chrome_exit_transitions_truncated = chromeExits.transitionsTruncated;
    for (const pid of retiring.pending) uncertain.add(pid);
    for (const pid of retiring.failures) latch(error('CHROME_EXIT_UNVERIFIED', `Revoked Chrome descendant PID ${pid} did not terminate in the next census`));
    const ancestorPids = new Set(), ancestorGroups = new Set();
    for (let cursor = process.pid; cursor > 0 && !ancestorPids.has(cursor);) {
      ancestorPids.add(cursor); const row = byPid.get(cursor); if (!row) break; ancestorGroups.add(row.group); cursor = row.parent;
    }
    const profilesContext = { byPid, query, phase: consumerPhase, identities, resources, helpers: helperIdentities, enrollments: profilesEnrollments, directLive,
      startup: { storageRun, env, evidence, ipc: profilesIpc } };
    const adopt = row => { identities.set(row.pid, { lastLive: row, lastObservation: row, recorder: recorderCandidate(row, byPid, query, consumerPhase),
      esbuildPin: process.platform === 'darwin' && row.command === selectedEsbuild + ' --service=0.28.2 --ping' ? nativeExecutablePin(selectedEsbuild) : null }); live.set(row.pid, row); };
    const selectedResult = (pid, receipt, row, result) => {
      if (result === 'pending' || result === 'rejected') { uncertain.add(pid); pendingExits.add(pid); }
      else pendingExits.delete(pid);
      if (result === 'zombie') zombies.add(pid);
      if (result === 'rejected') {
        if (row) mismatch(receipt.lastLive, row, query, consumerPhase);
        latch(error('IDENTITY_MISMATCH', `Selected helper PID ${pid} did not independently confirm safe termination; refusing signals`));
      }
    };
    for (const [pid, receipt] of identities) {
      const row = byPid.get(pid); receipt.lastObservation = row ?? null;
      const recorderGroupChange = receipt.recorder && !receipt.recorder.used && !receipt.recorder.retired && row
        && recorderFields(row, receipt.recorder.original) && row.command === receipt.recorder.original.command && row.group !== receipt.recorder.original.group;
      const selectedRecord = selectedExits.records.get(pid);
      const retiredSelected = selectedRecord && selectedRecord.status !== 'live'
        && (selectedRecord.workerPrecursor || chromeExits.pins.get(pid)?.queryId < query.id);
      const proof = recorderProofs.records.get(pid);
      if (proof) proof.diagnostic.last_census = { id: query.id, phase: consumerPhase, started_monotonic_ms: query.started_monotonic_ms,
        closed_monotonic_ms: query.closed_monotonic_ms, observation: row ? row.state : 'absent' };
      const rsProof = proof && (proof.status !== 'bound' || selectedRecord?.status === 'live' && !receipt.recorder?.pending && !recorderGroupChange
        && ['Rs', '?s', 'Us'].includes(row?.state) && row.command === `(${basename(recorderSelection.binary.path)})`);
      if (!rsProof && (!retiring.blocked.has(pid) || retiredSelected) && !receipt.recorder?.pending && !recorderGroupChange
          && selectedRecord?.status === 'pending' && selectedRecord.kind === 'chrome-helper'
          && !selectedRecord.observationOnly && !selectedRecord.naturalPending && !row) {
        // The owned-chain placeholder witness is available only after classification.
        selectedExits.suppress(selectedRecord, row);
        selectedObservations.push({ pid, receipt });
        continue;
      }
      const members = rsProof ? rows.filter(member => member.pid !== pid && !zombie(member)
        && (member.parent === pid || member.group === proof.original.group || identities.get(member.pid)?.lastLive.parent === pid)) : [];
      const selectedExit = rsProof ? recorderProofs.inspect(pid, byPid, query, consumerPhase, members) : (!retiring.blocked.has(pid) || selectedRecord?.observationOnly || retiredSelected)
        && !receipt.recorder?.pending && !recorderGroupChange && selectedExits.inspect(pid, byPid, query, consumerPhase);
      if (rsProof) {
        selectedExits.suppress(proof.selected, row);
        for (const member of members) {
          uncertain.add(member.pid); selectedExits.signalSuppressedGroups.add(member.group);
        }
      }
      if (selectedExit) {
        selectedResult(pid, receipt, row, selectedExit);
        continue;
      }
      if (!retiring.blocked.has(pid) && !receipt.recorder?.pending && !selectedExits.records.has(pid) && row
          && (zombie(row) ? !stableFields(row, receipt.lastLive) : row.command !== receipt.lastLive.command)
          && (helperIdentities.some(helper => receipt.lastLive.command.startsWith(helper.prefix + ' '))
            || recorderSelection && receipt.lastLive.command.startsWith(recorderSelection.binary.path + ' '))) {
        for (const group of [row.group, receipt.lastLive.group, receipt.lastLive.pid]) selectedExits.signalSuppressedGroups.add(group);
        const visited = new Set([pid]);
        for (let parent = identities.get(receipt.lastLive.parent)?.lastLive; parent && !visited.has(parent.pid); parent = identities.get(parent.parent)?.lastLive) {
          visited.add(parent.pid); selectedExits.signalSuppressedGroups.add(parent.group);
        }
        uncertain.add(pid); pendingExits.add(pid); mismatch(receipt.lastLive, row, query, consumerPhase);
        latch(error('IDENTITY_MISMATCH', `Selected helper PID ${pid} has no validated original ownership chain; refusing signals`));
        continue;
      }
      const profilesExit = profilesExits.inspect(receipt, profilesContext);
      if (profilesExit) {
        if (profilesExit === 'pending' || profilesExit === 'rejected') uncertain.add(pid);
        if (profilesExit === 'zombie') zombies.add(pid);
        if (profilesExit === 'rejected') {
          if (row) mismatch(receipt.lastLive, row, query, consumerPhase);
          latch(error('IDENTITY_MISMATCH', `Owned profiles PID ${pid} did not confirm safe termination; refusing signals`));
        } else transition(`profiles_exit_${profilesExit}`, row ?? receipt.lastLive, query);
        continue;
      }
      const candidate = receipt.recorder, pending = candidate?.pending;
      if (pending) {
        const independent = query.id > pending.query.id && query.started_monotonic_ms > pending.query.closed_monotonic_ms;
        const eligible = normalRecorderQuery(query, consumerPhase) && independent
          && query.closed_monotonic_ms - candidate.first.closed_monotonic_ms <= 500
          && sameRecorderChain(candidate, pending.row, byPid) && recorderGroupAlone(pending.row, byPid) && recorderSelection.current(true);
        const ended = eligible && (!row || zombie(row) && recorderFields(row, pending.row) && row.group === pending.row.group
          && [pending.row.command, `(${basename(recorderSelection.binary.path)})`].includes(row.command));
        if (eligible && row && fullLive(row) && stableFields(row, pending.row) && row.identity === pending.row.identity && recorderState(row, true)
            && recorderOutput(row.command, recorderSelection, evidence) === candidate.output) {
          pending.diagnostic.status = 'confirmed'; pending.diagnostic.confirmed_query = recorderQuery(query);
          candidate.used = true; candidate.pending = null; receipt.lastLive = row; live.set(pid, row);
          releaseRecorder(candidate);
        } else if (ended) {
          pending.diagnostic.status = 'ended'; pending.diagnostic.confirmed_query = recorderQuery(query);
          candidate.retired = true; candidate.pending = null;
          releaseRecorder(candidate);
          if (row) zombies.add(pid);
        } else {
          uncertain.add(pid); suppressRecorder(candidate);
          if (query.id !== pending.query.id || !normalRecorderQuery(query, consumerPhase)) {
            pending.diagnostic.status = 'rejected'; pending.diagnostic.rejected_query = recorderQuery(query);
            if (row) mismatch(receipt.lastLive, row, query, consumerPhase);
            latch(error('FFMPEG_GROUP_UNVERIFIED', `Recorder PID ${pid} initial group transition was not independently confirmed`));
          }
        }
        continue;
      }
      if (candidate?.retired) {
        if (row && !(zombie(row) && recorderFields(row, candidate.original) && row.group === pid)) {
          uncertain.add(pid); suppressRecorder(candidate); mismatch(receipt.lastLive, row, query, consumerPhase);
          latch(error('IDENTITY_MISMATCH', `Retired recorder PID ${pid} reappeared with an unverified identity`));
        } else if (row) zombies.add(pid);
        continue;
      }
      if (candidate && row && (candidate.used && !recorderGroupAlone(row, byPid)
          || zombie(row) && !stableFields(row, receipt.lastLive))) {
        uncertain.add(pid); suppressRecorder(candidate); mismatch(receipt.lastLive, row, query, consumerPhase);
        latch(error('IDENTITY_MISMATCH', `Recorder PID ${pid} changed identity or acquired an unverified group member`));
        continue;
      }
      const serviceExit = esbuildExits.get(pid);
      if (serviceExit) {
        const parent = byPid.get(receipt.lastLive.parent);
        const parentMatches = !parent || fullLive(parent) && stableFields(parent, serviceExit.parent) && parent.identity === serviceExit.parent.identity;
        if (query.id > serviceExit.queryId && (!row || zombie(row) && stableFields(row, receipt.lastLive)) && parentMatches
            && JSON.stringify(receipt.esbuildPin) === JSON.stringify(nativeExecutablePin(selectedEsbuild))) {
          pendingExits.delete(pid);
          if (row) zombies.add(pid);
          transition('esbuild_exit_confirmed', receipt.lastLive, query);
        } else {
          uncertain.add(pid); pendingExits.add(pid);
          if (row) esbuildSuppressedGroups.add(row.group);
          if (query.id > serviceExit.queryId) latch(error('ESBUILD_EXIT_UNVERIFIED', `Quarantined esbuild PID ${pid} did not confirm safe termination in the next census`));
        }
        continue;
      }
      if (retiring.blocked.has(pid)) {
        if (row && zombie(row) && stableFields(row, receipt.lastLive)) zombies.add(pid);
        continue;
      }
      if (!row) { pendingExits.delete(pid); continue; }
      if (pendingExits.has(pid)) {
        if (zombie(row) && stableFields(row, receipt.lastLive)) { zombies.add(pid); pendingExits.delete(pid); continue; }
        uncertain.add(pid);
        if (!stableFields(row, receipt.lastLive) || row.identity !== receipt.lastLive.identity && row.command !== displayPlaceholder(receipt.lastLive)
            && !nativeExitDisplay(resources.find(resource => resource.pid === pid), receipt.lastLive, row, query)) {
          mismatch(receipt.lastLive, row, query, consumerPhase);
          latch(error('IDENTITY_MISMATCH', `Owned descendant PID ${pid} changed identity; refusing to signal an unverified process`));
        }
        continue;
      }
      if (zombie(row) && row.started === receipt.lastLive.started && (!receipt.esbuildPin || stableFields(row, receipt.lastLive)
          && JSON.stringify(receipt.esbuildPin) === JSON.stringify(nativeExecutablePin(selectedEsbuild)))) { zombies.add(pid); pendingExits.delete(pid); continue; }
      if (fullLive(row) && stableFields(row, receipt.lastLive) && row.identity === receipt.lastLive.identity) { live.set(pid, row); continue; }
      if (recorderTransition(receipt, row, byPid, query, consumerPhase)) { uncertain.add(pid); continue; }
      if (row.command === '(esbuild)' || receipt.lastLive.command.startsWith(selectedEsbuild + ' ')) {
        esbuildSuppressedGroups.add(row.group); esbuildSuppressedGroups.add(receipt.lastLive.group);
        const parent = byPid.get(row.parent), parentPin = identities.get(row.parent)?.lastLive;
        const direct = resources.find(resource => resource.pid === row.parent);
        if (process.platform === 'darwin' && ['?E', 'S'].includes(row.state) && row.command === '(esbuild)' && stableFields(row, receipt.lastLive)
            && row.uid === process.getuid() && parent?.uid === row.uid
            && receipt.esbuildPin?.canonical === selectedEsbuild
            && JSON.stringify(receipt.esbuildPin) === JSON.stringify(nativeExecutablePin(selectedEsbuild))
            && parentPin && parent && fullLive(parent) && stableFields(parent, parentPin) && parent.identity === parentPin.identity
            && direct && directLive(parent) && direct.command === process.execPath
            && direct.args[0] === join(workspace, 'node_modules/vite/bin/vite.js') && direct.args[1] === 'build'
            && parent.command === [direct.command, ...direct.args].join(' ') && nativePinMatches(direct, parentPin, query)
            && row.group === parent.group) {
          esbuildExits.set(pid, { queryId: query.id, parent: parentPin }); pendingExits.add(pid); uncertain.add(pid);
          transition('esbuild_exit_observed', row, query); continue;
        }
        uncertain.add(pid); mismatch(receipt.lastLive, row, query, consumerPhase);
        latch(error('IDENTITY_MISMATCH', `Owned descendant PID ${pid} changed identity; refusing to signal an unverified process`)); continue;
      }
      const expectedDisplay = displayPlaceholder(receipt.lastLive);
      const registered = resources.find(resource => resource.pid === pid);
      if (stableFields(row, receipt.lastLive) && closedDuringQuery(registered, query) && nativeExitDisplay(registered, receipt.lastLive, row, query)) {
        exitRaced.add(pid); pendingExits.add(pid); transition('exit_raced_observation', row, query); continue;
      }
      if (expectedDisplay && row.command === expectedDisplay && stableFields(row, receipt.lastLive)) {
        const direct = resources.find(resource => resource.pid === pid);
        if (closedDuringQuery(direct, query) && (!direct.native_executable_pin || nativePinMatches(direct, receipt.lastLive, query))) {
          exitRaced.add(pid); pendingExits.add(pid); transition('exit_raced_observation', row, query); continue;
        }
        if (helperForPin(receipt.lastLive)) alertCandidates.add(pid);
        placeholders.set(pid, row); continue;
      }
      uncertain.add(pid);
      mismatch(receipt.lastLive, row, query, consumerPhase);
      latch(error('IDENTITY_MISMATCH', `Owned descendant PID ${pid} changed identity; refusing to signal an unverified process`));
    }
    for (const resource of resources) {
      if (!resource.pid || identities.has(resource.pid) || retiring.blocked.has(resource.pid) || profilesExits.external.has(resource.pid)) continue;
      const row = byPid.get(resource.pid);
      if (row && fullLive(row) && liveHandle(resource) && row.parent === process.pid && row.group === resource.pid) adopt(row);
      else if (row && !zombie(row)) uncertain.add(resource.pid);
      else if (row && zombie(row)) zombies.add(resource.pid);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid, row] of placeholders) {
        if (!freshOwnedChain(row, live) || alertCandidates.has(pid) && !freshHelperParent(row, live)) continue;
        if (alertCandidates.has(pid)) alertPlaceholders.add(pid);
        live.set(pid, row); displayPlaceholders.add(pid); placeholders.delete(pid); transition('display_placeholder', row, query); changed = true;
      }
      for (const row of rows) {
        if (ancestorPids.has(row.pid) || identities.has(row.pid) || retiring.blocked.has(row.pid) || profilesExits.external.has(row.pid) || !fullLive(row) || !live.has(row.parent)) continue;
        adopt(row); changed = true;
      }
    }
    for (const [pid, row] of placeholders) {
      uncertain.add(pid); mismatch(identities.get(pid).lastLive, row, query, consumerPhase);
      latch(error('IDENTITY_MISMATCH', `Owned descendant PID ${pid} changed identity; refusing to signal an unverified process`));
    }
    for (const row of rows) if (!identities.has(row.pid) && helperIdentities.some(helper => row.command === helper.display)) {
      const related = [...identities.values()].map(receipt => receipt.lastLive).filter(parent => parent.pid === row.parent || parent.group === row.group);
      if (!related.length) continue;
      uncertain.add(row.pid);
      selectedExits.signalSuppressedGroups.add(row.pid); selectedExits.signalSuppressedGroups.add(row.group);
      const visited = new Set();
      for (const original of related) for (let parent = original; parent && !visited.has(parent.pid); parent = identities.get(parent.parent)?.lastLive) {
        visited.add(parent.pid); selectedExits.signalSuppressedGroups.add(parent.group);
      }
      latch(error('IDENTITY_MISMATCH', `Unobserved selected helper display PID ${row.pid} has no original identity; refusing signals`));
    }
    for (const row of rows) if (row.command === '(esbuild)' && !identities.has(row.pid) && identities.has(row.parent)) {
      uncertain.add(row.pid); esbuildSuppressedGroups.add(row.group); esbuildSuppressedGroups.add(identities.get(row.parent).lastLive.group);
      latch(error('ESBUILD_EXIT_UNVERIFIED', `Unobserved esbuild PID ${row.pid} cannot be retired`));
    }
    for (const row of rows) {
      if (live.has(row.pid)) profilesExits.capture(row, profilesContext);
    }
    for (const row of live.values()) {
      if (!fullLive(row) || displayPlaceholders.has(row.pid)) continue;
      const previousExit = selectedExits.records.get(row.pid);
      if (previousExit?.observationOnly) {
        selectedExits.suppress(previousExit, row); live.delete(row.pid); uncertain.add(row.pid); continue;
      }
      const helper = helperForPin(row), enrolled = helper && chromeEnrollments.get(row.parent)?.enrollment;
      let chain = enrolled && row.group === enrolled.browser.group && canAcquireChrome(enrolled, byPid, identities, directLive)
        ? enrolled.chain.map(pid => identities.get(pid)?.lastLive) : null;
      let startupProfile;
      if (!chain && !enrolled && helper?.role === 'alerts'
          && row.command.includes(' --utility-sub-type=mac_notifications.mojom.MacNotificationProvider ')) {
        const candidate = profilesExits.chain(row, profilesContext), parent = candidate?.[0];
        const profile = parent && row.group === parent.group && profilesExits.profileBoundary(parent, profilesContext);
        const flags = row.command.slice(helper.prefix.length).split(' ').filter(value => value.startsWith('--user-data-dir'));
        if (profile && flags.length === 1 && flags[0] === '--user-data-dir=' + profile.profile.path) {
          chain = candidate; startupProfile = profile;
        }
      }
      const recorderParents = !helper && recorderSelection && env.STEELFLOW_QA_MANAGED === '1' && env.STEELFLOW_EVIDENCE_DIR === evidence
        && (row.group === row.pid ? recorderState(row, true) : recorderState(row, false))
        && recorderOutput(row.command, recorderSelection, evidence) && recorderChain(row, byPid);
      const parents = chain ?? recorderParents;
      if (!parents?.length || parents.some(parent => !parent) || row.parent !== parents[0].pid
          || !helper && row.group !== row.pid && row.group !== parents[0].group) continue;
      const anchor = resources.find(resource => resource.pid === parents.at(-1).pid), originalPin = anchor?.native_executable_pin;
      if (!originalPin || JSON.stringify(originalPin) !== JSON.stringify(anchor.native_executable_after_spawn)
          || JSON.stringify(originalPin) !== JSON.stringify(nativeExecutablePin(anchor.command))) continue;
      const naturalProfile = helper && (startupProfile ?? profilesExits.profileBoundary(parents[0], profilesContext)), runId = storageRun?.id;
      selectedExits.capture(row, { kind: helper ? 'chrome-helper' : 'ffmpeg', chain: parents.map(parent => ({ ...parent })), runId,
        observationOnly: !!startupProfile,
        naturalExitStates: helper ? startupProfile ? ['?E', 'U'] : ['U'] : [],
        naturalCurrent: () => !!naturalProfile && liveHandle(anchor) && profilesExits.anchorCurrent(anchor)
          && JSON.stringify(naturalProfile) === JSON.stringify(profilesExits.profileBoundary(parents[0], profilesContext)),
        display: helper ? helper.display : `(${basename(recorderSelection.binary.path)})`, states: startupProfile ? ['S'] : helper ? ['?E', 'S', 'R'] : ['?Es', 'Ss', '?E', 'S'],
        current: () => storageRun?.id === runId && (helper ? helper.current() : recorderSelection.current(true))
          && JSON.stringify(originalPin) === JSON.stringify(nativeExecutablePin(anchor.command))
          && (!startupProfile || liveHandle(anchor) && profilesExits.anchorCurrent(anchor)
            && JSON.stringify(startupProfile) === JSON.stringify(profilesExits.profileBoundary(parents[0], profilesContext))) }, query, consumerPhase);
      const captured = selectedExits.records.get(row.pid);
      if (captured?.kind === 'ffmpeg') recorderProofs.bind(captured, query, consumerPhase);
      if (captured?.observationOnly) { selectedExits.suppress(captured, row); live.delete(row.pid); uncertain.add(row.pid); }
    }
    const ownedWorkerPlaceholder = (parent, record) => {
      const chain = record.chain, current = byPid.get(parent.pid), pinned = identities.get(parent.pid)?.lastLive;
      const enrollment = chromeEnrollments.get(chain[0]?.pid)?.enrollment;
      const anchor = resources.find(resource => resource.pid === chain.at(-1)?.pid);
      return !inspectionFailure && record.runId === storageRun?.id && !!enrollment && chain.length === 3
        && parent === chain[1] && chain[0].parent === parent.pid && parent.parent === chain[2].pid && parent.group === chain[2].group
        && enrollment.chain.every((pid, index) => pid === chain[index]?.pid) && enrollment.chain.length === chain.length
        && !!canonicalNode && recorderSelection?.node === canonicalNode
        && parent.command === `${canonicalNode} ${recorderSelection.worker}` && recorderSelection.current(true)
        && !!pinned && fullLive(pinned) && stableFields(pinned, parent) && pinned.identity === parent.identity
        && current?.state === '?E' && current.command === '(node)' && stableFields(current, parent)
        && displayPlaceholders.has(parent.pid) && live.get(parent.pid) === current && freshOwnedChain(current, live)
        && !!anchor && liveHandle(anchor) && anchor.command === process.execPath
        && anchor.args[0] === recorderSelection.cli && anchor.args[1] === 'test'
        && chain[2].command === [anchor.command, ...anchor.args].join(' ')
        && !!anchor.native_executable_pin
        && JSON.stringify(anchor.native_executable_pin) === JSON.stringify(anchor.native_executable_after_spawn)
        && JSON.stringify(anchor.native_executable_pin) === JSON.stringify(nativeExecutablePin(anchor.command));
    };
    for (const { pid, receipt } of selectedObservations) {
      selectedResult(pid, receipt, undefined, selectedExits.inspect(pid, byPid, query, consumerPhase, ownedWorkerPlaceholder));
    }
    inspection.selected_exit_transitions = selectedExits.transitions;
    inspection.selected_exit_transitions_truncated = selectedExits.transitionsTruncated;
    const external = profilesExits.observeExternal(profilesContext);
    inspection.unidentified_external_observations = external.diagnostics;
    for (const pid of external.pending) uncertain.add(pid);
    for (const pid of external.failures) latch(error('IDENTITY_MISMATCH', `Unidentified external observation PID ${pid} was not independently absent; refusing signals`));
    return { byPid, live, uncertain, zombies, ancestorPids, ancestorGroups, displayPlaceholders, alertPlaceholders, exitRaced, unidentifiedPendingPids: external.pending, pendingExitPids: new Set([...pendingExits, ...profilesExits.pendingPids]), revokedGroups: new Set([...chromeExits.signalSuppressedGroups, ...selectedExits.signalSuppressedGroups, ...esbuildSuppressedGroups, ...recorderSuppressedGroups, ...profilesExits.signalSuppressedGroups]) };
  }
  async function collect(phase, cap) { const result = await readCensus(phase, cap); return observe(result.rows, result.query, phase); }
  function normalFailure(reason) { if (reason?.code !== 'CANCELLED_FOR_CLEANUP') { latch(reason); void cleanup(); } }
  const monitor = setInterval(() => {
    if (cleanupPromise || monitorBusy) return;
    monitorBusy = true;
    void collect('monitor', 500).catch(normalFailure).finally(() => { monitorBusy = false; });
  }, 100);
  monitor.unref();
  function start(command, args, options = {}) {
    if (cleanupPromise || inspectionFailure) throw inspectionFailure ?? error('CLEANUP_STARTED', 'Cannot spawn after owned cleanup began');
    const native = command === process.execPath || command === selectedPython;
    const nativePin = nativeExecutablePin(command);
    if (native && !nativePin) throw error('NATIVE_EXECUTABLE_UNAVAILABLE', 'Selected native executable cannot be pinned before spawn');
    appendLog(log, `${JSON.stringify({ command, args, cwd: options.cwd ?? workspace })}\n`);
    let childEnv = env, recorderSession;
    const managedRun = evidence.match(/^(.*\/\.artifacts\/runs\/[a-f0-9-]{36})\/evidence(?:\/|$)/)?.[1];
    if (managedRun && recorderSelection?.current(true) && env.STEELFLOW_QA_MANAGED === '1' && env.STEELFLOW_EVIDENCE_DIR === evidence
        && command === process.execPath && args[0] === recorderSelection.cli && args[1] === 'test') {
      recorderSession = recorderProofs.prepare(join(managedRun, 'runtime'));
      childEnv = { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --require=${JSON.stringify(recorderSession.preload)}`.trim() };
    }
    const child = spawn(command, args, { cwd: options.cwd ?? workspace, env: childEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    if (recorderSession) recorderSession.anchorPid = child.pid;
    const resource = { child, pid: child.pid, command, args, native_executable_pin: nativePin, native_executable_after_spawn: native ? nativeExecutablePin(command) : null, started_at: new Date().toISOString(), spawned_monotonic_ms: performance.now(), exit_code: null, signal: null };
    resource.done = new Promise(resolve => {
      child.once('error', reason => { resource.error = reason.message; record(); resolve(1); });
      child.once('close', (code, signal) => { resource.exit_code = code; resource.signal = signal; resource.closed_at = new Date().toISOString(); resource.closed_monotonic_ms = performance.now(); record(); resolve(code ?? 1); });
    });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { appendLog(log, data); process.stdout.write(data); });
    resources.push(resource);
    resource.inspected = collect('start', 500);
    resource.inspected.catch(normalFailure); record();
    if (native && JSON.stringify(nativePin) !== JSON.stringify(resource.native_executable_after_spawn)) normalFailure(error('NATIVE_EXECUTABLE_CHANGED', 'Selected native executable changed across spawn'));
    return resource;
  }
  async function execute(command, args, options) {
    const resource = start(command, args, options);
    let onFailure;
    const failure = new Promise((_, reject) => {
      onFailure = () => reject(failureController.signal.reason);
      if (failureController.signal.aborted) onFailure(); else failureController.signal.addEventListener('abort', onFailure, { once: true });
    });
    try {
      const [code] = await Promise.race([Promise.all([resource.done, resource.inspected]), failure]);
      if (inspectionFailure) throw inspectionFailure;
      if (code !== 0) throw error('COMMAND_FAILED', `Command failed (${code}): ${command} ${args.join(' ')}`);
      return resource;
    } finally { failureController.signal.removeEventListener('abort', onFailure); }
  }
  function send(target, signal, phase, authority) {
    recorderProofs.noteSignal(target);
    const receipt = { phase, signal, target_kind: target < 0 ? 'group' : 'pid', target, authority, at_ms: performance.now() };
    if (!Number.isSafeInteger(target) || Math.abs(target) < 2 || target === process.pid) {
      receipt.errno = 'UNSAFE_TARGET'; latch(error('UNSAFE_TARGET', 'Refused unsafe owned signal target'));
    } else {
      try { process.kill(target, signal); receipt.sent = true; }
      catch (reason) { receipt.errno = reason.code ?? reason.name; if (reason.code !== 'ESRCH') latch(error(receipt.errno, `Owned ${receipt.target_kind} ${target} ${signal} failed: ${receipt.errno}`)); }
    }
    remember(inspection.signals, receipt, 128, 'signals_truncated');
  }
  function freshSignals(snapshot, signal, phase) {
    if (!snapshot) return;
    const groups = new Map();
    for (const row of snapshot.live.values()) {
      const pinned = identities.get(row.pid)?.lastLive;
      if (snapshot.revokedGroups.has(row.group)) continue;
      const display = snapshot.displayPlaceholders.has(row.pid) && freshOwnedChain(row, snapshot.live)
        && (!snapshot.alertPlaceholders.has(row.pid) || freshHelperParent(row, snapshot.live));
      if (snapshot.ancestorPids.has(row.pid) || zombie(row) || !pinned || row.identity !== pinned.identity && !display) continue;
      const authority = { pid: row.pid, group: row.group, started: row.started, identity_sha256: hash(pinned.identity), source: display ? 'fresh-owned-ancestry-display-placeholder' : 'fresh-matching-live-census' };
      if (row.group > 1 && !snapshot.ancestorGroups.has(row.group)) { if (!groups.has(row.group)) groups.set(row.group, authority); }
      else send(row.pid, signal, phase, authority);
    }
    for (const [group, authority] of groups) send(-group, signal, phase, authority);
  }
  async function stopResources() {
    clearInterval(monitor);
    const started = performance.now(), deadline = started + 1500, finalStart = deadline - 500;
    const awaitClosed = async (query, until) => {
      const remaining = Math.max(0, until - performance.now());
      if (!query.closedDone && remaining > 0) {
        let timer;
        await Promise.race([query.closed, new Promise(resolve => { timer = setTimeout(resolve, remaining); })]);
        clearTimeout(timer);
      }
      if (!query.closedDone) latch(error('QUERY_REAP_UNVERIFIED', 'Owned census helper termination could not be verified within its phase deadline'));
      return query.closedDone;
    };
    for (const resource of resources) if (liveHandle(resource) && !chromeExits.signalSuppressedGroups.has(resource.pid) && !esbuildSuppressedGroups.has(resource.pid) && !recorderSuppressedGroups.has(resource.pid)
        && !profilesExits.signalSuppressedGroups.has(resource.pid) && !selectedExits.signalSuppressedGroups.has(resource.pid)
        && ![...identities.values()].some(receipt => receipt.esbuildPin && receipt.lastLive.group === resource.pid)) send(-resource.pid, 'SIGTERM', 'cleanup-immediate', { source: 'live-direct-child-handle', pid: resource.pid, spawned_at: resource.started_at });
    if (inFlight) {
      const query = inFlight; query.cancel?.();
      await awaitClosed(query, Math.min(started + 500, finalStart));
    }
    const inspect = async (phase, until) => {
      if (inFlight && !await awaitClosed(inFlight, until)) return null;
      const cap = Math.max(0, Math.min(500, until - performance.now() - 100));
      if (cap < 1) { latch(error('BUDGET_EXHAUSTED', `Owned process inspection budget unavailable: ${phase}`)); return null; }
      const collection = collect(phase, cap), query = inFlight;
      let observed;
      try { observed = await collection; } catch (reason) { latch(reason); }
      if (query && !await awaitClosed(query, until)) return null;
      return observed ?? null;
    };
    const initial = await inspect('cleanup-initial', finalStart);
    freshSignals(initial, 'SIGTERM', 'cleanup-verified-term');
    const settle = Math.min(started + 500, finalStart) - performance.now();
    if (initial?.live.size && settle > 0) await delay(settle);
    const preKill = await inspect('cleanup-pre-kill', finalStart);
    freshSignals(preKill, 'SIGKILL', 'cleanup-verified-kill');
    const final = await inspect('cleanup-final', deadline);
    const duration = performance.now() - started, overrun = Math.max(0, duration - 1500);
    cleanupVerified = !!final && final.live.size === 0 && final.uncertain.size === 0 && final.pendingExitPids.size === 0 && final.unidentifiedPendingPids.size === 0 && queries.size === 0 && overrun === 0;
    if (!cleanupVerified) latch(error('CLEANUP_UNVERIFIED', 'Owned descendant termination unverified; runtime must be retained'));
    const known = new Set([...identities.keys(), ...resources.filter(resource => resource.pid).map(resource => resource.pid)]);
    const stopped = [...known].map(pid => {
      const historical = identities.get(pid), observed = final?.byPid.get(pid);
      return { pid, group: historical?.lastLive.group ?? pid, owned: true, observed_identity: historical?.lastLive.identity ?? null,
        last_observation: historical?.lastObservation ?? null, zombie: !!final?.zombies.has(pid),
        already_exited: !!initial && !initial.live.has(pid), terminated: !!final && !final.live.has(pid) && !final.uncertain.has(pid) && !final.pendingExitPids.has(pid),
        state: !final ? 'unverified' : final.uncertain.has(pid) ? 'identity-unverified' : final.pendingExitPids.has(pid) ? 'exit-raced-unverified' : final.zombies.has(pid) ? 'observed-zombie' : observed ? 'observed-ended' : 'absent' };
    });
    for (const query of queries) if (query.child?.pid) stopped.push({ pid: query.child.pid, group: query.child.pid, owned: true, observed_identity: null, already_exited: false, terminated: false, state: 'census-helper-unreaped' });
    json(join(evidence, 'descendants.json'), { complete: cleanupVerified, owner_pid: process.pid, evidence_root: evidence,
      storage_run_id: evidence.match(/\/\.artifacts\/runs\/([a-f0-9-]{36})\/evidence(?:\/|$)/)?.[1] ?? null,
      cleanup_duration_ms: duration, cleanup_budget_ms: 1500, deadline_overrun_ms: overrun, stopped, inspection });
    return stopped;
  }
  function cleanup() {
    cleanupPromise ??= stopResources().catch(reason => {
      cleanupVerified = false; latch(reason);
      return resources.filter(resource => resource.pid).map(resource => ({ pid: resource.pid, group: resource.pid, owned: true, already_exited: false, terminated: false }));
    });
    return cleanupPromise;
  }
  return { start, execute, cleanup, signal: failureController.signal, get failure() { return inspectionFailure; }, get cleanupVerified() { return cleanupVerified; } };
}

export class QaProfileError extends Error {
  constructor(code, message) { super(message); this.name = 'QaProfileError'; this.code = code; }
}

export function selectQaProfile(env) {
  const profile = env.STEELFLOW_QA_PROFILE ?? 'legacy';
  switch (profile) {
    case 'legacy': return { name: profile, fixture: selectOwnedFixture(env), backend: 'app.factory_bootstrap:create_legacy_fixture_app', mode: 'legacy_fixture' };
    case 'receipt-preview': {
      if (env.STEELFLOW_QA_ASSET_FAMILY !== undefined || env.STEELFLOW_QA_OBSERVER_FIXTURE !== undefined || env.STEELFLOW_QA_ASSET_FIXTURE !== undefined) throw new QaProfileError('profile_conflict', 'Receipt previews cannot combine legacy fixture flags');
      const factory = join(workspace, 'backend/tests/operations/receipt_preview.py');
      assertNoSymlink(factory);
      if (!existsSync(factory) || !lstatSync(factory).isFile()) throw new QaProfileError('receipt_fixture_unavailable', 'Fixed purchased receipt fixture is unavailable');
      return { name: profile, fixture: null, backend: 'tests.operations.receipt_preview:create_owned_receipt_app', mode: 'v3_contract_test' };
    }
    case 'miniature-preview': {
      if (env.STEELFLOW_QA_ASSET_FAMILY !== undefined || env.STEELFLOW_QA_OBSERVER_FIXTURE !== undefined || env.STEELFLOW_QA_ASSET_FIXTURE !== undefined) throw new QaProfileError('profile_conflict', 'Explicit profiles cannot combine legacy fixture flags');
      for (const file of ['tests/fixtures/miniature-preview/index.html', 'tests/fixtures/miniature-preview/main.tsx', 'tests/fixtures/miniature-preview/vite.config.mts', 'backend/app/miniature_preview_fixture.py']) {
        const target = join(workspace, file);
        assertNoSymlink(target);
        if (!existsSync(target) || !lstatSync(target).isFile()) throw new QaProfileError('preview_fixture_unavailable', `Fixed miniature-preview fixture is not delivered: ${file}`);
      }
      return { name: profile, fixture: 'miniature-preview', backend: 'app.miniature_preview_fixture:create_owned_preview_app', mode: 'v3_contract_test' };
    }
    case 'canonical':
      if (env.STEELFLOW_QA_ASSET_FAMILY !== undefined || env.STEELFLOW_QA_OBSERVER_FIXTURE !== undefined || env.STEELFLOW_QA_ASSET_FIXTURE !== undefined) throw new QaProfileError('profile_conflict', 'Explicit profiles cannot combine legacy fixture flags');
      return { name: profile, fixture: null, backend: 'app.main:create_app', mode: 'canonical' };
    default: throw new QaProfileError('unknown_profile', `Unknown STEELFLOW_QA_PROFILE: ${profile}`);
  }
}

async function waitHttp(url, resource, signal, check) {
  const deadline = Date.now() + 60_000;
  const monotonicDeadline = performance.now() + 60_000;
  const remaining = () => Math.min(deadline - Date.now(), monotonicDeadline - performance.now());
  while (remaining() > 0) {
    signal?.throwIfAborted();
    if (resource.exit_code !== null || resource.signal || resource.error) throw new Error(`Owned server exited before ready: ${url}`);
    try {
      const timeout = AbortSignal.timeout(Math.max(1, Math.floor(Math.min(1_000, remaining()))));
      const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (response.ok) { if (check) check(await response.json()); return; }
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
    }
    if (remaining() > 0) await delay(Math.min(100, remaining()), undefined, { signal });
  }
  throw new Error(`Owned server did not become ready: ${url}`);
}

/** Select only registered owned fixtures; family names are never interpreted as paths. */
export function selectOwnedFixture(env) {
  const family = env.STEELFLOW_QA_ASSET_FAMILY;
  if (family !== undefined) {
    if (env.STEELFLOW_QA_OBSERVER_FIXTURE !== undefined || env.STEELFLOW_QA_ASSET_FIXTURE !== undefined) throw new Error('Family fixture conflicts with legacy fixture flags');
    switch (family) {
      case 'hot-rolling': return 'hot-rolling';
      case 'steelmaking': return 'steelmaking';
      case 'mechanical-followers': return 'mechanical-followers';
      default: throw new Error('Unknown owned asset family fixture');
    }
  }
  return env.STEELFLOW_QA_OBSERVER_FIXTURE === '1' ? 'factory-observer'
    : env.STEELFLOW_QA_ASSET_FIXTURE === '1' ? 'factory-assets' : null;
}

export async function startServices(owner, env, signal) {
  const activeSignal = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal;
  const profile = selectQaProfile(env);
  const fixture = profile.fixture;
  json(join(env.STEELFLOW_EVIDENCE_DIR, 'profile.json'), profile);
  const apiPort = assertAllowedPort(env.STEELFLOW_QA_API_PORT);
  const webPort = assertAllowedPort(env.STEELFLOW_QA_WEB_PORT);
  if (!await portAvailable(apiPort) || !await portAvailable(webPort)) throw new Error('QA ports became occupied; refusing to reuse or stop occupants');
  const backend = owner.start(join(workspace, 'backend/.venv/bin/python'), ['-B', '-m', 'uvicorn', profile.backend, '--factory', '--host', '127.0.0.1', '--port', String(apiPort)], { cwd: join(workspace, 'backend') });
  if (!backend.pid) throw new Error('Backend spawn did not produce a PID');
  const identity = {
    attempt_id: env.STEELFLOW_QA_ATTEMPT_ID,
    db_fingerprint: fingerprintDatabase(env.STEELFLOW_E2E_DATABASE_PATH),
    pid: backend.pid,
    api_origin: `http://127.0.0.1:${apiPort}`,
    web_origin: `http://127.0.0.1:${webPort}`,
  };
  await waitHttp(`${identity.api_origin}/health`, backend, activeSignal, health => assertOwnedHealth(health, identity, { verifyWeb: false }));
  if (profile.name !== 'legacy') {
    const response = await fetch(`${identity.api_origin}/api/v1/world`, { signal: AbortSignal.timeout(5_000) });
    const payload = await response.json();
    json(join(env.STEELFLOW_EVIDENCE_DIR, 'profile-admission.json'), { profile: profile.name, status: response.status, payload });
    if (!response.ok || payload.schema_version !== 3) throw new QaProfileError('profile_bundle_unavailable', `${profile.name} schema3 bundle unavailable (HTTP ${response.status})`);
  }
  json(join(env.STEELFLOW_EVIDENCE_DIR, 'backend-identity.json'), identity);
  const vite = join(workspace, 'node_modules/vite/bin/vite.js');
  // This owned QA build explicitly opts into test diagnostics; normal builds stay off.
  env.VITE_STEELFLOW_QA_PROBE = '1';
  const fixtureConfig = fixture ? ['--config', join(workspace, `tests/fixtures/${fixture}/vite.config.mts`)] : [];
  await owner.execute(process.execPath, [vite, 'build', ...fixtureConfig, '--outDir', env.STEELFLOW_E2E_BUILD_DIR]);
  activeSignal.throwIfAborted();
  const frontend = owner.start(process.execPath, [vite, 'preview', ...fixtureConfig, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort', '--outDir', env.STEELFLOW_E2E_BUILD_DIR]);
  if (!frontend.pid) throw new Error('Frontend spawn did not produce a PID');
  await waitHttp(fixture ? `${identity.web_origin}/tests/fixtures/${fixture}/index.html` : identity.web_origin, frontend, activeSignal);
  const completeIdentity = { ...identity, web_pid: frontend.pid };
  await waitHttp(`${identity.api_origin}/health`, backend, activeSignal, health => assertOwnedHealth(health, completeIdentity));
  json(env.STEELFLOW_QA_IDENTITY_PATH, completeIdentity);
  return completeIdentity;
}

export function hostMetadata() {
  let gpu;
  try { gpu = execFileSync('/usr/sbin/system_profiler', ['SPDisplaysDataType', '-json'], { encoding: 'utf8', timeout: 15_000 }); }
  catch (error) { gpu = `unavailable: ${error.message}`; }
  return { platform: process.platform, arch: process.arch, node: process.version, gpu };
}
