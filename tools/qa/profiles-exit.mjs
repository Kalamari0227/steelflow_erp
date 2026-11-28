import { canAcquireChrome } from './chrome-exit.mjs';
import { lstatSync, realpathSync, openSync, fstatSync, closeSync, constants } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { assertNoSymlink } from './ownership.mjs';
import { createHash } from 'node:crypto';

const command = '/usr/bin/profiles status -type enrollment';
const display = '(profiles)';
const digest = value => createHash('sha256').update(value).digest('hex');
const stable = (a, b) => !!a && !!b && ['pid', 'parent', 'group', 'started', 'uid'].every(key => a[key] === b[key]);
const full = row => !!row && /^[RS][s+<NLXW]*$/.test(row.state) && new Set(row.state.slice(1)).size === row.state.length - 1
  && !!row.command && !/^\(.+\)$/.test(row.command);
const sameLive = (a, b) => full(a) && stable(a, b) && a.command === b.command && a.identity === b.identity;
const fresh = query => query.parse_result === 'parsed' && query.status === 0 && query.signal === null && query.errno === null && query.reaped === true
  && Number.isSafeInteger(query.id) && query.id > 0 && query.started_monotonic_ms <= query.closed_monotonic_ms
  && query.closed_monotonic_ms <= performance.now() && performance.now() - query.closed_monotonic_ms <= 500;
const later = (query, prior) => query.id > prior.id && query.started_monotonic_ms > prior.closed_monotonic_ms
  && query.closed_monotonic_ms - prior.closed_monotonic_ms <= 500;

export class ProfilesExitTracker {
  constructor(dependencies) {
    this.dependencies = dependencies;
    this.records = new Map();
    this.external = new Map();
    this.signalSuppressedGroups = new Set();
  }

  binary() {
    try {
      const pin = this.dependencies.pin('/usr/bin/profiles');
      return pin?.path === '/usr/bin/profiles' && pin.uid === '0' && (BigInt(pin.mode) & 0o022n) === 0n
        && (BigInt(pin.mode) & 0o111n) !== 0n && /^[a-f0-9]{64}$/.test(pin.sha256) ? pin : null;
    } catch (reason) {
      if (!(reason instanceof Error)) throw reason;
      return null;
    }
  }

  chain(row, context) {
    const chain = [], visited = new Set([row.pid]);
    for (let parent = context.byPid.get(row.parent); parent && !visited.has(parent.pid); parent = context.byPid.get(parent.parent)) {
      visited.add(parent.pid);
      if (parent.uid !== this.dependencies.uid || !sameLive(parent, context.identities.get(parent.pid)?.lastLive)) return null;
      chain.push({ ...parent });
      const direct = context.resources.find(resource => resource.pid === parent.pid);
      if (direct) {
        return chain.length === 3 && chain[1].command === `${this.dependencies.node} ${this.dependencies.worker}`
          && chain[1].group === parent.pid && direct.args[0] === join(this.dependencies.workspace, 'node_modules/@playwright/test/cli.js')
          && direct.args[1] === 'test' && direct.args.includes('--headed') && direct.args.includes('--workers=1')
          && context.directLive(parent) && direct.command === this.dependencies.node
          && parent.command === [direct.command, ...direct.args].join(' ') && this.anchorCurrent(direct) ? chain : null;
      }
    }
    return null;
  }

  anchorCurrent(direct) {
    const pin = direct?.native_executable_pin;
    return !!pin && JSON.stringify(pin) === JSON.stringify(direct.native_executable_after_spawn)
      && JSON.stringify(pin) === JSON.stringify(this.dependencies.nativePin(direct.command));
  }

  profileBoundary(parent, context) {
    if (typeof parent?.command !== 'string') return null;
    const { storageRun: storage, env, evidence, ipc } = context.startup;
    const runtime = env.STEELFLOW_E2E_RUN_DIR, root = this.dependencies.workspace;
    if (!storage || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(storage.id)
        || storage.directory !== join(root, '.artifacts/runs', storage.id) || storage.runtime !== join(storage.directory, 'runtime')
        || storage.evidence !== join(storage.directory, 'evidence') || storage.ipcCleanupDelegated !== true
        || storage.marker?.runId !== storage.id || storage.marker.ownerPid !== storage.ownerPid || !Number.isSafeInteger(storage.ownerPid) || storage.ownerPid < 2
        || storage.marker.ipcCleanupDelegation !== 'owned-chrome-r7' || storage.marker.category !== 'manual'
        || storage.marker.status !== 'running' || storage.marker.finishedAt !== null
        || resolve(root, storage.marker.command?.[1] ?? '') !== join(root, 'tools/qa/run.mjs') || storage.marker.command[2] !== 'browser'
        || env.STEELFLOW_QA_MANAGED !== '1' || env.STEELFLOW_EVIDENCE_DIR !== evidence
        || typeof runtime !== 'string' || dirname(runtime) !== storage.runtime || !/^qa-[A-Za-z0-9]+$/.test(basename(runtime))
        || !evidence.startsWith(storage.evidence + '/') || ipc && ipc.run_id !== storage.id) return null;
    const selected = context.helpers.find(helper => parent.command.startsWith(helper.browser + ' ') && helper.current());
    if (!selected) return null;
    const tokens = parent.command.slice(selected.browser.length + 1).split(' ');
    if (tokens.some(token => !token || /["'\\\x00-\x20\x7f]/.test(token))) return null;
    const flags = tokens.filter(token => token.startsWith('--user-data-dir'));
    if (flags.length !== 1 || !flags[0].startsWith('--user-data-dir=')) return null;
    const profile = flags[0].slice('--user-data-dir='.length);
    if (resolve(profile) !== profile || dirname(profile) !== runtime || !/^playwright_chromiumdev_profile-[A-Za-z0-9]+$/.test(basename(profile))) return null;
    if (ipc?.candidate && (ipc.candidate.pid !== parent.pid || ipc.candidate.profile !== profile)) return null;
    const pinDirectory = path => {
      assertNoSymlink(path);
      if (realpathSync(path) !== path) throw new Error('Noncanonical profiles boundary');
      const identity = stat => ({ dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, mode: stat.mode, directory: stat.isDirectory() });
      const before = identity(lstatSync(path)), fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        if (!before.directory || before.uid !== this.dependencies.uid || (before.mode & 0o077) !== 0
            || JSON.stringify(before) !== JSON.stringify(identity(fstatSync(fd)))
            || JSON.stringify(before) !== JSON.stringify(identity(lstatSync(path)))) throw new Error('Changed profiles boundary');
        assertNoSymlink(path);
        if (realpathSync(path) !== path) throw new Error('Changed profiles canonical boundary');
        return { path, ...before };
      } finally { closeSync(fd); }
    };
    try {
      return { runtime: pinDirectory(runtime), profile: pinDirectory(profile) };
    } catch (reason) { if (!(reason instanceof Error)) throw reason; return null; }
  }

  capture(row, context) {
    if (this.dependencies.platform !== 'darwin' || row.command !== command || row.uid !== this.dependencies.uid || !full(row)
        || !fresh(context.query) || context.phase !== context.query.phase || this.records.has(row.pid)) return;
    const parent = context.byPid.get(row.parent), selected = context.helpers.find(helper => parent?.command.startsWith(helper.browser + ' ') && helper.current());
    const chain = selected && row.group === parent.group && this.chain(row, context), binary = chain && this.binary();
    const profile = binary && this.profileBoundary(parent, context);
    if (profile) this.records.set(row.pid, { original: { ...row }, first: context.query, chain, binary, profile, selected, status: 'live' });
  }

  suppress(record, row) {
    this.signalSuppressedGroups.add(record.original.group);
    this.signalSuppressedGroups.add(record.original.pid);
    if (row) this.signalSuppressedGroups.add(row.group);
  }

  concerns(row, identities) {
    return this.external.has(row.pid) || row.command === display && (identities.has(row.pid) || identities.has(row.parent)
      || [...identities.values()].some(receipt => receipt.lastLive.group === row.group));
  }

  observeExternal(context) {
    const pending = new Set(), failures = new Set(), created = new Set(), query = context.query;
    for (const row of context.byPid.values()) {
      if (context.identities.has(row.pid) || this.external.has(row.pid) || !this.concerns(row, context.identities)) continue;
      const parent = context.byPid.get(row.parent), chain = this.chain(row, context);
      const selected = context.helpers.find(helper => parent?.command.startsWith(helper.browser + ' ') && helper.current());
      const profile = selected && this.profileBoundary(parent, context), ipc = context.startup.ipc;
      const enrollment = context.enrollments.get(row.parent)?.enrollment;
      const startup = enrollment ? canAcquireChrome(enrollment, context.byPid, context.identities, context.directLive)
        : ipc?.lease === null && ['idle', 'pending'].includes(ipc.state);
      const valid = this.dependencies.platform === 'darwin' && ['monitor', 'start'].includes(context.phase) && query.phase === context.phase && fresh(query)
        && [row.pid, row.parent, row.group].every(Number.isSafeInteger) && row.pid > 1 && row.pid !== process.pid && row.pid !== row.parent && row.parent > 1 && row.group > 1
        && !context.resources.some(resource => resource.pid === row.pid) && row.uid === this.dependencies.uid && parent?.group === row.group
        && Date.parse(row.started) >= Date.parse(parent.started) && Date.parse(row.started) <= Date.parse(query.closed_at)
        && row.command === display && (row.state === '?' || /^[RS][s+<NLXW]*$/.test(row.state) && new Set(row.state.slice(1)).size === row.state.length - 1)
        && chain && profile && startup && ![...this.external.values()].some(record => record.observed.parent === row.parent
          && record.diagnostic.status === 'pending' && !created.has(record.observed.pid));
      const diagnostic = { pid: row.pid, parent: row.parent, group: row.group, uid: row.uid, started: row.started, state: row.state,
        display_sha256: digest(row.command), parent_identity_sha256: parent ? digest(parent.identity) : null,
        first_query: { id: query.id, phase: query.phase, started_monotonic_ms: query.started_monotonic_ms, closed_monotonic_ms: query.closed_monotonic_ms },
        owned: false, authority: 'none', identity_original: 'unavailable', executable: null, argv: null, status: valid ? 'pending' : 'rejected',
        kind: 'unidentified_external_observation' };
      this.external.set(row.pid, { observed: { ...row }, first: query, chain, profile, selected, diagnostic });
      created.add(row.pid);
    }
    for (const [pid, record] of this.external) {
      const row = context.byPid.get(pid), diagnostic = record.diagnostic;
      this.suppress({ original: record.observed }, row);
      if (diagnostic.status === 'pending' && created.has(pid)) { pending.add(pid); continue; }
      const independent = query.id > (record.confirmed ?? record.first).id
        && query.started_monotonic_ms > (record.confirmed ?? record.first).closed_monotonic_ms;
      let absent = !row && fresh(query) && context.phase === query.phase && independent;
      if (diagnostic.status === 'pending') {
        const chain = this.chain(record.observed, context), parent = context.byPid.get(record.observed.parent);
        const profile = parent && this.profileBoundary(parent, context);
        absent &&= later(query, record.first) && record.selected.current() && !!profile && JSON.stringify(profile) === JSON.stringify(record.profile)
          && !!chain && chain.length === record.chain.length && chain.every((value, index) => sameLive(value, record.chain[index]));
      }
      if (diagnostic.status !== 'rejected' && absent) {
        diagnostic.status = 'absent'; diagnostic.kind = 'unowned_observation_absent'; record.confirmed = query;
        diagnostic.absence_query = { id: query.id, started_monotonic_ms: query.started_monotonic_ms, closed_monotonic_ms: query.closed_monotonic_ms };
      } else {
        diagnostic.status = 'rejected'; diagnostic.kind = 'unowned_observation_rejected';
        pending.add(pid); failures.add(pid);
      }
    }
    return { pending, failures, diagnostics: [...this.external.values()].map(record => record.diagnostic) };
  }

  inspect(receipt, context) {
    const original = receipt.lastLive, row = context.byPid.get(original.pid), record = this.records.get(original.pid);
    if (!record && original.command !== command && row?.command !== display) return null;
    if ((!record || record.status === 'live') && sameLive(row, original)) return null;
    if ((!record || record.status === 'live') && (!row || row.state.startsWith('Z') && stable(row, original) && row.command === command)) return null;
    const tracked = record ?? { original };
    this.suppress(tracked, row);
    if (!record) return 'rejected';
    const query = context.query;
    const ended = !row || /^Z[s+<NLXW]*$/.test(row.state) && stable(row, original) && [command, display].includes(row.command);
    if (record.status === 'ended') {
      if (!fresh(query) || context.phase !== query.phase || query.id <= record.confirmed.id
          || query.started_monotonic_ms <= record.confirmed.closed_monotonic_ms || !ended || record.absent && row) return 'rejected';
      record.confirmed = query; record.absent ||= !row;
      return row ? 'zombie' : 'absent';
    }
    const binary = this.binary();
    const current = fresh(query) && context.phase === query.phase && binary && JSON.stringify(binary) === JSON.stringify(record.binary);
    if (record.status === 'live') {
      const enrollment = context.enrollments.get(original.parent)?.enrollment;
      const chain = this.chain(original, context);
      const profile = this.profileBoundary(context.byPid.get(original.parent) ?? {}, context);
      const lease = context.startup.ipc?.lease;
      const eligible = enrollment ? canAcquireChrome(enrollment, context.byPid, context.identities, context.directLive) : lease === null;
      if (!current || !later(query, record.first) || !stable(row, original) || row.command !== display || !full({ ...row, command })
          || !eligible || !record.selected.current()
          || !profile || JSON.stringify(profile) !== JSON.stringify(record.profile)
          || !chain || chain.length !== record.chain.length || chain.some((parent, index) => !sameLive(parent, record.chain[index]))) return 'rejected';
      record.status = 'pending'; record.pending = query; record.enrollment = enrollment;
      return 'pending';
    }
    const observedParent = context.byPid.get(original.parent);
    const profile = this.profileBoundary(observedParent ?? record.chain[0], context);
    const chainMatches = record.selected.current()
      && profile && JSON.stringify(profile) === JSON.stringify(record.profile) && record.chain.every(parent => {
      const observed = context.byPid.get(parent.pid);
      return !observed || sameLive(observed, parent);
    }) && this.anchorCurrent(context.resources.find(resource => resource.pid === record.chain.at(-1).pid));
    const independent = record.status === 'pending' ? later(query, record.pending)
      : query.id > record.confirmed.id && query.started_monotonic_ms > record.confirmed.closed_monotonic_ms;
    if (!current || !independent || !chainMatches || !ended) return 'rejected';
    record.status = 'ended'; record.confirmed = query; record.absent = !row;
    return row ? 'zombie' : 'absent';
  }

  get pendingPids() {
    return new Set([...this.records].filter(([, record]) => record.status === 'pending').map(([pid]) => pid));
  }
}
