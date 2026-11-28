import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { workspace } from '../../tools/qa/runtime.mjs';

/** Actual isolated CLI wrapper and genuine inherited descriptor, including copied live markers. */
export async function verifyAllocationBoundary(root) {
  await mkdir(join(root, 'scripts'), { recursive: true });
  await copyFile(join(workspace, 'scripts/storage.mjs'), join(root, 'scripts/storage.mjs'));
  await copyFile(join(workspace, 'storage-policy.json'), join(root, 'storage-policy.json'));
  const consumer = join(root, 'authority-consumer.mjs');
  await writeFile(consumer, String.raw`import assert from 'node:assert/strict';
import * as fs from 'node:fs';import path from 'node:path';import{randomUUID,createHash}from'node:crypto';
import{managedStorageRun}from ${JSON.stringify(new URL('../../tools/qa/ownership.mjs', import.meta.url).href)};
const mode=process.argv[2],genuine=path.dirname(process.env.TMPDIR),evidence=path.join(genuine,'evidence'),markerPath=path.join(genuine,'storage-run.json');
const markerBytes=fs.readFileSync(markerPath),marker=JSON.parse(markerBytes),before=createHash('sha256').update(markerBytes).digest('hex');let fake,rejection='',markerChanged=false;
try{
 if(mode==='valid'){
  const result=managedStorageRun(process.cwd());assert.equal(result.directory,genuine);assert.throws(()=>fs.fstatSync(3),{code:'EBADF'});
  assert.throws(()=>managedStorageRun(process.cwd()),/descriptor could not be read/);
 }else{
  let env={...process.env},expected=/actual wrapper allocation/;
  if(mode==='copied'){
   const id=randomUUID();fake=path.join(process.cwd(),'.artifacts/runs',id);fs.mkdirSync(path.join(fake,'evidence'),{recursive:true});fs.mkdirSync(path.join(fake,'runtime'));
   fs.writeFileSync(path.join(fake,'storage-run.json'),JSON.stringify({...marker,runId:id}));
   env={...env,ASSET_LOADER_EVIDENCE_ROOT:path.join(fake,'evidence/asset-loader'),TMPDIR:path.join(fake,'runtime')};
  }else if(mode==='missing'){delete env.STEELFLOW_STORAGE_WITNESS_FD;expected=/allocation descriptor is required/}
  else if(mode==='tampered'){
   const witness=JSON.parse(fs.readFileSync(3,'utf8'));fs.closeSync(3);const target=path.join(process.env.TMPDIR,'tampered-allocation.json');
   fs.writeFileSync(target,JSON.stringify({...witness,allocatedRoot:genuine+'-foreign'}));assert.equal(fs.openSync(target,'r'),3);fs.unlinkSync(target);
  }else{
   markerChanged=true;
   if(mode==='foreign-owner'){fs.writeFileSync(markerPath,JSON.stringify({...marker,ownerPid:process.pid}));expected=/allocation owner/}
   if(mode==='completed'){fs.writeFileSync(markerPath,JSON.stringify({...marker,status:'success',finishedAt:new Date().toISOString(),exitCode:0}));expected=/invalid or completed/}
   if(mode==='forged-command'){fs.writeFileSync(markerPath,JSON.stringify({...marker,command:['node','forged.mjs']}));expected=/live ancestor wrapper command/}
   if(mode==='malformed'){fs.writeFileSync(markerPath,'{malformed');expected=/JSON/}
  }
  try{managedStorageRun(process.cwd(),env)}catch(error){rejection=error.message}
  finally{if(markerChanged){fs.writeFileSync(markerPath,markerBytes);markerChanged=false}}
  assert.match(rejection,expected);
 }
 assert.equal(createHash('sha256').update(fs.readFileSync(markerPath)).digest('hex'),before);
 fs.writeFileSync(path.join(evidence,'authority-proof.json'),JSON.stringify({mode,rejection,genuine_marker_unchanged:true}));
}finally{
 if(markerChanged)fs.writeFileSync(markerPath,markerBytes);
 if(fake)fs.rmSync(fake,{recursive:true});try{fs.closeSync(3)}catch(error){if(error.code!=='EBADF')throw error}
}`);
  const cases = [];
  for (const mode of ['valid', 'copied', 'missing', 'tampered', 'foreign-owner', 'completed', 'forged-command', 'malformed']) {
    const child = spawn(process.execPath, [join(root, 'scripts/storage.mjs'), 'run', '--category', 'manual', '--', process.execPath, consumer, mode], { cwd: root, env: { ...process.env, ASSET_LOADER_EVIDENCE_ROOT: undefined, ASSET_PIPELINE_EVIDENCE_ROOT: undefined }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    assert.equal(code, 0, `${mode}: ${stderr}\n${stdout}`);
    const id = stderr.match(/Storage run ([a-f0-9-]+):/)?.[1]; assert.ok(id);
    const directory = join(root, '.artifacts/runs', id);
    const proof = JSON.parse(await readFile(join(directory, 'evidence/authority-proof.json'), 'utf8'));
    cases.push({ ...proof, stdout, stderr, storage_run_id: id });
  }
  await writeFile(join(root, 'authority-results.json'), JSON.stringify({ cases }, null, 2));
  return { cases };
}
