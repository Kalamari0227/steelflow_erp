import { expect, test as base } from '@playwright/test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { resolveManagedEvidence, assertAllowedPort, assertNoSymlink, assertOwnedHealth, choosePorts, createOwnedEvidenceDirectory, verifyOwnedEvidenceDirectory } from '../tools/qa/ownership.mjs';
import { assertBrowserResults, assertFrozenSnapshot, processOwner, selectQaProfile, snapshot, startServices, workspace } from '../tools/qa/runtime.mjs';
import { readQaIdentity } from './helpers/qaIdentity';
import { readWorld, recordJson, test } from './helpers/operations';
import { verifyAllocationBoundary } from './helpers/qaAllocation.mjs';
import { verifyProcessIdentityBoundary } from './helpers/qaProcessOwnership.mjs';

const execute = promisify(execFile);
const matrix = z.array(z.number().finite()).length(16);
const sceneSchema = z.object({ runId: z.string(), revision: z.number(), authoritativeElapsedMs: z.number(), stale: z.literal(false), materials: z.array(z.object({ id: z.string(), worldRunId: z.string(), worldRevision: z.number(), matrixWorld: matrix })), camera: z.object({ matrixWorld: matrix, projectionMatrix: matrix }) });

async function ownedStorage() {
  const assigned = process.env.ASSET_LOADER_EVIDENCE_ROOT;
  const evidence = process.env.STEELFLOW_EVIDENCE_DIR;
  if (!assigned || !evidence) throw new Error('Storage wrapper evidence is required');
  verifyOwnedEvidenceDirectory(evidence, process.env.STEELFLOW_QA_EVIDENCE_TOKEN);
  const storage = z.object({ id: z.string().uuid(), directory: z.string(), evidence: z.string(), runtime: z.string(), ownerPid: z.number().int().positive(), marker: z.record(z.string(), z.unknown()) }).parse(JSON.parse(await readFile(join(evidence, 'storage.json'), 'utf8')));
  expect(storage.evidence).toBe(dirname(assigned));
  expect(storage.runtime).toBe(join(storage.directory, 'runtime'));
  expect(process.env.STEELFLOW_STORAGE_WITNESS_FD).toBeUndefined();
  return storage;
}

test('owned_profile_receipt', async ({ page, request }, testInfo) => {
  const storage = await ownedStorage();
  const identity = await readQaIdentity();
  const world = await readWorld(request);
  const profile = selectQaProfile(process.env);
  expect(profile.name).toBe('legacy');
  expect(process.env.STEELFLOW_E2E_DATABASE_PATH).toBe(join(process.env.STEELFLOW_E2E_RUN_DIR ?? '', 'steelflow.sqlite'));
  expect(process.env.STEELFLOW_E2E_RUN_DIR?.startsWith(`${storage.runtime}/qa-`)).toBe(true);
  expect(process.env.STEELFLOW_EVIDENCE_DIR?.startsWith(`${storage.evidence}/task-1-`)).toBe(true);
  expect(process.env.PYTHONDONTWRITEBYTECODE).toBe('1');
  await page.goto('/');
  await expect(page.locator('canvas')).toBeVisible();
  await expect.poll(() => page.locator('canvas').getAttribute('data-scene-state')).not.toBeNull();
  const scene = sceneSchema.parse(JSON.parse(await page.locator('canvas').getAttribute('data-scene-state') ?? 'null'));
  expect({ id: scene.runId, revision: scene.revision, elapsed: scene.authoritativeElapsedMs }).toEqual({ id: world.run.id, revision: world.run.revision, elapsed: world.run.elapsed_ms });
  expect(scene.materials.map(row => row.id).sort()).toEqual(world.materials.map(row => row.id).sort());
  expect(scene.materials.every(row => row.worldRunId === world.run.id && row.worldRevision === world.run.revision)).toBe(true);
  await recordJson(testInfo, 'owned-profile-receipt', { storage, profile, identity, world, scene, qualification: 'legacy harness only; miniature-preview and canonical admission are separate' });
  await page.screenshot({ path: testInfo.outputPath('owned-profile.png'), fullPage: true });
});

base('reject_foreign_or_unknown_profile', async ({ page, request }, testInfo) => {
  base.setTimeout(180_000);
  const storage = await ownedStorage();
  const identity = await readQaIdentity();
  const initial = await readWorld(request);
  const health = await (await request.get('/health')).json();
  const observations: { scenario: string; rejection: string }[] = [];
  function rejected(scenario: string, action: () => unknown, expected: RegExp) {
    let rejection = '';
    try { action(); } catch (error) { if (!(error instanceof Error)) throw error; rejection = error.message; }
    observations.push({ scenario, rejection });
    expect(rejection, scenario).toMatch(expected);
  }
  rejected('unknown profile', () => selectQaProfile({ STEELFLOW_QA_PROFILE: '../foreign' }), /Unknown STEELFLOW_QA_PROFILE/);
  rejected('canonical legacy flags conflict', () => selectQaProfile({ STEELFLOW_QA_PROFILE: 'canonical', STEELFLOW_QA_OBSERVER_FIXTURE: '1' }), /cannot combine legacy fixture/);
  for (const port of [4180, 8180, 8000, 4173, 8002, 4175]) rejected(`protected port ${port}`, () => assertAllowedPort(port), /Unsafe QA port/);
  rejected('foreign PID', () => assertOwnedHealth({ ...health, qa: { ...health.qa, pid: process.pid } }, identity), /spawned PID mismatch/);
  rejected('stale attempt', () => assertOwnedHealth({ ...health, qa: { ...health.qa, attempt_id: 'stale' } }, identity), /attempt, database, or spawned PID mismatch/);
  for (const key of ['/tmp/foreign', '../outside', 'task/../outside', 'task//outside', './task', 'task\\outside']) rejected(`unsafe key ${key}`, () => resolveManagedEvidence(storage, key), /relative task\/scenario key/);
  const currentKey = process.env.STEELFLOW_EVIDENCE_DIR?.slice(storage.evidence.length + 1);
  if (!currentKey) throw new Error('Missing owned scenario key');
  rejected('existing evidence', () => resolveManagedEvidence(storage, currentKey), /already exists/);
  rejected('symlink path', () => assertNoSymlink(join(workspace, 'node_modules', 'foreign-evidence')), /must not traverse symlinks/);
  const fixture = join(process.env.STEELFLOW_E2E_RUN_DIR ?? storage.runtime, `negative-${randomUUID()}`);
  await mkdir(join(fixture, 'tools/qa'), { recursive: true });
  for (const file of ['runtime.mjs', 'ownership.mjs']) await copyFile(join(workspace, 'tools/qa', file), join(fixture, 'tools/qa', file));
  // The exact production selector in an isolated source root without Task 5's future fixture.
  await expect(execute(process.execPath, ['--input-type=module', '-e', `import {selectQaProfile} from ${JSON.stringify(pathToFileURL(join(fixture, 'tools/qa/runtime.mjs')).href)};try{selectQaProfile({STEELFLOW_QA_PROFILE:'miniature-preview'})}catch(error){console.error(error.code);process.exitCode=1}`], { env: process.env })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('preview_fixture_unavailable') });
  const allocation = await verifyAllocationBoundary(join(fixture, 'allocation'));
  expect(allocation.cases.map(row => row.mode)).toEqual(['valid', 'copied', 'missing', 'tampered', 'foreign-owner', 'completed', 'forged-command', 'malformed']);
  expect(allocation.cases.every(row => row.genuine_marker_unchanged)).toBe(true);
  await recordJson(testInfo, 'allocation-boundaries', allocation);
  const identityBoundary = await verifyProcessIdentityBoundary(join(fixture, 'process-identity'));
  expect(identityBoundary.results.map(row => row.phase)).toEqual(['reused', 'unavailable', 'zombie', 'write-failure', 'display-reparented', 'display-start', 'display-group', 'display-no-chain', 'display-ambiguous', 'display-arbitrary', 'display-unknown', 'display-worker-prefix', 'display-worker-suffix', 'display-worker-script', 'display-worker-extra', 'display-worker-boundary', 'display-worker-parent', 'display-worker-start', 'display-worker-group', 'display-worker-no-chain', 'display-worker-unowned']);
  expect(identityBoundary.results.every(row => row.foreign_survived && row.cleanup_unverified === !['zombie', 'display-worker-unowned'].includes(row.phase))).toBe(true);
  await recordJson(testInfo, 'process-identity-boundaries', identityBoundary);
  const mutable = join(fixture, 'source.txt');
  await writeFile(mutable, 'original');
  const frozen = snapshot([mutable]);
  await writeFile(mutable, 'changed');
  rejected('dirty source', () => assertFrozenSnapshot(frozen, [mutable]), /Source changed during verification/);
  const title = ['contract'];
  const passing = { status: 'passed', assertion_count: 1, assertions: [{ test: title, passed: true }], tests: [{ title, status: 'passed', expectedStatus: 'passed', retry: 0 }] };
  expect(() => assertBrowserResults(passing, 1)).not.toThrow();
  for (const [scenario, result, count] of [
    ['no tests', { ...passing, tests: [] }, 0],
    ['invented assertion count', { ...passing, assertion_count: 99 }, 1],
    ['failed assertion claimed passed', { ...passing, assertions: [{ test: title, passed: false }] }, 1],
    ['skipped claimed passed', { ...passing, tests: [{ ...passing.tests[0], status: 'skipped' }] }, 1],
    ['retry claimed passed', { ...passing, tests: [{ ...passing.tests[0], retry: 1 }] }, 1],
    ['incomplete discovery claimed passed', passing, 2],
  ] as const) rejected(scenario, () => assertBrowserResults(result, count), /Missing assertions.*forged/);

  // Real canonical app and fresh owned DB: admission failure must not launch legacy.
  const canonicalEvidence = testInfo.outputPath('canonical-admission');
  createOwnedEvidenceDirectory(canonicalEvidence);
  const ports = await choosePorts();
  const canonicalEnv = { ...process.env, STEELFLOW_QA_PROFILE: 'canonical', STEELFLOW_QA_API_PORT: String(ports.api), STEELFLOW_QA_WEB_PORT: String(ports.web), STEELFLOW_EVIDENCE_DIR: canonicalEvidence, STEELFLOW_E2E_DATABASE_PATH: join(fixture, 'canonical.sqlite'), STEELFLOW_DATABASE_URL: `sqlite+aiosqlite:///${join(fixture, 'canonical.sqlite')}` };
  const canonicalOwner = processOwner(canonicalEvidence, canonicalEnv);
  try { await expect(startServices(canonicalOwner, canonicalEnv)).rejects.toMatchObject({ name: 'QaProfileError', code: 'profile_bundle_unavailable' }); }
  finally { expect((await canonicalOwner.cleanup()).every(row => row.terminated)).toBe(true); }

  // Exercise the unchanged storage wrapper with an isolated small policy and real nested groups.
  const runner = join(fixture, 'owned-descendants.mjs');
  const code = String.raw`import { join, dirname } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import { processOwner, json } from ${JSON.stringify(new URL('../tools/qa/runtime.mjs', import.meta.url).href)};
import { readFixturePid } from ${JSON.stringify(new URL('./helpers/qaFixturePid.mjs', import.meta.url).href)};
const evidence=dirname(process.env.ASSET_LOADER_EVIDENCE_ROOT), runtime=process.env.TMPDIR, mode=process.argv[2];
const owner=processOwner(evidence,process.env); let finishing;
async function finish(reason){ if(finishing)return finishing; finishing=(async()=>{const stopped=await owner.cleanup();json(join(evidence,'nested-cleanup.json'),{reason,stopped});process.exitCode=1;})();return finishing; }
process.on('SIGTERM',()=>void finish('SIGTERM'));process.on('SIGINT',()=>void finish('SIGINT'));
const grandchild="process.on('SIGTERM',()=>{});process.stdout.write(JSON.stringify({kind:'grandchild_ready',pid:process.pid})+String.fromCharCode(10));setInterval(()=>{},1000)";
const childCode="const{spawn}=require('node:child_process');const{writeFileSync}=require('node:fs');process.on('SIGTERM',()=>{});const child=spawn(process.execPath,['-e',"+JSON.stringify(grandchild)+"],{detached:true,stdio:['ignore','pipe','pipe']});child.stderr.pipe(process.stderr);const fail=error=>{console.error(error.code);if(child.exitCode===null)child.kill('SIGKILL');process.exitCode=1;};import("+JSON.stringify(${JSON.stringify(new URL('./helpers/qaFixturePid.mjs', import.meta.url).href)})+").then(async({readFixturePid})=>{try{const record=await readFixturePid(child.stdout,{kind:'grandchild_ready',expectedPid:child.pid,onObservation:row=>writeFileSync("+JSON.stringify(join(evidence,'protocol-grandchild.json'))+",JSON.stringify(row)),onFailure:fail});process.stdout.write(JSON.stringify({kind:'family_ready',child:process.pid,grandchild:record.pid})+String.fromCharCode(10));}catch(error){fail(error);}});";
const child=owner.start(process.execPath,['-e',childCode]);
try{const record=await readFixturePid(child.child.stdout,{kind:'family_ready',expectedPid:child.child.pid,onObservation:row=>json(join(evidence,'protocol-family.json'),row),onFailure:error=>void finish(error.code)});json(join(evidence,'nested-pids.json'),{child:record.child,grandchild:record.grandchild});if(mode==='quota')writeFileSync(join(runtime,'quota.bin'),Buffer.alloc(2*1024*1024));else if(mode==='cancel')process.kill(process.ppid,'SIGTERM');else await finish('intentional command failure');}catch(error){await finish(error.code);}
`;
  await writeFile(runner, code);
  for (const mode of ['quota', 'cancel', 'failure']) {
    const root = join(fixture, mode);
    await mkdir(join(root, 'scripts'), { recursive: true });
    await copyFile(join(workspace, 'scripts/storage.mjs'), join(root, 'scripts/storage.mjs'));
    const policy = JSON.parse(await readFile(join(workspace, 'storage-policy.json'), 'utf8'));
    await writeFile(join(root, 'storage-policy.json'), JSON.stringify({ ...policy, maxRunBytes: 1024 * 1024, maxManagedBytes: 8 * 1024 * 1024, minFreeBytes: 0 }));
    let output = '', stdout = '';
    try {
      const result = await execute(process.execPath, [join(root, 'scripts/storage.mjs'), 'run', '--category', 'manual', '--', process.execPath, runner, mode], { cwd: root, env: { ...process.env, ASSET_LOADER_EVIDENCE_ROOT: undefined, ASSET_PIPELINE_EVIDENCE_ROOT: undefined }, timeout: 20_000 });
      output = result.stderr; stdout = result.stdout;
    }
    catch (error) {
      if (!(error instanceof Error) || !('stderr' in error) || typeof error.stderr !== 'string') throw error;
      output = error.stderr;
      if ('stdout' in error && typeof error.stdout === 'string') stdout = error.stdout;
    }
    await recordJson(testInfo, `nested-${mode}-invocation`, { stdout, stderr: output });
    expect(output, mode).toContain('Storage run ');
    const nestedId = output.match(/Storage run ([a-f0-9-]+):/)?.[1];
    if (!nestedId) throw new Error('Nested fixture did not create a managed run');
    const nestedRoot = join(root, '.artifacts/runs', nestedId);
    await cp(join(nestedRoot, 'evidence'), testInfo.outputPath(`nested-${mode}-evidence`), { recursive: true });
    const marker = JSON.parse(await readFile(join(nestedRoot, 'storage-run.json'), 'utf8'));
    expect(marker.status, mode).toBe('failed');
    if (mode === 'quota') expect(marker.reason).toContain('byte limit exceeded');
    if (mode === 'cancel') expect(marker.reason).toContain('Forwarded SIGTERM');
    const cleanup = JSON.parse(await readFile(join(nestedRoot, 'evidence/nested-cleanup.json'), 'utf8'));
    for (const channel of ['grandchild', 'family']) {
      const protocol = JSON.parse(await readFile(join(nestedRoot, `evidence/protocol-${channel}.json`), 'utf8'));
      expect(protocol.code, `${mode} ${channel} PID protocol`).toBe('PID_FRAME_READY');
    }
    const descendants = JSON.parse(await readFile(join(nestedRoot, 'evidence/descendants.json'), 'utf8'));
    expect(descendants.inspection.failures, mode).toEqual([]);
    const pids = z.object({ child: z.number().int().positive(), grandchild: z.number().int().positive() }).parse(JSON.parse(await readFile(join(nestedRoot, 'evidence/nested-pids.json'), 'utf8')));
    expect(cleanup.stopped.filter((row: { pid: number }) => Object.values(pids).includes(row.pid)).map((row: { pid: number; terminated: boolean }) => ({ pid: row.pid, terminated: row.terminated })).sort((a: { pid: number }, b: { pid: number }) => a.pid - b.pid)).toEqual(Object.values(pids).sort((a,b)=>a-b).map(pid=>({pid,terminated:true})));
    for (const pid of Object.values(pids)) await expect.poll(() => {
      try { process.kill(pid, 0); return true; }
      catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error; return false; }
    }, { message: `${mode} descendant ${pid} must terminate` }).toBe(false);
    await expect(readFile(join(nestedRoot, 'runtime/quota.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
    await recordJson(testInfo, `nested-${mode}`, { marker, cleanup, pids, wrapperSha256: snapshot([join(root, 'scripts/storage.mjs')]) });
  }
  await page.goto('/');
  await expect(page.locator('canvas')).toBeVisible();
  await expect.poll(() => page.locator('canvas').getAttribute('data-scene-state')).not.toBeNull();
  await recordJson(testInfo, 'negative-scene-matrices', JSON.parse(await page.locator('canvas').getAttribute('data-scene-state') ?? 'null'));
  expect((await readWorld(request)).run).toEqual(initial.run);
  await recordJson(testInfo, 'negative-boundaries', { observations, identity, before: initial.run, after: (await readWorld(request)).run });
  await page.screenshot({ path: testInfo.outputPath('negative-boundaries.png'), fullPage: true });
});
