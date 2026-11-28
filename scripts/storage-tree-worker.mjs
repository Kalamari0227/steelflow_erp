import * as fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const expired = () => Object.assign(new Error('Historical storage accounting authorization expired'), { code: 'STORAGE_SHUTDOWN_TIMEOUT' });

// One read-only syscall at a time in each worker; the coordinator dispatches at most four jobs.
export function measureHistorical(job, control) {
  const flags = new Int32Array(control, 0, 2), deadline = new BigInt64Array(control, 8, 1);
  const check = () => {
    const end = Atomics.load(deadline, 0);
    if (Atomics.load(flags, 0) || Atomics.load(flags, 1) !== job.generation || end && process.hrtime.bigint() >= end) throw expired();
  };
  const call = (name, ...args) => { check(); return fs[name](...args); };
  const statOrNull = target => {
    try { return call('lstatSync', target); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const diagnostics = { entries: [], seen: new Set(), bytes: 0, truncated: false, saturated: false };
  const capture = (target, stat) => {
    const relative = path.relative(job.root, path.resolve(target)), key = `${relative}:${stat.dev}:${stat.ino}`;
    if (diagnostics.seen.has(key)) return;
    if (diagnostics.saturated || diagnostics.entries.length === 16) { diagnostics.truncated = true; return; }
    const type = stat.isSymbolicLink() ? 'symlink' : stat.isSocket() ? 'socket' : stat.isFIFO() ? 'fifo' : stat.isBlockDevice() || stat.isCharacterDevice() ? 'device' : 'other';
    const entry = { path: relative, type, dev: stat.dev, ino: stat.ino, uid: stat.uid, gid: stat.gid, observed_at: new Date().toISOString(), mtime_ms: stat.mtimeMs };
    if (stat.isSymbolicLink()) {
      if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) entry.readlink_error = 'outside_workspace';
      else try {
        const bytes = Buffer.from(call('readlinkSync', target), 'utf8');
        entry.link_target_literal = bytes.subarray(0, 1024).toString('utf8');
        entry.link_target_truncated = bytes.length > 1024;
        diagnostics.truncated ||= entry.link_target_truncated;
      } catch (error) { entry.readlink_error = error.code ?? error.name; entry.disappeared = error.code === 'ENOENT'; }
    }
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + 1;
    const candidate = { runId: '00000000-0000-4000-8000-000000000000', captured_at: '2000-01-01T00:00:00.000Z', entries: [...diagnostics.entries, entry], truncated: diagnostics.truncated, recorded_bytes: diagnostics.bytes + bytes };
    if (Buffer.byteLength(JSON.stringify(candidate, null, 4)) > 16 * 1024) { diagnostics.truncated = true; diagnostics.saturated = true; return; }
    diagnostics.seen.add(key); diagnostics.entries.push(entry); diagnostics.bytes += bytes;
  };
  const tree = (target, prefetched) => {
    const stat = prefetched === undefined ? statOrNull(target) : prefetched;
    check();
    if (!stat) return { bytes: 0, unsafe: false };
    if (stat.isSymbolicLink() || !stat.isFile() && !stat.isDirectory()) { capture(target, stat); return { bytes: 0, unsafe: true }; }
    if (stat.isFile()) return { bytes: stat.size, unsafe: false };
    let names;
    try { names = call('readdirSync', target); }
    catch (error) { if (error.code === 'ENOENT' && !statOrNull(target)) return { bytes: 0, unsafe: false }; throw error; }
    const fresh = statOrNull(target);
    check();
    if (!fresh) return { bytes: 0, unsafe: false };
    if (fresh.isSymbolicLink() || !fresh.isDirectory() || fresh.dev !== stat.dev || fresh.ino !== stat.ino) throw new Error(`Storage directory changed during measurement: ${target}`);
    let bytes = 0, unsafe = false;
    for (const name of names) {
      const child = path.join(target, name), sibling = statOrNull(child);
      check();
      const result = !sibling || sibling.isFile() ? { bytes: sibling?.size ?? 0, unsafe: false } : tree(child, sibling);
      check(); bytes += result.bytes; unsafe ||= result.unsafe;
    }
    return { bytes, unsafe };
  };
  const runs = path.join(job.root, '.artifacts/runs');
  if (path.dirname(job.target) !== runs || !path.isAbsolute(job.root)) throw new Error('Unsafe historical storage path');
  let row;
  if (job.first) {
    if (call('realpathSync', job.root) !== job.root) throw new Error('Project root changed');
    for (const target of [path.join(job.root, '.artifacts'), runs]) {
      const stat = statOrNull(target);
      if (!stat) break;
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unsafe storage directory: ${target}`);
    }
    const stat = call('lstatSync', job.target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) row = { bytes: 0, unsafe: stat.isSymbolicLink() || !stat.isFile(), reason: 'unknown or symlink entry' };
  }
  row ??= tree(job.target);
  check();
  return { row, diagnostics };
}

export class HistoricalTrees {
  constructor(root) {
    this.root = root;
    this.control = new SharedArrayBuffer(16);
    this.flags = new Int32Array(this.control, 0, 2);
    this.deadline = new BigInt64Array(this.control, 8, 1);
    this.generation = 1; Atomics.store(this.flags, 1, this.generation);
    this.sequence = 0; this.slots = []; this.closed = false;
  }
  setDeadline(monotonicMs) {
    Atomics.store(this.deadline, 0, process.hrtime.bigint() + BigInt(Math.max(0, Math.floor((monotonicMs - performance.now()) * 1e6))));
  }
  async measure(request, authorize = () => {}) {
    authorize();
    if (this.closed || Atomics.load(this.flags, 0)) throw expired();
    let slot = this.slots.find(value => !value.pending);
    if (!slot) {
      if (this.slots.length === 4) throw new Error('Historical storage worker concurrency exceeded');
      const worker = new Worker(new URL(import.meta.url), { workerData: { control: this.control }, execArgv: [] });
      slot = { worker, pending: null, exited: false };
      worker.on('message', message => {
        const pending = slot.pending;
        if (!pending) { void this.close(); return; }
        slot.pending = null;
        try {
          pending.authorize();
          if (this.closed || message.id !== pending.job.id || message.generation !== pending.job.generation || message.target !== pending.job.target) {
            const error = new Error('Historical storage worker result identity changed');
            void this.close(); throw error;
          }
          if (message.error) throw Object.assign(new Error(message.error.message), message.error);
          if (!message.result || !Number.isFinite(message.result.row?.bytes) || message.result.row.bytes < 0 || typeof message.result.row.unsafe !== 'boolean' || !Array.isArray(message.result.diagnostics?.entries)) throw new Error('Malformed historical storage worker result');
          pending.resolve(message.result);
        } catch (error) { pending.reject(error); }
      });
      worker.on('error', error => { slot.pending?.reject(error); slot.pending = null; void this.close(); });
      worker.on('exit', code => {
        slot.exited = true; slot.pending?.reject(new Error(`Historical storage worker exited before settlement: ${code}`)); slot.pending = null;
        if (!this.closed) void this.close();
      });
      this.slots.push(slot);
    }
    const job = { ...request, root: this.root, generation: this.generation, id: ++this.sequence };
    return await new Promise((resolve, reject) => {
      slot.pending = { job, authorize, resolve, reject };
      try { authorize(); slot.worker.postMessage(job); }
      catch (error) { slot.pending = null; reject(error); }
    });
  }
  close() {
    if (this.closing) return this.closing;
    this.closed = true; Atomics.store(this.flags, 0, 1); Atomics.add(this.flags, 1, 1);
    for (const slot of this.slots) { slot.pending?.reject(expired()); slot.pending = null; }
    this.closing = Promise.all(this.slots.map(slot => slot.worker.terminate())).then(() => {
      if (this.slots.some(slot => !slot.exited)) throw new Error('Historical storage worker termination unverified');
    });
    return this.closing;
  }
}

if (!isMainThread) parentPort.on('message', job => {
  try {
    const result = measureHistorical(job, workerData.control);
    parentPort.postMessage({ id: job.id, generation: job.generation, target: job.target, result });
  } catch (error) {
    parentPort.postMessage({ id: job.id, generation: job.generation, target: job.target, error: { message: error.message, code: error.code, errno: error.errno, syscall: error.syscall, path: error.path, dest: error.dest } });
  }
});
