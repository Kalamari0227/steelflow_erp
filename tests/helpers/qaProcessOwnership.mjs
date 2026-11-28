import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { mkdir, readFile, writeFile, copyFile, rename, unlink, realpath } from 'node:fs/promises';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { workspace } from '../../tools/qa/runtime.mjs';
import { ownedUidCensus, uidCensusBoundary } from './qaCensusUid.mjs';

const execute = promisify(execFile);

/** Model identity reuse at the OS census boundary; keep real foreign processes alive. */
export async function verifyProcessIdentityBoundary(root) {
  await mkdir(join(root, 'tools/qa'), { recursive: true });
  const frame = join(root, 'census-frame.txt');
  const runtime = await readFile(join(workspace, 'tools/qa/runtime.mjs'), 'utf8');
  const canonicalNode = await realpath(process.execPath), canonicalWorker = await realpath(join(workspace, 'node_modules/playwright/lib/worker/workerProcessEntry.js'));
  const workerCommand = canonicalNode + ' ' + canonicalWorker;
  await copyFile(join(workspace, 'tools/qa/ownership.mjs'), join(root, 'tools/qa/ownership.mjs'));
  await copyFile(join(workspace, 'tools/qa/chrome-exit.mjs'), join(root, 'tools/qa/chrome-exit.mjs'));
  await writeFile(join(root, 'tools/qa/runtime.mjs'), ownedUidCensus(runtime).replace("export const workspace = resolve(import.meta.dirname, '../..');", `export const workspace = ${JSON.stringify(workspace)};`).replace(uidCensusBoundary, `'/bin/cat', [${JSON.stringify(frame)}]`));
  const { processOwner } = await import(pathToFileURL(join(root, 'tools/qa/runtime.mjs')).href);
  const results = [], fixtureTeardown = [];
  const replace = async (target, value) => { await writeFile(`${target}.next`, value); await rename(`${target}.next`, target); };
  const census = async pids => (await execute('/bin/ps', ['-p', pids.join(','), '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], { timeout: 2_000 })).stdout;
  try {
    for (const phase of ['reused', 'unavailable', 'zombie', 'write-failure', 'display-reparented', 'display-start', 'display-group', 'display-no-chain', 'display-ambiguous', 'display-arbitrary', 'display-unknown', 'display-worker-prefix', 'display-worker-suffix', 'display-worker-script', 'display-worker-extra', 'display-worker-boundary', 'display-worker-parent', 'display-worker-start', 'display-worker-group', 'display-worker-no-chain', 'display-worker-unowned', 'display-node-other', 'display-node-alias', 'display-node-bare']) {
      const foreign = spawn(process.execPath, ['-e', "const marker='miniature-foreign-sentinel';console.log('ready');setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'pipe'] });
      let owner, anchor;
      try {
        await once(foreign.stdout, 'data', { signal: AbortSignal.timeout(2_000) });
        await replace(frame, await census([process.pid, foreign.pid]));
        const evidence = join(root, phase); await mkdir(evidence);
        owner = processOwner(evidence, process.env);
        anchor = owner.start(process.execPath, ['-e', `${phase.startsWith('display-') && phase !== 'display-worker-unowned' ? "process.on('SIGTERM',()=>{});" : ''}const marker='miniature-owned-anchor';console.log('ready');setInterval(()=>{},1000)`]);
        await once(anchor.child.stdout, 'data', { signal: AbortSignal.timeout(2_000) });
        await anchor.inspected;
        const actual = await census([process.pid, foreign.pid, anchor.pid]);
        const lines = actual.trim().split('\n');
        const learned = lines.map(line => {
          const fields = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
          if (!fields || Number(fields[1]) !== foreign.pid) return line;
          const values = fields.slice(1); values[1] = String(anchor.pid);
          if (phase === 'display-ambiguous') values[5] = '/ambiguous executable --fixture';
          if (phase.startsWith('display-worker-')) {
            values[5] = workerCommand;
            if (phase === 'display-worker-prefix') values[5] = canonicalNode + '-other ' + canonicalWorker;
            if (phase === 'display-worker-boundary') values[5] = canonicalNode + '  ' + canonicalWorker;
            if (phase === 'display-worker-unowned') values[1] = String(process.pid);
          }
          if (phase === 'display-node-other') values[5] = '/other/node -e fixture';
          if (phase === 'display-node-alias') values[5] = '/opt/homebrew/bin/node -e fixture';
          if (phase === 'display-node-bare') values[5] = 'node -e fixture';
          return values.join(' ');
        }).join('\n');
        await replace(frame, learned);
        await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
        await owner.execute(process.execPath, ['-e', 'process.exit(0)']);
        if (phase === 'unavailable') await unlink(frame);
        else if (phase.startsWith('display-')) {
          const changed = learned.split('\n').filter(line => !['display-no-chain', 'display-worker-no-chain'].includes(phase) || Number(line.trim().split(/\s+/)[0]) !== anchor.pid).map(line => {
            const fields = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
            if (!fields || Number(fields[1]) !== foreign.pid) return line;
            const values = fields.slice(1); values[5] = '(node)';
            switch (phase) {
              case 'display-reparented': values[1] = String(process.pid); break;
              case 'display-start': values[4] = 'Fri Nov 6 01:00:00 2000'; break;
              case 'display-group': values[2] = '0'; break;
              case 'display-no-chain': break;
              case 'display-worker-parent': values[1] = String(process.pid); break;
              case 'display-worker-start': values[4] = 'Fri Nov 6 01:00:00 2000'; break;
              case 'display-worker-group': values[2] = '0'; break;
              case 'display-worker-unowned': values[1] = String(anchor.pid); break;
              case 'display-worker-suffix': values[5] = workerCommand + '.bak'; break;
              case 'display-worker-script': values[5] = canonicalNode + ' ' + join(root, 'different-worker.js'); break;
              case 'display-worker-extra': values[5] = workerCommand + ' --extra'; break;
              case 'display-worker-prefix': case 'display-worker-boundary': case 'display-worker-no-chain':
              case 'display-node-other': case 'display-node-alias': case 'display-node-bare': break;
              case 'display-ambiguous': values[5] = '(ambiguous)'; break;
              case 'display-arbitrary': values[5] = 'renamed-foreign-identity'; break;
              case 'display-unknown': values[5] = '(unknown)'; break;
              default: throw new Error('Unknown display fixture');
            }
            return values.join(' ');
          });
          await replace(frame, changed.join('\n'));
        }
        else if (phase === 'reused' || phase === 'write-failure') {
          if (phase === 'write-failure') await mkdir(join(evidence, 'identity-mismatch-first.json'));
          await replace(frame, actual.replace(/miniature-foreign-sentinel/g, 'reused-foreign-identity'));
        }
        else {
          const ended = actual.trim().split('\n').filter(line => Number(line.trim().split(/\s+/)[0]) !== anchor.pid).map(line => {
            const row = line.trim().match(/^(\d+\s+\d+\s+\d+)\s+\S+\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
            return row && Number(row[1].split(/\s+/)[0]) === foreign.pid ? `${row[1]} Z ${row[2]} (node)` : line;
          }).join('\n');
          await replace(frame, ended);
        }
        if (phase === 'display-worker-unowned') {
          anchor.child.kill('SIGTERM'); await anchor.done;
          const unknown = (await census([process.pid, foreign.pid])).trim().split('\n').map(line => {
            const fields = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/);
            if (!fields || Number(fields[1]) !== foreign.pid) return line;
            const values = fields.slice(1); values[1] = String(anchor.pid); values[5] = '(node)'; return values.join(' ');
          });
          await replace(frame, unknown.join('\n'));
        }
        const stopped = await owner.cleanup();
        if (phase === 'zombie') {
          assert.equal(owner.failure, undefined);
          assert.equal(owner.cleanupVerified, true);
          const row = stopped.find(row => row.pid === foreign.pid);
          assert.equal(row.state, 'observed-zombie');
          assert.match(row.observed_identity, /miniature-foreign-sentinel/);
          assert.equal(row.last_observation.command, '(node)');
          const receipt = JSON.parse(await readFile(join(evidence, 'descendants.json'), 'utf8'));
          assert.ok(receipt.inspection.signals.every(signal => signal.target !== foreign.pid && signal.target !== -foreign.pid));
        } else if (phase === 'display-worker-unowned') {
          assert.equal(owner.failure, undefined); assert.equal(owner.cleanupVerified, true);
          assert.equal(stopped.some(row => row.pid === foreign.pid), false, 'a placeholder cannot enroll an unowned PID');
          const receipt = JSON.parse(await readFile(join(evidence, 'descendants.json'), 'utf8'));
          assert.ok(receipt.inspection.signals.every(signal => signal.target !== foreign.pid && signal.target !== -foreign.pid));
        } else {
          assert.ok(owner.failure, phase);
          assert.match(owner.failure.message, phase === 'unavailable' ? /inspection failed/ : /changed identity/);
          assert.ok(stopped.some(row => row.terminated === false), phase);
          const receipt = JSON.parse(await readFile(join(evidence, 'descendants.json'), 'utf8'));
          assert.ok(receipt.inspection.signals.every(signal => signal.target !== foreign.pid), phase);
          if (phase === 'write-failure') {
            assert.equal(owner.failure.code, 'IDENTITY_MISMATCH');
            assert.ok(receipt.inspection.identity_diagnostic_failure);
            assert.equal(receipt.inspection.identity_mismatches.entries[0].pid, foreign.pid);
          }
        }
        assert.doesNotThrow(() => process.kill(foreign.pid, 0));
        const result = { phase, foreign_pid: foreign.pid, foreign_survived: true, cleanup_unverified: !owner.cleanupVerified, error: owner.failure?.message, stopped };
        if (phase.startsWith('display-node-')) console.log(JSON.stringify({ census_case: 'noncanonical-node-rejected', ...result }));
        else results.push(result);
      } finally {
        if (foreign.exitCode === null && foreign.signalCode === null) {
          const closed = once(foreign, 'close', { signal: AbortSignal.timeout(2_000) });
          foreign.kill('SIGKILL'); await closed;
        }
        await owner?.cleanup();
        if (anchor?.child.exitCode === null && anchor.child.signalCode === null) {
          const closed = once(anchor.child, 'close', { signal: AbortSignal.timeout(2_000) });
          anchor.child.kill('SIGKILL'); await closed;
          fixtureTeardown.push({ phase, pid: anchor.pid, authority: 'exact spawned ChildProcess handle', signal: 'SIGKILL', closed: true });
        }
      }
    }
    const observed = { results, fixture_teardown: fixtureTeardown, qualification: 'OS census fixture models identity reuse, zombie state, display rejection and unavailable inspection; real foreign sentinels remain alive. No claim of forcing actual OS PID allocation or actual zombie creation', stdout: '', stderr: '' };
    await writeFile(join(root, 'result.json'), JSON.stringify(observed, null, 2));
    return observed;
  } catch (error) {
    await writeFile(join(root, 'result.json'), JSON.stringify({ results, fixture_teardown: fixtureTeardown, failure: error instanceof Error ? error.message : String(error) }, null, 2));
    throw error;
  }
}
