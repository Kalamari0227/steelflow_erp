import { createHash } from 'node:crypto';
import { resolve, relative, isAbsolute } from 'node:path';

const digest = value => createHash('sha256').update(value).digest('hex');
export const sameProcess = (a, b) => !!a && !!b && ['pid', 'parent', 'group', 'started', 'uid'].every(key => a[key] === b[key]);
const alive = row => row && !row.state.startsWith('Z');
const full = row => alive(row) && row.command && !/^\(.+\)$/.test(row.command);
const beneath = (root, file) => {
  const suffix = relative(resolve(root), resolve(file));
  return suffix !== '' && suffix !== '..' && !suffix.startsWith('../') && !isAbsolute(suffix);
};

export function enrolledChrome(ipc, runId, runtime, pins, helpers, profileIdentity, queryStartedAt) {
  const browser = ipc?.browser_enrollment_observation, lease = ipc?.lease, profile = ipc?.candidate?.profile;
  if (!runId || !runtime || ipc?.run_id !== runId || ipc.state !== 'enrolled' || lease?.revoked !== false
      || !browser || ipc.candidate?.pid !== browser.pid || typeof profile !== 'string' || !beneath(runtime, profile)
      || !Number.isFinite(Date.parse(lease.enrolled_at)) || Date.parse(lease.enrolled_at) > Date.parse(queryStartedAt)
      || !Number.isFinite(Date.parse(queryStartedAt))) return null;
  const pinned = pins.get(browser.pid)?.lastLive;
  const selected = helpers.find(helper => pinned?.command.startsWith(helper.browser + ' ') && helper.current());
  if (!selected || !full(pinned) || !sameProcess(pinned, browser) || pinned.command !== browser.command
      || digest(pinned.command) !== browser.command_sha256 || lease?.browser?.command_sha256 !== browser.command_sha256
      || !sameProcess(lease.browser, browser) || lease.browser.command !== browser.command
      || !browser.command.includes(' --user-data-dir=' + profile + ' ')
      || lease.kernel?.pid !== browser.pid || lease.kernel?.type !== 'unix'
      || ipc.endpoint_observation?.verification !== 'kernel_bound'
      || !Array.isArray(ipc.endpoint_observation.acceptedKernelNames)
      || !ipc.endpoint_observation.acceptedKernelNames.every(value => typeof value === 'string')
      || !ipc.endpoint_observation.acceptedKernelNames.includes(lease.kernel.endpoint)
      || lease.profile?.type !== 'directory' || !Number.isSafeInteger(lease.profile.ino)
      || lease.profile.ino <= 0 || !profileIdentity
      || !['dev', 'ino', 'uid'].every(key => Number.isSafeInteger(lease.profile[key]) && lease.profile[key] === profileIdentity[key])
      || !Array.isArray(browser.owned_chain) || browser.owned_chain.length < 2
      || JSON.stringify(browser.owned_chain) !== JSON.stringify(lease.browser.owned_chain)
      || browser.owned_chain[0] !== browser.pid || new Set(browser.owned_chain).size !== browser.owned_chain.length
      || !Number.isSafeInteger(browser.uid) || browser.uid < 0
      || !Array.isArray(browser.owned_chain_observations) || browser.owned_chain_observations.length !== browser.owned_chain.length
      || JSON.stringify(browser.owned_chain_observations) !== JSON.stringify(lease.browser.owned_chain_observations)
      || browser.owned_chain_observations.some((parent, index) => !parent || parent.pid !== browser.owned_chain[index]
        || !Number.isSafeInteger(parent.uid) || parent.uid !== browser.uid || !sameProcess(pins.get(parent.pid)?.lastLive, parent)
        || digest(pins.get(parent.pid).lastLive.command) !== parent.command_sha256)) return null;
  return { browser: pinned, chain: browser.owned_chain, display: '(Google Chrome)', selected };
}

function ownedChain(enrollment, rows, pins, directLive, nodeDisplay, retiring) {
  const { browser, chain, display } = enrollment;
  if (!enrollment.selected.current() || !sameProcess(rows.get(browser.pid), browser)
      || (retiring ? rows.get(browser.pid).command !== display : rows.get(browser.pid).identity !== browser.identity)) return false;
  for (let i = 0; i < chain.length; i++) {
    const pinned = pins.get(chain[i])?.lastLive, current = rows.get(chain[i]);
    if (!full(pinned) || !alive(current) || !sameProcess(current, pinned)) return false;
    if (current.identity !== pinned.identity && (i > 0 || !retiring) && (!retiring || !nodeDisplay(pinned, current))) return false;
    if (i + 1 < chain.length && pinned.parent !== chain[i + 1]) return false;
    if (i === chain.length - 1 && !directLive(current)) return false;
  }
  return true;
}
export const canAcquireChrome = (enrollment, rows, pins, directLive) => ownedChain(enrollment, rows, pins, directLive, () => false, false);
export const canRetireChrome = (enrollment, rows, pins, directLive, nodeDisplay) => ownedChain(enrollment, rows, pins, directLive, nodeDisplay, true);

export class ChromeExitTracker {
  constructor() {
    this.groups = new Set();
    this.signalSuppressedGroups = new Set();
    this.pins = new Map();
    this.transitions = [];
    this.transitionsTruncated = false;
  }

  recordTransition(value) {
    if (this.transitions.length < 32) this.transitions.push(value);
    else this.transitionsTruncated = true;
  }

  retire(enrollment, rows, pins, helpers, queryId) {
    const browser = enrollment.browser;
    const members = new Set([browser.pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid, pin] of pins) if (!members.has(pid) && members.has(pin.lastLive.parent)) {
        members.add(pid);
        changed = true;
      }
    }
    for (const pid of members) {
      const pinned = pins.get(pid)?.lastLive, current = rows.get(pid);
      if (!pinned || !current) continue;
      const helper = helpers.find(value => pinned.command.startsWith(value.prefix + ' ') && value.current());
      const expected = pid === browser.pid ? enrollment.display : helper?.display;
      if (!sameProcess(current, pinned) || alive(current) && current.identity !== pinned.identity
          && !(expected && current.command === expected && pinned.parent === browser.pid && pinned.group === browser.group)) {
        if (pid !== browser.pid || current.command !== enrollment.display || !sameProcess(current, pinned)) return false;
      }
    }
    this.groups.add(browser.group);
    this.signalSuppressedGroups.add(browser.group);
    for (const pid of members) {
      const pinned = pins.get(pid)?.lastLive;
      if (pinned && !this.pins.has(pid)) {
        this.pins.set(pid, { pinned, queryId });
        this.recordTransition({ kind: 'chrome_exit_revoked', pid, parent: pinned.parent, group: pinned.group,
          started: pinned.started, query_id: queryId, identity_sha256: digest(pinned.identity) });
      }
    }
    return true;
  }

  observe(rows, queryId) {
    const pending = new Set(), failures = new Set();
    for (const [pid, record] of this.pins) {
      const row = rows.get(pid);
      if (record.queryId === queryId) { if (row && alive(row)) pending.add(pid); continue; }
      if (!row || row.state.startsWith('Z') && sameProcess(row, record.pinned)) {
        if (!record.resolved) this.recordTransition({ kind: 'chrome_exit_confirmed', pid, query_id: queryId, observation: row ? 'zombie' : 'absent' });
        record.resolved = true;
      } else {
        pending.add(pid);
        failures.add(pid);
      }
    }
    const blocked = new Set(this.pins.keys());
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of rows.values()) if (!blocked.has(row.pid) && (this.groups.has(row.group) || blocked.has(row.parent))) {
        blocked.add(row.pid);
        changed = true;
      }
    }
    for (const pid of blocked) {
      const row = rows.get(pid);
      if (alive(row)) this.signalSuppressedGroups.add(row.group);
      if (!this.pins.has(pid) && alive(row)) { pending.add(pid); failures.add(pid); }
    }
    return { blocked, pending, failures };
  }
}

const stableSelectedProcess = (a, b) => !!a && !!b && ['pid', 'parent', 'group', 'started', 'uid'].every(key => a[key] === b[key]);
const freshSelectedQuery = query => query.parse_result === 'parsed' && query.status === 0 && query.signal === null
  && query.errno === null && query.reaped === true && Number.isSafeInteger(query.id) && query.id > 0
  && query.started_monotonic_ms <= query.closed_monotonic_ms && query.closed_monotonic_ms <= performance.now()
  && performance.now() - query.closed_monotonic_ms <= 500;

export class SelectedBinaryExitTracker {
  constructor(platform, uid) {
    this.platform = platform;
    this.uid = uid;
    this.records = new Map();
    this.signalSuppressedGroups = new Set();
    this.transitions = [];
    this.transitionsTruncated = false;
  }

  transition(record, kind, query, observation) {
    if (this.transitions.length >= 32) { this.transitionsTruncated = true; return; }
    this.transitions.push({ kind, role: record.kind, pid: record.original.pid, parent: record.original.parent,
      group: record.original.group, started: record.original.started, query_id: query.id, observation,
      original_command_sha256: digest(record.original.command), display_sha256: digest(record.display), decision: record.decision });
  }

  capture(row, descriptor, query, phase) {
    if (this.platform !== 'darwin' || row.uid !== this.uid || !full(row) || !freshSelectedQuery(query) || phase !== query.phase
        || (this.records.has(row.pid) && this.records.get(row.pid).status !== 'live')) return;
    this.records.set(row.pid, { ...descriptor, original: { ...row }, first: query, status: 'live' });
  }

  suppress(record, row) {
    this.signalSuppressedGroups.add(record.original.group);
    this.signalSuppressedGroups.add(record.original.pid);
    for (const parent of record.chain) this.signalSuppressedGroups.add(parent.group);
    if (row) this.signalSuppressedGroups.add(row.group);
  }

  inspect(pid, rows, query, phase, ownedWorkerPlaceholder = () => false) {
    const record = this.records.get(pid), row = rows.get(pid);
    if (!record) return null;
    if (record.status === 'live' && (!row || !row.state.startsWith('Z') && row.command === record.original.command && stableSelectedProcess(row, record.original)
        || row.state.startsWith('Z') && stableSelectedProcess(row, record.original) && record.current())) return null;
    this.suppress(record, row);
    if (record.status === 'confirmed') {
      if (freshSelectedQuery(query) && phase === query.phase && query.id > record.confirmed.id
          && query.started_monotonic_ms > record.confirmed.closed_monotonic_ms
          && (!row || !record.absent && row.state.startsWith('Z') && stableSelectedProcess(row, record.original))) {
        record.confirmed = query; record.absent ||= !row;
        return row ? 'zombie' : 'absent';
      }
      record.status = 'rejected';
      this.transition(record, 'selected_exit_rejected', query, row ? row.state : 'absent');
      return 'rejected';
    }
    const naturalCandidate = record.naturalExitStates?.includes(row?.state) && row?.command === record.display;
    const naturalPending = record.naturalPending || naturalCandidate;
    const mismatchedParents = record.chain.filter(parent => {
      const current = rows.get(parent.pid);
      if (record.observationOnly || naturalPending) return !current || !full(current) || !stableSelectedProcess(current, parent) || current.identity !== parent.identity;
      return current && !(stableSelectedProcess(current, parent) && (current.state.startsWith('Z') || full(current) && current.identity === parent.identity));
    });
    const validChain = mismatchedParents.length === 0;
    const fresh = freshSelectedQuery(query) && phase === query.phase;
    const later = prior => query.id > prior.id && query.started_monotonic_ms > prior.closed_monotonic_ms;
    const binaryCurrent = record.current() && (!naturalPending || record.naturalCurrent());
    record.decision = { fresh, chain_valid: validChain, binary_current: binaryCurrent,
      stable: stableSelectedProcess(row, record.original), exact_display: row?.command === record.display,
      chain_mismatches: mismatchedParents.slice(0, 4).map(parent => {
        const current = rows.get(parent.pid);
        return { pid: parent.pid, stable: stableSelectedProcess(current, parent), state: current?.state.slice(0, 16) ?? null,
          command_sha256: current ? digest(current.command) : null, original_command_sha256: digest(parent.command) };
      }) };
    if (record.status === 'live') {
      if (fresh && later(record.first) && stableSelectedProcess(row, record.original) && row.command === record.display
          && (record.states.includes(row.state) || naturalCandidate) && validChain && binaryCurrent) {
        record.status = 'pending'; record.pending = query; record.pendingState = row.state;
        if (naturalCandidate) { record.naturalPending = true; record.lastPending = query; record.observations = 0; }
        this.transition(record, 'selected_exit_revoked', query, row.state);
        return 'pending';
      }
    } else if (record.status === 'pending' && naturalPending && !record.workerPrecursor) {
      const previous = record.lastPending ?? record.pending;
      const bounded = performance.now() - record.pending.closed_monotonic_ms <= 500
        && query.closed_monotonic_ms - record.pending.closed_monotonic_ms <= 500;
      const exact = naturalCandidate && stableSelectedProcess(row, record.original);
      const repeated = query.id === previous.id && query.started_monotonic_ms === previous.started_monotonic_ms
        && query.closed_monotonic_ms === previous.closed_monotonic_ms;
      if (fresh && validChain && binaryCurrent && bounded && (exact || !row)) {
        if (repeated && exact) return 'pending';
        if (later(previous) && (record.observations ?? 0) < 3) {
          record.naturalPending = true; record.lastPending = query; record.observations = (record.observations ?? 0) + 1;
          if (!row) {
            this.transition(record, 'selected_exit_confirmed', query, 'absent');
            record.status = 'confirmed'; record.confirmed = query; record.absent = true;
            return 'absent';
          }
          if (record.observations < 3) return 'pending';
        }
      }
    } else if (record.status === 'pending' && record.workerPrecursor) {
      if (fresh && validChain && binaryCurrent && later(record.workerPrecursor) && !row
          && performance.now() - record.pending.closed_monotonic_ms <= 500
          && query.closed_monotonic_ms - record.pending.closed_monotonic_ms <= 500) {
        record.status = 'confirmed'; record.confirmed = query; record.absent = true;
        this.transition(record, 'selected_exit_confirmed', query, 'absent');
        return 'absent';
      }
    } else if (record.status === 'pending' && record.kind === 'chrome-helper' && !record.observationOnly && !naturalPending
        && record.pendingState === 'S' && !row && fresh && binaryCurrent && later(record.pending)
        && performance.now() - record.pending.closed_monotonic_ms <= 500
        && query.closed_monotonic_ms - record.pending.closed_monotonic_ms <= 500
        && mismatchedParents.length === 1) {
      const parent = mismatchedParents[0], current = rows.get(parent.pid);
      if (full(parent) && stableSelectedProcess(current, parent) && current.state === '?E' && current.command === '(node)'
          && ownedWorkerPlaceholder(parent, record)) {
        // Observation only: keep the original deadline and permanent signal revocation.
        record.workerPrecursor = query;
        this.transition(record, 'selected_exit_worker_pending', query, 'absent');
        return 'pending';
      }
    } else if (record.status !== 'rejected' && fresh && validChain && binaryCurrent
        && later(record.pending) && query.closed_monotonic_ms - record.pending.closed_monotonic_ms <= 500
        && (!row || !record.observationOnly && row.state.startsWith('Z') && stableSelectedProcess(row, record.original))) {
      if (record.status !== 'confirmed') this.transition(record, 'selected_exit_confirmed', query, row ? 'zombie' : 'absent');
      record.status = 'confirmed'; record.confirmed = query; record.absent = !row;
      return row ? 'zombie' : 'absent';
    } else if (record.status === 'pending' && fresh && query.id === record.pending.id
        && query.started_monotonic_ms === record.pending.started_monotonic_ms
        && query.closed_monotonic_ms === record.pending.closed_monotonic_ms
        && stableSelectedProcess(row, record.original) && row.command === record.display && validChain && binaryCurrent) return 'pending';
    record.status = 'rejected';
    this.transition(record, 'selected_exit_rejected', query, row ? row.state : 'absent');
    return 'rejected';
  }
}
