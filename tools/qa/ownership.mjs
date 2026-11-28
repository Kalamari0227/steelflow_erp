import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, lstatSync, mkdirSync, readFileSync, writeFileSync, fstatSync, readSync, closeSync } from 'node:fs';
import { dirname, basename, resolve, join, relative, isAbsolute } from 'node:path';
import { createServer } from 'node:net';
import { execFileSync } from 'node:child_process';

export const protectedPorts = Object.freeze([4180, 8180, 8000, 4173, 8002, 4175]);

export class QaStorageOwnershipError extends Error {
  constructor(message) { super(`QA storage ownership refused: ${message}`); this.name = 'QaStorageOwnershipError'; }
}

/** Authenticate the wrapper by its real directories, live ancestor and actual command. */
export function managedStorageRun(root, env = process.env) {
  if (env.STEELFLOW_STORAGE_WITNESS_FD !== '3') throw new QaStorageOwnershipError('live wrapper allocation descriptor is required');
  let witness;
  try {
    const stat = fstatSync(3);
    if (!stat.isFile() || stat.nlink !== 0 || stat.size < 1 || stat.size > 4096) throw new QaStorageOwnershipError('invalid allocation descriptor source');
    const bytes = Buffer.alloc(4097);
    const length = readSync(3, bytes, 0, bytes.length, null);
    if (length !== stat.size) throw new QaStorageOwnershipError('allocation descriptor is exhausted or malformed');
    witness = JSON.parse(bytes.subarray(0, length).toString('utf8'));
    const keys = Object.keys(witness).sort().join(',');
    if (witness?.version !== 1 || !['allocatedRoot,ownerPid,runId,version', 'allocatedRoot,ipcCleanupDelegation,ownerPid,runId,version'].includes(keys)
        || witness.ipcCleanupDelegation !== undefined && witness.ipcCleanupDelegation !== 'owned-chrome-r7') throw new QaStorageOwnershipError('unknown allocation descriptor');
  } catch (error) {
    if (error instanceof QaStorageOwnershipError) throw error;
    throw new QaStorageOwnershipError(`allocation descriptor could not be read: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    try { closeSync(3); } catch (error) { if (error.code !== 'EBADF') throw error; }
  }
  const evidence = dirname(env.ASSET_LOADER_EVIDENCE_ROOT ?? '');
  const run = dirname(evidence);
  const id = basename(run);
  if (witness.allocatedRoot !== run || witness.runId !== id) throw new QaStorageOwnershipError('environment does not match the actual wrapper allocation');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)
      || run !== join(resolve(root), '.artifacts', 'runs', id)
      || evidence !== join(run, 'evidence')
      || env.ASSET_LOADER_EVIDENCE_ROOT !== join(evidence, 'asset-loader')
      || env.TMPDIR !== join(run, 'runtime')) throw new QaStorageOwnershipError('wrapper-assigned evidence and runtime are required');
  const markerPath = join(run, 'storage-run.json');
  for (const directory of [root, run, evidence, env.TMPDIR]) {
    assertNoSymlink(directory);
    if (realpathSync(directory) !== resolve(directory) || !lstatSync(directory).isDirectory()) throw new QaStorageOwnershipError('managed directories must be canonical');
  }
  assertNoSymlink(markerPath);
  const stat = lstatSync(markerPath);
  if (!stat.isFile() || stat.nlink !== 1) throw new QaStorageOwnershipError('unsafe wrapper marker');
  const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
  if (marker.ownerPid !== witness.ownerPid) throw new QaStorageOwnershipError('marker does not match the allocation owner');
  if (marker.version !== 1 || marker.runId !== id || marker.category !== 'manual'
      || marker.status !== 'running' || marker.finishedAt !== null || marker.exitCode !== null || marker.signal !== null
      || !Number.isSafeInteger(marker.ownerPid) || marker.ownerPid <= 0
      || !Number.isFinite(Date.parse(marker.startedAt)) || Date.parse(marker.startedAt) > Date.now()
      || !Array.isArray(marker.command) || marker.command.length === 0
      || marker.command.some(part => typeof part !== 'string' || !part)) throw new QaStorageOwnershipError('invalid or completed manual wrapper marker');
  let census;
  try { census = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', timeout: 1000, maxBuffer: 2 * 1024 * 1024, detached: true, killSignal: 'SIGKILL' }); }
  catch (error) { throw new QaStorageOwnershipError(`prelaunch process inspection failed: ${error.code ?? error.signal ?? error.status}`); }
  const processes = census.trim().split('\n').map(line => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    return match ? { pid: Number(match[1]), parent: Number(match[2]), command: match[3] } : null;
  }).filter(Boolean);
  let cursor = process.ppid;
  const visited = new Set();
  while (cursor > 1 && cursor !== marker.ownerPid && !visited.has(cursor)) {
    visited.add(cursor);
    cursor = processes.find(entry => entry.pid === cursor)?.parent ?? 0;
  }
  const owner = processes.find(entry => entry.pid === marker.ownerPid);
  const wrapper = owner?.command.match(/(?:^|\s)(\S*scripts\/storage\.mjs)\s+run\s+--category\s+manual\s+--\s+(.*)$/);
  if (cursor !== marker.ownerPid || !wrapper || resolve(root, wrapper[1]) !== join(resolve(root), 'scripts/storage.mjs')
      || wrapper[2] !== marker.command.join(' ')) throw new QaStorageOwnershipError('marker must match the live ancestor wrapper command');
  process.kill(marker.ownerPid, 0);
  const ipcCleanupDelegated = witness.ipcCleanupDelegation === 'owned-chrome-r7';
  if (ipcCleanupDelegated && (marker.ipcCleanupDelegation !== witness.ipcCleanupDelegation || resolve(root, marker.command[1] ?? '') !== join(resolve(root), 'tools/qa/run.mjs')
      || marker.command[2] !== 'browser' || resolve(process.argv[1] ?? '') !== join(resolve(root), 'tools/qa/run.mjs') || process.argv[2] !== 'browser'
      || JSON.stringify(marker.command.slice(2)) !== JSON.stringify(process.argv.slice(2)))) throw new QaStorageOwnershipError('IPC cleanup capability does not match this authenticated browser command');
  return Object.freeze({ id, directory: run, evidence, runtime: env.TMPDIR, ownerPid: marker.ownerPid, marker, ipcCleanupDelegated });
}

export function resolveManagedEvidence(storage, key) {
  if (typeof key !== 'string' || !key || isAbsolute(key) || key.includes('\\')
      || key.split('/').some(part => !part || part === '.' || part === '..')) throw new QaStorageOwnershipError('evidence must be a relative task/scenario key without traversal');
  const target = resolve(storage.evidence, key);
  if (relative(storage.evidence, target).startsWith('..')) throw new QaStorageOwnershipError('evidence escaped the owned root');
  assertFreshEvidenceDirectory(target);
  return target;
}

export function assertNoSymlink(path) {
  for (let cursor = resolve(path); ; cursor = dirname(cursor)) {
    try {
      if (lstatSync(cursor).isSymbolicLink()) throw new Error(`QA evidence path must not traverse symlinks: ${cursor}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (cursor === dirname(cursor)) break;
  }
}

export function assertFreshEvidenceDirectory(path) {
  assertNoSymlink(path);
  try { lstatSync(path); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Error('Evidence directory already exists; use a fresh attempt path');
}

export function createOwnedEvidenceDirectory(path) {
  assertFreshEvidenceDirectory(path);
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(path);
  const token = randomUUID();
  writeFileSync(join(path, '.qa-owner.json'), JSON.stringify({ token, pid: process.pid }), { flag: 'wx', mode: 0o600 });
  return token;
}

export function verifyOwnedEvidenceDirectory(path, token) {
  const marker = join(path, '.qa-owner.json');
  assertNoSymlink(marker);
  const owner = JSON.parse(readFileSync(marker, 'utf8'));
  if (!token || owner.token !== token || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw new Error('Evidence directory is not owned by this QA attempt');
  process.kill(owner.pid, 0);
  return token;
}

export function assertAllowedPort(value) {
  const port = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || protectedPorts.includes(port)) {
    throw new Error(`Unsafe QA port: ${value}`);
  }
  return port;
}

export function fingerprintDatabase(path) {
  let canonical = resolve(path);
  try { canonical = realpathSync(canonical); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    canonical = join(realpathSync(dirname(canonical)), basename(canonical));
  }
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function assertOwnedHealth(health, expected, { verifyWeb = true } = {}) {
  if (!expected || typeof expected.attempt_id !== 'string' || !expected.attempt_id ||
      !/^[a-f0-9]{64}$/.test(expected.db_fingerprint) || !Number.isSafeInteger(expected.pid) || expected.pid <= 0) {
    throw new Error('Invalid owned process receipt');
  }
  for (const origin of [expected.api_origin, expected.web_origin]) {
    const url = new URL(origin);
    if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:') throw new Error('Foreign QA origin');
    assertAllowedPort(url.port);
  }
  if (health?.status !== 'ok' || health.qa?.attempt_id !== expected.attempt_id ||
      health.qa?.db_fingerprint !== expected.db_fingerprint || health.qa?.pid !== expected.pid) {
    throw new Error('Foreign QA health: attempt, database, or spawned PID mismatch');
  }
  process.kill(expected.pid, 0);
  const listeners = execFileSync('/usr/sbin/lsof', ['-nP', '-t', `-iTCP:${new URL(expected.api_origin).port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim().split('\n').map(Number);
  if (listeners.length !== 1 || listeners[0] !== expected.pid) throw new Error('Foreign QA listener PID');
  if (verifyWeb) {
    if (!Number.isSafeInteger(expected.web_pid) || expected.web_pid <= 0) throw new Error('Invalid owned web process receipt');
    const webListeners = execFileSync('/usr/sbin/lsof', ['-nP', '-t', `-iTCP:${new URL(expected.web_origin).port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim().split('\n').map(Number);
    if (webListeners.length !== 1 || webListeners[0] !== expected.web_pid) throw new Error('Foreign QA web listener PID');
  }
}

export async function portAvailable(port) {
  assertAllowedPort(port);
  const server = createServer();
  return new Promise((resolveAvailable, reject) => {
    server.once('error', error => error.code === 'EADDRINUSE' ? resolveAvailable(false) : reject(error));
    server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(error) : resolveAvailable(true)));
  });
}

export async function choosePorts(apiValue, webValue) {
  const requested = { api: assertAllowedPort(apiValue ?? 8003), web: assertAllowedPort(webValue ?? 4176) };
  if (requested.api === requested.web) throw new Error('QA API and web ports must differ');
  const occupied = [];
  for (let offset = 0; offset < 100; offset += 1) {
    const api = requested.api + offset;
    const web = requested.web + offset;
    if (protectedPorts.includes(api) || protectedPorts.includes(web) || api === web) continue;
    if (await portAvailable(api) && await portAvailable(web)) return { api, web, requested, occupied };
    occupied.push({ api, web });
    if (apiValue !== undefined || webValue !== undefined) throw new Error(`Requested QA ports occupied: ${api}/${web}`);
  }
  throw new Error('No unused QA port pair available');
}
