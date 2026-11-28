import { test, expect } from '@playwright/test';
import type { CDPSession, Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { artifact } from './helpers/factory';
import { startCarbonObservation } from './fixtures/miniature-preview/carbon-recording';
import { recordJson } from './helpers/operations';
import { inspectCarbon, rejectMutations, mutationPayloads, verifyCarbonInputs } from './fixtures/miniature-preview/carbon-node.mjs';
import pins from '../assets/source/steelmaking/miniature/carbon/provenance.json' with { type: 'json' };
import palette from '../assets/source/steelmaking/miniature/carbon/palette.json' with { type: 'json' };
import controlLaw from '../assets/source/steelmaking/miniature/carbon/delivery/control-law.json' with { type: 'json' };

import delivery from '../assets/source/steelmaking/miniature/carbon/delivery/native-delivery-index.json' with { type: 'json' };
const received = z.object({ url:z.string().url(), bytes:z.number().int().positive(), sha256:z.string().regex(/^[a-f0-9]{64}$/) });
const decodedPbr = z.object({linearRgba:z.array(z.number().finite()).length(4),metalness:z.number().finite(),roughness:z.number().finite()});
const closePbr = (a:number,b:number) => Math.abs(a-b)<=1e-5;

const entry = '/tests/fixtures/miniature-preview/carbon.html';
test.use({ trace: { mode: 'on', screenshots: false, snapshots: true, sources: true, attachments: false } });
const number = z.number().finite(), matrix = z.array(number).length(16);
const observationSchema = z.object({ assetId: z.string(), variant: z.string(), identity: z.string(), lod: number, triangles: number.positive(),
  mode: z.string(), index: number, cycle: number, durationMs: number.positive(), sampledWallMs: number, clockElapsedMs: number, angle: z.string(), exactHeld: z.boolean(), selected: z.boolean(),
  channels: z.array(z.object({ function: z.string(), value: number })),
  lease: z.object({ generation: number.positive(), selectionId: z.string(), entityKey: z.string(), rootUuid: z.string(), sceneUuid: z.string(), level: number, mode:z.string(), received }),
  parts: z.array(z.object({ id: z.string(), matrix, expected: matrix })), fixed: z.array(z.unknown()),
  contacts: z.array(z.object({ primitive: z.string(), machineDistanceM: number.nullable(), materialDistanceM: number.nullable() })).nonempty(),
  material: z.object({ attachment: z.string(), version: z.string(), matrix, relativeToMachine: matrix,
    shape: z.object({ positionHash: z.string(), indexHash: z.string(), vertices: number.positive(), components: number.int().positive().nullable(), points: z.array(z.object({ local: z.array(number), world: z.array(number), relativeToMachine: z.array(number) }).passthrough()) }).passthrough() }).passthrough(),
  surfaces: z.array(z.object({ id: z.string(), role: z.string(), color: z.string(), roughness: number, metalness: number, before:decodedPbr, after:decodedPbr, override:z.boolean() })).nonempty(),
}).passthrough();
const snapshotSchema = z.object({ latest: observationSchema.nullable(), stream: z.array(observationSchema).max(180), events: z.array(z.unknown()).max(100),
  dropped: number, failure: z.object({ code: z.string(), reference: z.string(), observed: z.unknown() }).nullable(), source: z.unknown(), actions: z.array(z.unknown()) }).passthrough();
type Observation = z.infer<typeof observationSchema>;
const freeze = (input: Observation) => {
  const current = observationSchema.parse(input);
  return { channels: current.channels, parts: current.parts.map(p => ({ id: p.id, matrix: p.matrix })), fixed: current.fixed, material: current.material };
};
type AuditFailure = { row: string; rule: string; expected: unknown; actual: unknown };
type Audit = { checks: number; byRule: Record<string, number>; failures: AuditFailure[]; collect: boolean };
const newAudit = (): Audit => ({ checks: 0, byRule: {}, failures: [], collect: false });
function rowId(row: Observation) { return `${row.assetId}/LOD${row.lod}/generation${row.lease.generation}/sample${row.index}/${row.mode}/wall${row.sampledWallMs}`; }
function checked(audit: Audit, row: string, rule: string, actual: unknown, expected: unknown, valid: boolean) {
  audit.checks++; audit.byRule[rule] = (audit.byRule[rule] ?? 0) + 1;
  if (valid) return;
  const failure = { row, rule, expected, actual }; audit.failures.push(failure);
  if (!audit.collect) throw new Error(`carbon:validation: ${JSON.stringify(failure)}`);
}
function firstDifference(actual: unknown, expected: unknown, path = '$'): { path: string; actual: unknown; expected: unknown } {
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    const a = actual as Record<string, unknown>, e = expected as Record<string, unknown>;
    for (const key of new Set([...Object.keys(a), ...Object.keys(e)])) if (!isDeepStrictEqual(a[key], e[key])) return firstDifference(a[key], e[key], `${path}.${key}`);
  }
  return { path, actual, expected };
}
function exact(audit: Audit, row: string, rule: string, actual: unknown, expected: unknown) {
  if (isDeepStrictEqual(actual, expected)) { checked(audit, row, rule, true, true, true); return; }
  const difference = firstDifference(actual, expected);
  checked(audit, `${row}${difference.path.slice(1)}`, rule, difference.actual, difference.expected, false);
}
function assertRendered(current: Observation, audit: Audit) {
  const id = rowId(current);
  exact(audit, id, 'held.scalar', current.exactHeld, true); exact(audit, id, 'selection', current.selected, true);
  exact(audit, id, 'lease.selection', current.lease.selectionId, current.assetId); exact(audit, id, 'lease.identity', current.lease.entityKey, current.identity); exact(audit, id, 'lease.level', current.lease.level, current.lod);
  for (const contact of current.contacts) {
    checked(audit, `${id}/${contact.primitive}`, 'contact.machine', contact.machineDistanceM, 'finite distance in [0,0.01] m', contact.machineDistanceM !== null && Number.isFinite(contact.machineDistanceM) && contact.machineDistanceM >= 0 && contact.machineDistanceM <= .01);
    checked(audit, `${id}/${contact.primitive}`, 'contact.material', contact.materialDistanceM, 'finite distance in [0,0.01] m', contact.materialDistanceM !== null && Number.isFinite(contact.materialDistanceM) && contact.materialDistanceM >= 0 && contact.materialDistanceM <= .01);
  }
  for (const part of current.parts) {
    const error = Math.max(...part.matrix.map((v, i) => Math.abs(v - (part.expected[i] ?? Infinity))));
    checked(audit, `${id}/${part.id}`, 'part.matrix', error, 'max absolute world-matrix error < 0.00003', Number.isFinite(error) && error < 3e-5);
  }
  for (const actual of current.surfaces) {
    const role = palette.surfaces[actual.id as keyof typeof palette.surfaces];
    checked(audit, `${id}/${actual.id}`, 'surface.registered', !!role, true, !!role);
    if (role) {
      const rgb = role.color.slice(1).match(/../g)!.map(h=>parseInt(h,16)/255).map(c=>c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
      const expected = {linearRgba:[...rgb,1], roughness:role.roughness, metalness:role.metalness};
      exact(audit,id,'surface.labels',[actual.role,actual.color],[role.role,role.color]);
      exact(audit,id,'surface.override',actual.override,current.lease.mode==='canonical-shared');
      for (const value of actual.override ? [actual.after] : [actual.before,actual.after])
        checked(audit,id,'surface.raw_pbr',value,expected,value.linearRgba.every((v,i)=>closePbr(v,expected.linearRgba[i] ?? Infinity)) && closePbr(value.roughness,expected.roughness) && closePbr(value.metalness,expected.metalness));
      checked(audit,id,'surface.displayed',[actual.roughness,actual.metalness],[role.roughness,role.metalness],closePbr(actual.roughness,role.roughness) && closePbr(actual.metalness,role.metalness));
    }
  }
}
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// Return compressed serialized bytes, not the full stream as a traced evaluate result.
async function captureSnapshot(page: Page, latestOnly = false) {
  const packet = await page.evaluate(async latestOnly => {
    const snapshot = window.carbonInspector?.snapshot() as { latest?: unknown; failure?: unknown } | undefined;
    const value = latestOnly ? { latest: snapshot?.latest ?? null, failure: snapshot?.failure ?? null } : snapshot ?? null;
    const raw = new TextEncoder().encode(JSON.stringify(value));
    if (typeof CompressionStream !== 'function') throw new Error('carbon:missing_dependency: browser gzip CompressionStream');
    const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    let binary = ''; for (let i = 0; i < packed.length; i += 8192) binary += String.fromCharCode(...packed.subarray(i, i + 8192));
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', raw))].map(n => n.toString(16).padStart(2, '0')).join('');
    return { gzipBase64: btoa(binary), rawSha256: hash, rawBytes: raw.length };
  }, latestOnly);
  const raw = gunzipSync(Buffer.from(packet.gzipBase64, 'base64'));
  if (raw.length !== packet.rawBytes || sha(raw) !== packet.rawSha256) throw new Error(`carbon:capture_integrity: expected ${packet.rawBytes}/${packet.rawSha256}, actual ${raw.length}/${sha(raw)}`);
  return { raw, rawSha256: packet.rawSha256 };
}
async function waitObserved(page: Page, wanted: { assetId: string; mode?: string; minIndex?: number; lod?: number; angle?: string; wallAfter?: number }) {
  await page.waitForFunction(wanted => {
    const data = window.carbonInspector?.snapshot() as { latest?: { assetId: string; mode: string; index: number; lod: number; angle: string; sampledWallMs: number }; failure?: unknown } | undefined;
    if (data?.failure) return true;
    const row = data?.latest;
    if (row?.assetId === wanted.assetId && row.mode === 'complete' && (wanted.mode === 'blocked' || wanted.mode === 'paused')) return true;
    return row && row.assetId === wanted.assetId && (!wanted.mode || row.mode === wanted.mode) &&
      (wanted.minIndex === undefined || row.index >= wanted.minIndex) && (wanted.lod === undefined || row.lod === wanted.lod) &&
      (!wanted.angle || row.angle === wanted.angle) && (wanted.wallAfter === undefined || row.sampledWallMs >= wanted.wallAfter);
  }, wanted, { timeout: 20_000 });
  const packet = await captureSnapshot(page, true);
  const data = z.object({ latest: observationSchema.nullable(), failure: snapshotSchema.shape.failure }).parse(JSON.parse(packet.raw.toString('utf8')));
  if (data.failure) throw new Error(`${data.failure.code}: ${data.failure.reference}: ${JSON.stringify(data.failure.observed)}`);
  if (!data.latest) throw new Error(`carbon:missing_observation: ${wanted.assetId}`);
  if ((wanted.mode === 'blocked' || wanted.mode === 'paused') && data.latest.mode === 'complete') throw new Error(`carbon:control_deadline: ${wanted.assetId} expected ${wanted.mode}, actual complete`);
  return data.latest;
}
type ControlBinding = { assetId:string; identity:string; durationMs:number; lease:Observation['lease']; material:{id:string;attachment:string;version:string}; manifestHash:string;bundleId:string };
type ControlFrame = {index:number;material:{id:string;version:string;attachment:string;form:string;owner:string;socket:string};matrix:number[];channels:{function:string;value:number}[];confirmedFamilySimMs:number;ordinal:number};
type ControlTarget = {label:string;x:number;y:number;rect:{x:number;y:number;width:number;height:number}};
type MotionBaseline = {kind:'baseline';assetId:string;level:number;generation:number;sceneUuid:string;durationMs:number;cycle:number;mode:string;clockElapsedMs:number;sampledWallMs:number;parts:{id:string;matrix:number[]}[];binding:ControlBinding;sequence:number;start?:ControlTarget;stop?:ControlTarget};
type ControlOpportunity = {kind:'moving';assetId:string;level:number;generation:number;index:number;clockElapsedMs:number;remainingMs:number;sampledWallMs:number;observedAtWallMs:number;movingPart:string;expectedSequence:number;binding:ControlBinding;target:ControlTarget;frame:Observation};
type NativeControlAction = {sequence:number;mode:string;sampledWallMs:number;beforeMode:string;beforeElapsedMs:number;beforeSampledWallMs:number|null;native:{trusted:boolean;type:string;button:number;detail:number;pointerType:string;x:number;y:number;label:string;hit:boolean;rect:ControlTarget['rect']};binding:ControlBinding|null;presentedFrame?:Observation;clockReceipt?:{before:{mode:string;elapsedMs:number;wallMs:number;cycle:number;durationMs:number};after:{mode:string;elapsedMs:number;wallMs:number;cycle:number;durationMs:number};acceptedAtWallMs:number}};
type ControlHistory = {kind:'audit';assetId:string;rows:number;cycles:{cycle:number;identity:string;startSequence:number;completeSampledWallMs:number}[];transitions:{from:number;to:number;material:ControlFrame['material']}[]};
type ControlAcceptance = {kind:'accepted';action:NativeControlAction;frame:Observation;binding:ControlBinding};
type WitnessTiming = Pick<ControlOpportunity,'index'|'clockElapsedMs'|'remainingMs'|'sampledWallMs'|'observedAtWallMs'>;
type PointerReceipt = {label:string;x:number;y:number;sentAtMs:number;pressedAtMs:number;releasedAtMs:number};
type ControlTiming = {action:'Block'|'Pause';startedAtMs:number;endedAtMs:number;clickTimeoutMs:number;opportunity:ControlOpportunity|null;transportError:string|null;acceptance:ControlAcceptance|null;witnessTiming:WitnessTiming|null;protocol:PointerReceipt[]};
type ProbeRequest = {kind:'audit';assetId:string}|{kind:'baseline';assetId:string;start?:'Play'|'Resume';stop?:'Block'|'Pause'}|{kind:'moving';baseline:MotionBaseline;stop:'Block'|'Pause'}|{kind:'accepted';baseline:MotionBaseline;witness:ControlOpportunity;mode:'blocked'|'paused'};
type ObservedControl = {opportunity:ControlOpportunity;acceptance:ControlAcceptance};
type ProbeValue = MotionBaseline|ControlOpportunity|ControlAcceptance|ControlHistory|false;
type ObserveRequest = {kind:'observe';baseline:MotionBaseline;stop:'Block'|'Pause';token:number};
// Serializable: only reads genuine snapshots, source-derived frames, and actual DOM geometry.
function controlProbe(request:ProbeRequest): MotionBaseline|ControlOpportunity|ControlAcceptance|ControlHistory|false;
function controlProbe(request:ObserveRequest): Promise<ObservedControl>;
function controlProbe(request:ProbeRequest|ObserveRequest): MotionBaseline|ControlOpportunity|ControlAcceptance|ControlHistory|false|Promise<ObservedControl> {
  if(request.kind==='observe')return new Promise((resolve,reject)=>{
    let raf=0,done=false,witness:ControlOpportunity|undefined;
    const signal=(window as unknown as {carbonControlObserved:(token:number,phase:'armed'|'moving',witness?:WitnessTiming)=>Promise<void>}).carbonControlObserved;
    const finish=(error?:unknown,value?:ObservedControl)=>{if(done)return;done=true;clearTimeout(timer);cancelAnimationFrame(raf);if(error)reject(error);else if(value)resolve(value);};
    const timer=setTimeout(()=>finish(new Error('carbon:control_deadline: observer expired before actual native hold')),request.baseline.durationMs+1500);
    const sample=()=>{
      try{
        if(!witness){
          const value=controlProbe({kind:'moving',baseline:request.baseline,stop:request.stop});
          if(value&&value.kind==='moving'){
            witness=value;
            // Notification only. Native input is dispatched by the owning Node CDP session.
            void signal(request.token,'moving',{index:value.index,clockElapsedMs:value.clockElapsedMs,remainingMs:value.remainingMs,sampledWallMs:value.sampledWallMs,observedAtWallMs:value.observedAtWallMs}).catch(error=>finish(error));
          }
        }else{
          const value=controlProbe({kind:'accepted',baseline:request.baseline,witness,mode:request.stop==='Block'?'blocked':'paused'});
          if(value&&value.kind==='accepted'){finish(undefined,{opportunity:witness,acceptance:value});return;}
        }
        if(!done)raf=requestAnimationFrame(sample);
      }catch(error){finish(error);}
    };
    void signal(request.token,'armed').catch(error=>finish(error));
    raf=requestAnimationFrame(sample);
  });
  const controller=window.carbonInspector;
  const data=(controller?.controlState?.()??controller?.snapshot()) as {latest?:Observation;stream?:Observation[];actions?:NativeControlAction[];failure?:unknown;presentation?:{phase:string;committedStamp:Observation['lease']};source?:{asset:string;family:string;manifestHash:string;evaluatedBundleHash:string;bundleId:string}}|undefined;
  if(data?.failure)throw new Error('carbon:control_observation: '+JSON.stringify(data.failure));
  const row=data?.latest;if(!row)return false;
  const id=request.kind==='baseline'||request.kind==='audit'?request.assetId:request.baseline.assetId,source=data?.source;
  if(row.assetId!==id||row.selected!==true||data?.presentation?.phase!=='ready'||!source||source.asset!==id||source.manifestHash!==source.evaluatedBundleHash||
    source.bundleId!=='synthetic-'+source.family+'-'+source.manifestHash.slice(0,16)||row.identity!==row.lease.entityKey||row.lease.selectionId!==id||row.lod!==row.lease.level||JSON.stringify(data.presentation.committedStamp)!==JSON.stringify(row.lease))
    throw new Error('carbon:lease_identity: control owner/source '+id);
  const key:unknown=JSON.parse(row.identity);if(!Array.isArray(key)||key.length!==4||key[3]!==source.manifestHash)throw new Error('carbon:lease_identity: control bundle');
  const frames=controller?.controlFrames?.() as readonly ControlFrame[]|undefined;
  if(!frames||frames.length!==65)throw new Error('carbon:control_source: original family frame law unavailable');
  const binding=(r:Observation):ControlBinding=>({assetId:r.assetId,identity:r.identity,durationMs:r.durationMs,lease:r.lease,material:{id:String(r.material.id),attachment:r.material.attachment,version:r.material.version},manifestHash:source.manifestHash,bundleId:source.bundleId});
  const stable=(b:ControlBinding)=>JSON.stringify({assetId:b.assetId,identity:b.identity,durationMs:b.durationMs,lease:b.lease,manifestHash:b.manifestHash,bundleId:b.bundleId});
  const validate=(r:Observation)=>{
    const f=frames[r.index];
    if(!f||!Number.isInteger(r.index)||![r.clockElapsedMs,r.durationMs,r.sampledWallMs].every(Number.isFinite)||Math.floor(r.clockElapsedMs/r.durationMs*64)!==r.index||r.assetId!==id||JSON.parse(r.identity)[2]!==f.material.owner||
      r.material.id!==f.material.id||r.material.version!==f.material.version||r.material.attachment!==f.material.attachment||r.material.form!==f.material.form||r.confirmedFamilySimMs!==f.confirmedFamilySimMs||
      r.channels.length!==f.channels.length||r.channels.some(c=>{const expected=f.channels.find(e=>e.function===c.function);return !expected||Math.abs(c.value-expected.value)>1e-6;})||
      r.parts.some(p=>p.matrix.length!==16||p.expected.length!==16||p.matrix.some((v,i)=>!Number.isFinite(v)||Math.abs(v-(p.expected[i]??Infinity))>3e-5))||
      r.material.matrix.length!==16||r.material.matrix.some((v,i)=>!Number.isFinite(v)||Math.abs(v-(f.matrix[i]??Infinity))>3e-5))
      throw new Error('carbon:control_custody: illegal material/version/attachment/form/pose at '+id+'/'+r.index);
  };
  validate(row);const current=binding(row),actions=data.actions;if(!Array.isArray(actions))throw new Error('carbon:control_ack: missing actual actions');
  if(request.kind==='audit'){
    let previous:Observation|undefined;const cycles:ControlHistory['cycles']=[];const transitions:ControlHistory['transitions']=[];
    const frozen=(r:Observation)=>JSON.stringify({channels:r.channels,parts:r.parts.map(p=>({id:p.id,matrix:p.matrix})),fixed:r.fixed,material:r.material});
    for(const r of data.stream??[]){
      validate(r);
      if(r.identity!==row.identity||r.lease.rootUuid!==row.lease.rootUuid||r.lease.entityKey!==r.identity||r.lease.selectionId!==id||previous&&(r.sampledWallMs<=previous.sampledWallMs||r.cycle<previous.cycle||r.cycle>previous.cycle+1||r.cycle===previous.cycle&&(r.clockElapsedMs<previous.clockElapsedMs||r.index<previous.index)||r.lease.generation<previous.lease.generation))throw new Error('carbon:control_custody: illegal source chronology/owner');
      if(previous&&r.cycle!==previous.cycle&&previous.cycle>0){
        const play=actions.find(a=>a.native.label==='Play'&&a.native.trusted&&a.native.hit&&a.clockReceipt?.before.mode==='complete'&&a.clockReceipt.before.cycle===previous!.cycle&&a.clockReceipt.after.cycle===r.cycle&&a.clockReceipt.after.elapsedMs===0&&a.sampledWallMs>=previous!.sampledWallMs&&a.sampledWallMs<=r.sampledWallMs);
        if(previous.mode!=='complete'||previous.index!==64||previous.clockElapsedMs!==r.durationMs||!play)throw new Error('carbon:control_custody: unproven natural replay boundary');
      }
      if(previous&&r.cycle===previous.cycle&&['blocked','paused'].includes(r.mode)&&r.mode===previous.mode&&r.lease.generation===previous.lease.generation&&(r.clockElapsedMs!==previous.clockElapsedMs||frozen(r)!==frozen(previous)))throw new Error('carbon:control_custody: held state changed');
      if(previous&&(r.material.version!==previous.material.version||r.material.attachment!==previous.material.attachment||r.material.form!==previous.material.form))transitions.push({from:previous.index,to:r.index,material:frames[r.index]!.material});
      previous=r;
    }
    const expected=row.durationMs===2000?['Play','Block','Resume','Play','Pause','Resume']:['Play','Block','Resume','Pause','Resume'];
    if(actions.length!==expected.length)throw new Error('carbon:control_ack: incomplete/duplicate natural cycle action sequence');
    for(let i=0;i<actions.length;i++){
      const a=actions[i]!,clock=a.clockReceipt,r=a.presentedFrame,cycle=row.durationMs===2000&&i>=3?2:1;
      if(!clock||!r||a.sequence!==i+1||a.native.label!==expected[i]||!a.native.trusted||a.native.type!=='click'||a.native.button!==0||a.native.detail!==1||a.native.pointerType!=='mouse'||!a.native.hit||!a.binding||JSON.stringify(a.binding)!==JSON.stringify(binding(r))||a.beforeSampledWallMs!==r.sampledWallMs||a.sampledWallMs!==clock.acceptedAtWallMs||r.sampledWallMs>a.sampledWallMs||clock.after.wallMs!==a.sampledWallMs||clock.after.cycle!==cycle||clock.after.durationMs!==row.durationMs||i>0&&a.sampledWallMs<=actions[i-1]!.sampledWallMs)throw new Error('carbon:control_ack: wrong native cycle identity/sequence');
      validate(r);
      if(a.native.label==='Play'){
        if(clock.before.cycle!==cycle-1||clock.before.mode!==(cycle===1?'idle':'complete')||r.cycle!==cycle-1||clock.after.mode!=='running'||clock.after.elapsedMs!==0)throw new Error('carbon:control_ack: illegal natural replay');
        const complete=(data.stream??[]).find(r=>r.cycle===cycle&&r.mode==='complete'&&r.index===64&&r.clockElapsedMs===row.durationMs);
        if(!complete)throw new Error('carbon:control_ack: natural cycle did not complete');
        cycles.push({cycle,identity:JSON.stringify([row.identity,row.lease.rootUuid,cycle,a.sequence]),startSequence:a.sequence,completeSampledWallMs:complete.sampledWallMs});
      }else if(r.cycle!==cycle||clock.before.cycle!==cycle||clock.after.elapsedMs>=row.durationMs||a.native.label==='Resume'&&(clock.after.mode!=='running'||!['blocked','paused'].includes(clock.before.mode)||clock.after.elapsedMs!==r.clockElapsedMs)||a.native.label!=='Resume'&&(clock.before.mode!=='running'||clock.after.mode!==(a.native.label==='Block'?'blocked':'paused')))throw new Error('carbon:control_deadline: wrong/late natural cycle action');
    }
    return {kind:'audit',assetId:id,rows:data.stream?.length??0,cycles,transitions};
  }
  const target=(label:string,enabled:boolean):ControlTarget=>{
    const buttons=[...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()===label);const button=buttons[0];
    if(buttons.length!==1||!(button instanceof HTMLButtonElement))throw new Error('carbon:control_target: ambiguous '+label);
    const rect=button.getBoundingClientRect(),style=getComputedStyle(button),x=rect.x+rect.width/2,y=rect.y+rect.height/2,hit=document.elementFromPoint(x,y);
    if(!button.isConnected||enabled&&button.disabled||rect.width<=0||rect.height<=0||style.visibility!=='visible'||style.display==='none'||Number(style.opacity)<=0||x<0||x>=innerWidth||y<0||y>=innerHeight||!(hit===button||!!hit&&button.contains(hit)))throw new Error('carbon:control_target: not actually visible/enabled/hittable '+label);
    return {label,x,y,rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};
  };
  if(request.kind==='baseline'){
    if(!['idle','blocked','paused'].includes(row.mode)&&!(row.mode==='complete'&&request.start==='Play'))throw new Error('carbon:control_baseline: not held');
    const origin=row.mode==='complete'?(data.stream??[]).find(r=>r.mode==='idle'&&r.cycle===0&&r.index===0):row;
    if(!origin||origin.identity!==row.identity||origin.lease.rootUuid!==row.lease.rootUuid)throw new Error('carbon:control_baseline: missing actual original held phase');validate(origin);
    return {kind:'baseline',assetId:id,level:row.lod,generation:row.lease.generation,sceneUuid:row.lease.sceneUuid,durationMs:row.durationMs,cycle:row.cycle,mode:row.mode,clockElapsedMs:row.clockElapsedMs,sampledWallMs:row.sampledWallMs,
      parts:origin.parts.map(p=>({id:p.id,matrix:[...p.matrix]})),binding:current,sequence:actions.length,...request.start?{start:target(request.start,true)}:{},...request.stop?{stop:target(request.stop,false)}:{}};
  }
  const base=request.baseline;if(stable(current)!==stable(base.binding))throw new Error('carbon:lease_identity: foreign control lease');
  const nextCycle=base.start?.label==='Play'?base.cycle+1:base.cycle,replay=base.mode==='complete'&&base.start?.label==='Play';
  let prior:Observation|undefined;
  for(const r of (request.kind==='moving'?[]:data.stream??[]).filter(r=>r.sampledWallMs>=base.sampledWallMs&&r.cycle===nextCycle)){
    validate(r);if(stable(binding(r))!==stable(base.binding)||prior&&(r.sampledWallMs<prior.sampledWallMs||r.clockElapsedMs<prior.clockElapsedMs||r.index<prior.index))throw new Error('carbon:control_custody: illegal chronological continuation');prior=r;
  }
  if(row.sampledWallMs<base.sampledWallMs||prior&&(row.clockElapsedMs<prior.clockElapsedMs||row.sampledWallMs<prior.sampledWallMs))throw new Error('carbon:control_custody: stale latest frame');
  const native=(a:NativeControlAction|undefined,label:string,point:ControlTarget|undefined)=>{
    if(!a||!point||a.native?.trusted!==true||a.native.type!=='click'||a.native.button!==0||a.native.detail!==1||a.native.pointerType!=='mouse'||a.native.hit!==true||a.native.label!==label||
      Math.abs(a.native.x-point.x)>1||Math.abs(a.native.y-point.y)>1||!a.binding||stable(a.binding)!==stable(base.binding))throw new Error('carbon:control_ack: synthetic, duplicate or foreign native input');
    if(!a.presentedFrame||!a.clockReceipt||a.beforeSampledWallMs!==a.presentedFrame.sampledWallMs||a.sampledWallMs!==a.clockReceipt.acceptedAtWallMs)throw new Error('carbon:control_ack: missing native frame/clock receipt');
    validate(a.presentedFrame);if((a.presentedFrame.clockElapsedMs>a.clockReceipt.after.elapsedMs&&!(label==='Play'&&a.presentedFrame.mode==='complete'&&a.clockReceipt.before.mode==='complete'&&a.clockReceipt.after.elapsedMs===0&&a.clockReceipt.after.cycle===a.clockReceipt.before.cycle+1))||a.clockReceipt.after.wallMs!==a.sampledWallMs||a.clockReceipt.before.wallMs>a.sampledWallMs||JSON.stringify(binding(a.presentedFrame))!==JSON.stringify(a.binding)||a.presentedFrame.sampledWallMs>a.sampledWallMs||a.presentedFrame.sampledWallMs<base.sampledWallMs)throw new Error('carbon:control_ack: wrong input frame');
    return a;
  };
  if(request.kind==='moving'&&actions.length===base.sequence){if(!['idle','blocked','paused','complete'].includes(row.mode)||row.cycle!==base.cycle||row.clockElapsedMs!==base.clockElapsedMs)throw new Error('carbon:control_ack: unlogged start');return false;}
  const start=native(actions[base.sequence],base.start?.label??'',base.start),startClock=start.clockReceipt!;
  if(start.sequence!==base.sequence+1||start.mode!=='running'||startClock.after.mode!=='running'||startClock.before.cycle!==base.cycle||startClock.after.cycle!==nextCycle||startClock.after.durationMs!==row.durationMs||startClock.after.elapsedMs!==(replay?0:base.clockElapsedMs))throw new Error('carbon:control_ack: invalid natural cycle start/resume');
  if(request.kind==='moving'&&row.cycle===base.cycle&&nextCycle!==base.cycle&&actions.length===base.sequence+1&&row.mode===base.mode&&row.clockElapsedMs===base.clockElapsedMs&&row.sampledWallMs===start.beforeSampledWallMs&&JSON.stringify(row)===JSON.stringify(start.presentedFrame)&&JSON.stringify(current)===JSON.stringify(start.binding))return false;
  if(row.cycle!==nextCycle)throw new Error('carbon:control_custody: foreign natural cycle');
  if(row.mode==='complete'||row.index>=64)throw new Error('carbon:control_deadline: completed before native hold');
  if(request.kind==='moving'){
    if(row.mode!=='running'||row.sampledWallMs<start.sampledWallMs)return false;
    if(actions.length!==base.sequence+1)throw new Error('carbon:control_ack: unexpected input before moving witness');
    const now=performance.now(),age=Math.max(0,now-row.sampledWallMs),remainingMs=row.durationMs-row.clockElapsedMs-age;
    if(remainingMs<=0)throw new Error('carbon:control_deadline: natural cycle completed before native hold');
    if(row.sampledWallMs>now||age>150||row.index<=0)return false;
    const phase=frames[replay?0:Math.floor(base.clockElapsedMs/base.durationMs*64)]!;
    if(!row.channels.some(c=>Math.abs(c.value-(phase.channels.find(p=>p.function===c.function)?.value??Infinity))>1e-6))return false;
    const moving=row.parts.find(p=>{const before=base.parts.find(b=>b.id===p.id);return before&&p.matrix.some((v,i)=>Math.abs(v-(before.matrix[i]??Infinity))>1e-6);});if(!moving)return false;
    const point=target(request.stop,true),prepared=base.stop;if(!prepared||Math.abs(point.x-prepared.x)>.5||Math.abs(point.y-prepared.y)>.5)throw new Error('carbon:control_target: moved after preparation');
    return {kind:'moving',assetId:id,level:row.lod,generation:row.lease.generation,index:row.index,clockElapsedMs:row.clockElapsedMs,remainingMs,sampledWallMs:row.sampledWallMs,observedAtWallMs:now,movingPart:moving.id,expectedSequence:base.sequence+2,binding:current,target:point,frame:row};
  }
  const w=request.witness;
  validate(w.frame);
  const expectedRemaining=row.durationMs-w.clockElapsedMs-(w.observedAtWallMs-w.sampledWallMs);
  if(w.index!==w.frame.index||w.clockElapsedMs!==w.frame.clockElapsedMs||w.sampledWallMs!==w.frame.sampledWallMs||w.frame.mode!=='running'||w.frame.cycle!==nextCycle||w.observedAtWallMs<w.sampledWallMs||w.observedAtWallMs-w.sampledWallMs>150||Math.abs(w.remainingMs-expectedRemaining)>1e-6||JSON.stringify(w.binding)!==JSON.stringify(binding(w.frame)))throw new Error('carbon:control_ack: stale/copied or wrong-frame witness');
  if(w.assetId!==id||stable(w.binding)!==stable(current)||w.expectedSequence!==base.sequence+2)throw new Error('carbon:lease_identity: wrong moving witness');
  if(actions.length<w.expectedSequence){if(row.mode!=='running'||performance.now()>w.observedAtWallMs+w.remainingMs)throw new Error('carbon:control_ack: missing or expired native hold');return false;}
  if(actions.length!==w.expectedSequence)throw new Error('carbon:control_ack: duplicate/stale action');
  const a=native(actions[w.expectedSequence-1],request.mode==='blocked'?'Block':'Pause',w.target),clock=a.clockReceipt!;
  if(!a.presentedFrame||a.presentedFrame.index<w.index||a.presentedFrame.clockElapsedMs<w.clockElapsedMs||a.sequence!==w.expectedSequence||a.mode!==request.mode||a.beforeMode!=='running'||clock.before.mode!=='running'||clock.after.mode!==request.mode||clock.before.cycle!==nextCycle||clock.after.cycle!==nextCycle||clock.after.durationMs!==row.durationMs||
    a.sampledWallMs<w.observedAtWallMs||a.sampledWallMs>w.observedAtWallMs+w.remainingMs||clock.after.elapsedMs<w.clockElapsedMs||clock.after.elapsedMs>=row.durationMs)throw new Error('carbon:control_deadline: late/wrong native receipt');
  if(row.mode!==request.mode||row.sampledWallMs<a.sampledWallMs)return false;
  const index=Math.floor(clock.after.elapsedMs/row.durationMs*64);
  if(row.index!==index||row.clockElapsedMs!==clock.after.elapsedMs)throw new Error('carbon:control_ack: held clock/frame differs from accepted native receipt');
  const held=(data.stream??[]).filter(r=>r.sampledWallMs>=a.sampledWallMs&&r.cycle===nextCycle&&r.mode===request.mode);
  const freeze=(r:Observation)=>JSON.stringify({channels:r.channels,parts:r.parts.map(p=>({id:p.id,matrix:p.matrix})),fixed:r.fixed,material:r.material});
  const first=held[0]??row;for(const r of [...held,row])if(r.index!==index||r.clockElapsedMs!==clock.after.elapsedMs||freeze(r)!==freeze(first))throw new Error('carbon:control_ack: accepted held binding/geometry/custody changed');
  return {kind:'accepted',action:a,frame:first,binding:binding(first)};
}
async function armMotionBaseline(page:Page,assetId:string):Promise<import('@playwright/test').JSHandle<MotionBaseline>>{
 const h=await page.evaluateHandle(controlProbe as (request:ProbeRequest)=>ProbeValue,{kind:'baseline' as const,assetId});const v=await h.jsonValue();if(!v||v.kind!=='baseline'){await h.dispose();throw new Error('carbon:control_baseline: missing');}return h as import('@playwright/test').JSHandle<MotionBaseline>;
}
async function nativePointerClick(session:CDPSession,point:ControlTarget,receipts:PointerReceipt[]){
 const receipt:PointerReceipt={label:point.label,x:point.x,y:point.y,sentAtMs:Date.now(),pressedAtMs:0,releasedAtMs:0};receipts.push(receipt);
 // Send in protocol order without waiting for a traced Playwright mouse action or an extra move.
 const pressed=session.send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',buttons:1,clickCount:1,pointerType:'mouse'}).then(()=>{receipt.pressedAtMs=Date.now();});
 const released=session.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'left',buttons:0,clickCount:1,pointerType:'mouse'}).then(()=>{receipt.releasedAtMs=Date.now();});
 await Promise.all([pressed,released]);
}
type NativeTransport={session:CDPSession;sequence:number;pending?:{token:number;armed:()=>void;moving:(witness:WitnessTiming)=>Promise<void>;notified:boolean}};
const nativeTransports=new WeakMap<Page,Promise<NativeTransport>>();
function nativeTransport(page:Page):Promise<NativeTransport>{
 let owned=nativeTransports.get(page);if(owned)return owned;
 owned=(async()=>{
  const transport:NativeTransport={session:await page.context().newCDPSession(page),sequence:0};
  await page.exposeBinding('carbonControlObserved',async(source,token:number,phase:string,witness?:WitnessTiming)=>{
   const pending=transport.pending;
   if(source.page!==page||source.frame!==page.mainFrame()||!pending||pending.token!==token)throw new Error('carbon:control_ack: foreign observer notification');
   if(phase==='armed'){pending.armed();return;}
   if(phase!=='moving'||pending.notified||!witness)throw new Error('carbon:control_ack: duplicate observer notification');
   pending.notified=true;await pending.moving(witness);
  });
  return transport;
 })();nativeTransports.set(page,owned);return owned;
}
async function performNativeControl(page:Page,assetId:string,start:'Play'|'Resume',action:'Block'|'Pause',controls:ControlTiming[]){
 const startedAtMs=Date.now(),transport=await nativeTransport(page),protocol:PointerReceipt[]=[];
 const plan=await page.evaluate(controlProbe as (request:ProbeRequest)=>ProbeValue,{kind:'baseline' as const,assetId,start,stop:action});
 if(!plan||plan.kind!=='baseline'||!plan.start||!plan.stop)throw new Error('carbon:control_target: missing held plan');
 if(transport.pending)throw new Error('carbon:control_ack: overlapping owned command');
 const stop=plan.stop,token=++transport.sequence;
 let opportunity:ControlOpportunity|null=null,acceptance:ControlAcceptance|null=null,transportError:string|null=null;
 let armed!:()=>void;const ready=new Promise<void>(resolve=>{armed=resolve;});
 let stopped:Promise<void>|undefined,witnessTiming:WitnessTiming|null=null;
 transport.pending={token,armed,notified:false,moving:witness=>{witnessTiming=witness;return stopped=nativePointerClick(transport.session,stop,protocol);}};
 // Move and prepare the one observer while held, before starting natural time.
 await transport.session.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:stop.x,y:stop.y,button:'none',buttons:0,pointerType:'mouse'});
 const observed=page.evaluate(controlProbe,{kind:'observe' as const,baseline:plan,stop:action,token}).then(value=>({ok:true as const,value}),error=>({ok:false as const,error}));
 try{
  const readiness=await Promise.race([ready.then(()=>({ok:true as const})),observed.then(result=>result.ok?{ok:false as const,error:new Error('carbon:control_ack: observer ended before start')}:result)]);
  if(!readiness.ok)throw readiness.error;
  await nativePointerClick(transport.session,plan.start,protocol);
  const result=await observed;if(!result.ok)throw result.error;
  opportunity=result.value.opportunity;acceptance=result.value.acceptance;
  // Parse both raw browser acceptance and later captures with the identical structural contract.
  acceptance.frame=observationSchema.parse(acceptance.frame);
  return acceptance;
 }catch(error){transportError=String(error);throw error;}
 finally{
  await observed;
  await stopped?.catch(error=>{transportError=String(error);});
  transport.pending=undefined;
  controls.push({action,startedAtMs,endedAtMs:Date.now(),clickTimeoutMs:plan.durationMs,opportunity,transportError,acceptance,witnessTiming,protocol});
 }
}
async function resumeForSideCapture(page:Page){
 const point=await page.evaluate(()=>{const buttons=[...document.querySelectorAll('button')].filter(b=>b.textContent?.trim()==='Resume');const b=buttons[0];if(buttons.length!==1||!(b instanceof HTMLButtonElement)||b.disabled)throw new Error('carbon:control_target: Resume unavailable');const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);if(!(hit===b||!!hit&&b.contains(hit)))throw new Error('carbon:control_target: Resume occluded');return{x,y};});
 const transport=await nativeTransport(page);await nativePointerClick(transport.session,{label:'Resume',...point,rect:{x:point.x,y:point.y,width:0,height:0}},[]);
}
function startSideRunningCapture(page: Page, baseline: import('@playwright/test').JSHandle<MotionBaseline>) {
  // Arm while paused. This observes/captures pixels only; every action stays a native UI click.
  return page.evaluate(baseline => new Promise<{ pngBase64: string; width: number; height: number; witness: { assetId: string; level: number; generation: number; sceneUuid: string; cycle: number; index: number; mode: string; angle: string; clockElapsedMs: number; sampledWallMs: number; captureStartedWallMs: number; captureEndedWallMs: number; movingPart: string } }>((resolve, reject) => {
    let frame = 0, done = false;
    const watchdogMs = baseline.durationMs - baseline.clockElapsedMs + baseline.durationMs;
    const timer = setTimeout(() => finish(new Error(`carbon:running_capture: ${baseline.assetId} no actual progression/capture within source watchdog ${watchdogMs}ms`)), watchdogMs);
    function finish(error?: Error) { if (done) return; done = true; clearTimeout(timer); cancelAnimationFrame(frame); if (error) reject(error); }
    const sample = () => {
      try {
        const data = window.carbonInspector?.controlState?.() as { failure?: { code: string; reference: string }; presentation?: { phase: string }; stream?: Observation[] } | undefined;
        if (data?.failure) throw new Error(`${data.failure.code}: ${data.failure.reference}`);
        const canvas = document.querySelector('canvas');
        if (!(canvas instanceof HTMLCanvasElement) || !canvas.dataset.carbonState) { frame = requestAnimationFrame(sample); return; }
        const before = canvas.dataset.carbonState, row = JSON.parse(before) as Observation;
        if (row.assetId !== baseline.assetId || !row.selected || row.identity !== baseline.binding.identity || row.durationMs !== baseline.durationMs ||
          row.lod !== baseline.level || row.lease.generation !== baseline.generation || row.lease.sceneUuid !== baseline.sceneUuid ||
          JSON.stringify(row.lease) !== JSON.stringify(baseline.binding.lease) || data?.presentation?.phase !== 'ready') throw new Error(`carbon:lease_identity: running capture lost selected source/lease ${row.assetId}`);
        if (row.mode === 'complete') throw new Error(`carbon:running_capture: ${row.assetId} completed before any proven side-running capture`);
        if (data?.presentation?.phase !== 'ready' || row.mode !== 'running' || row.angle !== 'side' || row.index <= 0 || row.index >= 64) { frame = requestAnimationFrame(sample); return; }
        if (row.cycle !== (baseline.mode==='idle'?baseline.cycle+1:baseline.cycle) || row.lod !== baseline.level || row.lease.generation !== baseline.generation || row.lease.sceneUuid !== baseline.sceneUuid) throw new Error(`carbon:lease_identity: running capture ${row.assetId}`);
        const moving = row.parts.find(part => { const old = baseline.parts.find(p => p.id === part.id); return old && part.matrix.some((v, i) => Math.abs(v - (old.matrix[i] ?? Infinity)) > 1e-6); });
        if (!moving) { frame = requestAnimationFrame(sample); return; }
        // Bind the image to an actual retained diagnostic row, rather than a later
        // unsampled render with the same index. No row is inserted or synthesized.
        if (data?.stream?.at(-1)?.sampledWallMs !== row.sampledWallMs) { frame = requestAnimationFrame(sample); return; }
        const gl = canvas.getContext('webgl2');
        if (!gl || gl.isContextLost()) throw new Error(`carbon:running_capture: actual WebGL context unavailable ${row.assetId}`);
        const captureStartedWallMs = performance.now(), png = canvas.toDataURL('image/png'), captureEndedWallMs = performance.now();
        // A separate RAF callback cannot interleave the renderer's synchronous draw.
        // The preserved buffer and its published row must remain unchanged during readback.
        if (canvas.dataset.carbonState !== before) throw new Error(`carbon:running_capture: draw witness changed during pixel readback ${row.assetId}`);
        finish(); resolve({ pngBase64: png.slice('data:image/png;base64,'.length), width: canvas.width, height: canvas.height, witness: { assetId: row.assetId, level: row.lod, generation: row.lease.generation, sceneUuid: row.lease.sceneUuid, cycle: row.cycle, index: row.index, mode: row.mode, angle: row.angle, clockElapsedMs: row.clockElapsedMs, sampledWallMs: row.sampledWallMs, captureStartedWallMs, captureEndedWallMs, movingPart: moving.id } });
      } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    frame = requestAnimationFrame(sample);
  }), baseline).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }));
}
type RunningCaptureWitness = { assetId: string; level: number; generation: number; sceneUuid: string; cycle: number; index: number; mode: string; angle: string; clockElapsedMs: number; sampledWallMs: number; captureStartedWallMs: number; captureEndedWallMs: number; movingPart: string };
type RunningScreenshot = { path: string; bytes: number; sha256: string; width: number; height: number; scope: string; witness: RunningCaptureWitness };
async function saveSideCapture(info: import('@playwright/test').TestInfo, key: string, task: ReturnType<typeof startSideRunningCapture>): Promise<RunningScreenshot> {
  const result = await task;
  if (!result.ok) throw new Error(result.error);
  const { pngBase64, width, height, witness } = result.value, bytes = Buffer.from(pngBase64, 'base64');
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || width <= 0 || height <= 0 || witness.mode !== 'running' || witness.angle !== 'side') throw new Error(`carbon:running_capture: invalid actual PNG/witness ${key}`);
  const path = info.outputPath(`${key}-side-running.png`); await writeFile(path, bytes, { flag: 'wx' });
  return { path, bytes: bytes.length, sha256: sha(bytes), width, height, scope: 'actual preserved WebGL canvas pixels; native video retains the full UI; not a synthetic image', witness };
}

type DiagnosticIndex = { variant: string; path: string; gzipBytes: number; gzipSha256: string; rawBytes: number; rawSha256: string; snapshotSha256: string; streamRows: number; eventRows: number; actionRows: number; droppedRows: number | null; firstSampledWallMs: number | null; lastSampledWallMs: number | null; caseDurationMs: number; familyDurationMs: number | null; clockElapsedMs: number | null; nativeChecks: number; nativeChecksByRule: Record<string, number>; validationFailureCount: number; roundTripVerified: boolean; failure: string | null };
async function persistDiagnostic(info: import('@playwright/test').TestInfo, pin: typeof pins.assets[number], packet: Awaited<ReturnType<typeof captureSnapshot>>, head: { attempt: string; startedAtMs: number; endedAtMs: number; failure: string | null; validation: Audit; controls: ControlTiming[]; runningScreenshot: RunningScreenshot | null; cycleHistory:ControlHistory|null }, index: DiagnosticIndex[]) {
  const snapshot = JSON.parse(packet.raw.toString('utf8')) as { stream?: Observation[]; events?: unknown[]; actions?: unknown[]; dropped?: number; latest?: Observation } | null;
  const prefix = JSON.stringify({ ...head, pin, scope: 'family_authorized_synthetic_inspector', independentVisualApproval: 'pending' });
  const raw = Buffer.concat([Buffer.from(prefix.slice(0, -1) + ',"observation":'), packet.raw, Buffer.from('}\n')]);
  const path = info.outputPath(`${pin.key}-diagnostic-stream.json.gz`), packed = gzipSync(raw, { level: 9 });
  await writeFile(path, packed, { flag: 'wx' });
  const disk = await readFile(path), rows = snapshot?.stream ?? [];
  const record: DiagnosticIndex = { variant: pin.variant, path, gzipBytes: disk.length, gzipSha256: sha(disk), rawBytes: raw.length, rawSha256: sha(raw), snapshotSha256: packet.rawSha256,
    streamRows: rows.length, eventRows: snapshot?.events?.length ?? 0, actionRows: snapshot?.actions?.length ?? 0, droppedRows: snapshot?.dropped ?? null,
    firstSampledWallMs: rows[0]?.sampledWallMs ?? null, lastSampledWallMs: rows.at(-1)?.sampledWallMs ?? null,
    caseDurationMs: head.endedAtMs - head.startedAtMs, familyDurationMs: snapshot?.latest?.durationMs ?? null, clockElapsedMs: snapshot?.latest?.clockElapsedMs ?? null,
    nativeChecks: head.validation.checks, nativeChecksByRule: head.validation.byRule, validationFailureCount: head.validation.failures.length, roundTripVerified: false, failure: head.failure };
  index.push(record);
  const restored = gunzipSync(disk);
  if (!restored.equals(raw) || sha(restored) !== record.rawSha256) throw new Error(`carbon:gzip_integrity: ${pin.variant} expected ${record.rawBytes}/${record.rawSha256}, actual ${restored.length}/${sha(restored)}`);
  const decoded = JSON.parse(restored.toString('utf8')) as { observation?: { stream?: unknown[]; events?: unknown[]; actions?: unknown[] } };
  if ((decoded.observation?.stream?.length ?? 0) !== record.streamRows || (decoded.observation?.events?.length ?? 0) !== record.eventRows || (decoded.observation?.actions?.length ?? 0) !== record.actionRows) throw new Error(`carbon:gzip_rows: ${pin.variant}`);
  record.roundTripVerified = true;
}
function validateStream(data: z.infer<typeof snapshotSchema>, pin: typeof pins.assets[number], idle: Observation | undefined, audit: Audit) {
  audit.collect = true;
  try {
    const context = `${pin.variant}/full-stream`, family = pins.families.find(row => row.family === pin.family);
    checked(audit, context, 'source.family', !!family, true, !!family);
    if (family) {
      try {
      const native = delivery.assets.find(row=>row.id===pin.id);
      const parent = delivery.families.find(row=>row.family===pin.family)?.manifest ?? family.manifest;
      const source = z.object({ family:z.string(), mode:z.string(), manifestHash:z.string(), evaluatedBundleHash:z.string(), bundleId:z.string(),
        canonicalManifest:received, parentManifest:received, receivedManifest:received, editableSource:z.object({path:z.string(),sha256:z.string()}), canonicalSource:z.object({path:z.string(),sha256:z.string()}) }).parse(data.source);
      const mode = pin.family==='stainless' ? 'canonical-shared' : 'native';
      exact(audit,context,'native.member',!!native,mode==='native');
      exact(audit,context,'source.family',source.family,pin.family);
      exact(audit,context,'source.mode',source.mode,mode);
      exact(audit,context,'source.bundle',[source.manifestHash,source.evaluatedBundleHash,source.bundleId],[parent.sha256,parent.sha256,'synthetic-'+pin.family+'-'+parent.sha256.slice(0,16)]);
      const origin = new URL(source.canonicalManifest.url).origin;
      const response = (asset:{path:string;bytes:number;sha256:string})=>({url:origin+'/'+asset.path.slice(7),bytes:asset.bytes,sha256:asset.sha256});
      exact(audit,context,'manifest.original',source.canonicalManifest,response(family.manifest));
      exact(audit,context,'manifest.delivery',source.receivedManifest,response(parent));
      exact(audit,context,'manifest.parent',source.parentManifest,response(parent));
      const editable = native?.source ?? pin.source;
      exact(audit,context,'source.editable',source.editableSource,{path:editable.path,sha256:editable.sha256});
      exact(audit,context,'source.original',source.canonicalSource,{path:pin.source.path,sha256:pin.source.sha256});
      } catch (error: unknown) {
        checked(audit, context, 'source.validation', error instanceof Error ? error.message : String(error), 'valid source-to-render binding', false);
      }

    }
    exact(audit, context, 'rows.dropped', data.dropped, 0);
    for (const row of data.stream) {
      try {
        const native = delivery.assets.find(item=>item.id===pin.id), lod = (native?.lods ?? pin.lods).find(item=>item.level===row.lod);
        if (!lod) throw new Error('carbon:missing_lod: '+pin.id);
        const origin = new URL(row.lease.received.url).origin;
        exact(audit,rowId(row),'loader.received',row.lease.received,{url:origin+'/'+lod.path.slice(7),bytes:lod.bytes,sha256:lod.sha256});
        exact(audit,rowId(row),'loader.mode',row.lease.mode,pin.family==='stainless'?'canonical-shared':'native');
      } catch (error: unknown) { checked(audit,rowId(row),'loader.validation',error instanceof Error ? error.message : String(error),'valid actual loader response',false); }
      assertRendered(row, audit); if (idle) exact(audit, rowId(row), 'identity.stable', row.identity, idle.identity); }
    for (let i = 1; i < data.stream.length; i++) {
      const previous = data.stream[i - 1], current = data.stream[i];
      if (!previous || !current) throw new Error(`carbon:missing_observation: ${context}/row${i}`);
      checked(audit, rowId(current), 'cadence.wall', current.sampledWallMs, { greaterThan: previous.sampledWallMs }, current.sampledWallMs > previous.sampledWallMs);
      checked(audit, rowId(current), 'cadence.clock', current.clockElapsedMs, { atLeast: previous.clockElapsedMs }, current.cycle===previous.cycle ? current.clockElapsedMs>=previous.clockElapsedMs : current.cycle===previous.cycle+1&&(previous.cycle===0||previous.mode==='complete'&&previous.index===64&&previous.clockElapsedMs===previous.durationMs));
    }
    if (idle) for (const part of idle.parts) {
      const moved = data.stream.some(row => row.parts.find(p => p.id === part.id)?.matrix.some((v, i) => Math.abs(v - (part.matrix[i] ?? Infinity)) > 1e-4));
      checked(audit, `${context}/${part.id}`, 'motion.observed', moved, true, moved);
    }
  } catch (error: unknown) {
    checked(audit, pin.variant+'/full-stream', 'source.validation', error instanceof Error ? error.message : String(error), 'valid source-to-render binding', false);
  } finally { audit.collect = false; }
}

test('carbon_static_originals_and_three_lods', async ({}, info) => {
  const result = await inspectCarbon(process.cwd());
  expect(result.counts).toEqual({ steelmaking: 10, 'hot-rolling': 21, stainless: 4 }); expect(result.assets).toHaveLength(35);
  const raw = Buffer.from(JSON.stringify(result)), path = info.outputPath('carbon-static-source-inspection.json.gz');
  await writeFile(path, gzipSync(raw, { level: 9 }), { flag: 'wx' });
  const disk = await readFile(path), decoded = gunzipSync(disk);
  if (!decoded.equals(raw)) throw new Error('carbon:gzip_integrity: static source inspection');
  await recordJson(info, 'carbon-static-source-inspection-index', { path, gzipSha256: sha(disk), rawSha256: sha(raw), rawBytes: raw.length, gzipBytes: disk.length, variants: result.assets.length, roundTripVerified: true });
});

test('all_carbon_hot_variants_full_cycle', async ({ page, baseURL }, info) => {
  test.setTimeout(900_000);
  if (!baseURL) throw new Error('carbon:missing_dependency: owned miniature-preview URL');
  const recording = await startCarbonObservation(page, baseURL, info);
  const cases: { variant: string; status: string; error?: string }[] = [], diagnosticIndex: DiagnosticIndex[] = [];
  const infrastructureFailures = new Map<string, string[]>();
  let failFast: { key: string; variants: string[]; visited: number; expected: number } | null = null;
  let before: ReturnType<typeof verifyCarbonInputs> | undefined;
  try {
    recording.assertReady(); before = verifyCarbonInputs(process.cwd());
    for (const pin of controlLaw.sourcePins) { const bytes=await readFile(pin.path); if(bytes.length!==pin.bytes||sha(bytes)!==pin.sha256)throw new Error('carbon:control_source: changed original sample/envelope '+pin.path); }
    expect(before.assets).toBe(35); expect(before.lods).toBe(105);
    await page.goto(`${entry}?qa-attempt=${recording.identity.attempt_id}`);
    await expect(page.getByTestId('carbon-scope')).toContainText('합성 family');
    for (const pin of pins.assets) {
      const startedAtMs = Date.now(), audit = newAudit();
      let cycleHistory:ControlHistory|null=null;
      let failure: string | undefined, idleRow: Observation | undefined;
      const controls: ControlTiming[] = [];
      let sideTask: ReturnType<typeof startSideRunningCapture> | undefined, sideBaseline: import('@playwright/test').JSHandle<MotionBaseline> | undefined, runningScreenshot: RunningScreenshot | null = null;
      try {
        await page.getByLabel('실제 자산', { exact: true }).selectOption(pin.id);
        const idle = await waitObserved(page, { assetId: pin.id, mode: 'idle', lod: 0 });
        const shortCycle=idle.durationMs===2000,expectedCycles=shortCycle?2:1;
        idleRow = idle; expect(idle.variant).toBe(pin.variant); exact(audit, rowId(idle), 'idle.index', idle.index, 0); assertRendered(idle, audit);
        await page.screenshot({ path: info.outputPath(`${pin.key}-front-idle.png`), timeout: 5000 });
        // Prepare side framing while idle; the short running section does no image/stream I/O.
        await page.getByLabel('관측 각도', { exact: true }).selectOption('side');
        await waitObserved(page, { assetId: pin.id, mode: 'idle', angle: 'side' });
        sideBaseline=await armMotionBaseline(page,pin.id);
        sideTask=startSideRunningCapture(page,sideBaseline);
        const blockAccepted = await performNativeControl(page, pin.id, 'Play', 'Block', controls);
        const blocked = await waitObserved(page, { assetId: pin.id, mode: 'blocked' });
        checked(audit, rowId(blocked), 'control.block_intermediate', blocked.index, '0 < index < 64', blocked.index > 0 && blocked.index < 64);
        exact(audit, rowId(blocked), 'control.accepted_frozen', freeze(blocked), freeze(blockAccepted.frame));
        const held = await waitObserved(page, { assetId: pin.id, mode: 'blocked', wallAfter: blocked.sampledWallMs + 350 });
        exact(audit, rowId(held), 'blocked.clock', held.clockElapsedMs, blocked.clockElapsedMs); exact(audit, rowId(held), 'blocked.frozen', freeze(held), freeze(blocked));
        await page.getByLabel('관측 각도', { exact: true }).selectOption('close');
        await waitObserved(page, { assetId: pin.id, angle: 'close', mode: 'blocked' });
        await page.screenshot({ path: info.outputPath(`${pin.key}-near-blocked.png`), timeout: 5000 });
        await page.getByRole('button', { name: 'LOD 1', exact: true }).click({ timeout: 2000 });
        const lod1 = await waitObserved(page, { assetId: pin.id, mode: 'blocked', lod: 1 });
        exact(audit, rowId(lod1), 'lod.frozen', freeze(lod1), freeze(blocked)); assertRendered(lod1, audit);
        checked(audit, rowId(lod1), 'lease.new_generation', lod1.lease.generation, { greaterThan: blocked.lease.generation }, lod1.lease.generation > blocked.lease.generation); checked(audit, rowId(lod1), 'lease.new_scene', lod1.lease.sceneUuid, { differsFrom: blocked.lease.sceneUuid }, lod1.lease.sceneUuid !== blocked.lease.sceneUuid); exact(audit, rowId(lod1), 'lease.same_root', lod1.lease.rootUuid, blocked.lease.rootUuid);
        const pauseAndHold=async(start:'Play'|'Resume')=>{
          const pauseAccepted=await performNativeControl(page,pin.id,start,'Pause',controls);
          const paused=await waitObserved(page,{assetId:pin.id,mode:'paused'});
          checked(audit,rowId(paused),'control.pause_intermediate',paused.index,'0 < index < 64',paused.index>0&&paused.index<64);
          exact(audit,rowId(paused),'control.accepted_frozen',freeze(paused),freeze(pauseAccepted.frame));
          const pauseHeld=await waitObserved(page,{assetId:pin.id,mode:'paused',wallAfter:paused.sampledWallMs+350});
          exact(audit,rowId(pauseHeld),'paused.clock',pauseHeld.clockElapsedMs,paused.clockElapsedMs);exact(audit,rowId(pauseHeld),'paused.frozen',freeze(pauseHeld),freeze(paused));
          return paused;
        };
        // Short source phases give each hold its own ordinary natural Play cycle.
        const heldForLod2=shortCycle?blocked:await pauseAndHold('Resume');
        await page.getByRole('button', { name: 'LOD 2', exact: true }).click({ timeout: 2000 });
        const lod2 = await waitObserved(page, { assetId: pin.id, mode: heldForLod2.mode, lod: 2 });
        exact(audit, rowId(lod2), 'lod.frozen', freeze(lod2), freeze(heldForLod2)); assertRendered(lod2, audit);
        checked(audit, rowId(lod2), 'lease.new_generation', lod2.lease.generation, { greaterThan: heldForLod2.lease.generation }, lod2.lease.generation > heldForLod2.lease.generation); checked(audit, rowId(lod2), 'lease.new_scene', lod2.lease.sceneUuid, { differsFrom: heldForLod2.lease.sceneUuid }, lod2.lease.sceneUuid !== heldForLod2.lease.sceneUuid); exact(audit, rowId(lod2), 'lease.same_root', lod2.lease.rootUuid, heldForLod2.lease.rootUuid);
        checked(audit, rowId(lod1), 'lod.triangles', lod1.triangles, { lessThan: idle.triangles }, lod1.triangles < idle.triangles); checked(audit, rowId(lod2), 'lod.triangles', lod2.triangles, { lessThan: lod1.triangles }, lod2.triangles < lod1.triangles);
        await page.getByLabel('관측 각도', { exact: true }).selectOption('side');
        await waitObserved(page, { assetId: pin.id, mode: heldForLod2.mode, angle: 'side', lod: 2 });
        runningScreenshot = await saveSideCapture(info, pin.key, sideTask);
        await sideBaseline.dispose(); sideBaseline = undefined;
        await resumeForSideCapture(page);
        let complete = await waitObserved(page, { assetId: pin.id, mode: 'complete' });
        expect({ index: complete.index, elapsedMs: complete.clockElapsedMs, cycles: complete.cycle }).toEqual({ index: 64, elapsedMs: idle.durationMs, cycles: 1 });
        if(shortCycle){
          await pauseAndHold('Play');
          await resumeForSideCapture(page);
          complete=await waitObserved(page,{assetId:pin.id,mode:'complete'});
        }
        expect({index:complete.index,elapsedMs:complete.clockElapsedMs,cycles:complete.cycle}).toEqual({index:64,elapsedMs:idle.durationMs,cycles:expectedCycles});
        const controlHistory = await page.evaluate(controlProbe as (request:ProbeRequest)=>ProbeValue, {kind:'audit' as const,assetId:pin.id});
        if(controlHistory&&controlHistory.kind==='audit')cycleHistory=controlHistory;
        checked(audit,pin.variant,'control.source_continuity',controlHistory,'source-derived chronological custody and held geometry',!!controlHistory&&controlHistory.kind==='audit'&&controlHistory.rows>0&&controlHistory.cycles.length===expectedCycles);
        await page.getByLabel('관측 각도', { exact: true }).selectOption('rear');
        await waitObserved(page, { assetId: pin.id, angle: 'rear', mode: 'complete' });
        await page.screenshot({ path: info.outputPath(`${pin.key}-rear-complete.png`), timeout: 5000 });
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
        try { await page.screenshot({ path: info.outputPath(`${pin.key}-failure.png`), timeout: 5000 }); } catch (error) { failure += `; failure screenshot: ${error instanceof Error ? error.message : String(error)}`; }
      } finally {
        if (sideTask && !runningScreenshot) { try { runningScreenshot = await saveSideCapture(info, pin.key, sideTask); } catch (error) { failure ??= error instanceof Error ? error.message : String(error); } }
        if (sideBaseline) await sideBaseline.dispose();
        const packet = await captureSnapshot(page);
        const rawValue: unknown = JSON.parse(packet.raw.toString('utf8')), parsed = snapshotSchema.safeParse(rawValue);
        audit.checks++; audit.byRule['schema.finite_and_shape'] = (audit.byRule['schema.finite_and_shape'] ?? 0) + 1;
        if (parsed.success) {
          validateStream(parsed.data, pin, idleRow, audit);
          audit.collect = true;
          if (runningScreenshot) {
            const witness = runningScreenshot.witness;
            const imageRow = parsed.data.stream.find(row => row.assetId === witness.assetId && row.sampledWallMs === witness.sampledWallMs && row.lease.generation === witness.generation && row.lease.sceneUuid === witness.sceneUuid);
            checked(audit, pin.variant, 'capture.actual_draw_row', !!imageRow, true, !!imageRow);
            if (imageRow) { exact(audit, rowId(imageRow), 'capture.running', imageRow.mode, 'running'); exact(audit, rowId(imageRow), 'capture.side', imageRow.angle, 'side'); }
          }
          if (!failure) {
            exact(audit, pin.variant, 'control.native_actions', controls.map(row => row.action), ['Block', 'Pause']);
            exact(audit, pin.variant, 'capture.present', !!runningScreenshot, true);
            checked(audit, pin.variant, 'rows.minimum', parsed.data.stream.length, '> 15', parsed.data.stream.length > 15);
            checked(audit, pin.variant, 'events.observed', parsed.data.events.length, '> 0', parsed.data.events.length > 0);
            exact(audit, pin.variant, 'lod.coverage', [...new Set(parsed.data.stream.map(row => row.lod))].sort(), [0, 1, 2]);
          }
          audit.collect = false;
        } else {
          for (const issue of parsed.error.issues) audit.failures.push({ row: `${pin.variant}/${issue.path.join('.')}`, rule: 'schema.finite_and_shape', expected: issue.message, actual: issue.path.reduce<unknown>((v, key) => v && typeof v === 'object' ? Reflect.get(v, key) : undefined, rawValue) });
          const rows = rawValue && typeof rawValue === 'object' ? Reflect.get(rawValue, 'stream') : null;
          if (Array.isArray(rows)) {
            audit.collect = true;
            for (const row of rows) { const valid = observationSchema.safeParse(row); if (valid.success) assertRendered(valid.data, audit); }
            audit.collect = false;
          }
        }
        if (audit.failures.length && !failure) failure = `carbon:validation: ${JSON.stringify(audit.failures[0])}; totalFailures=${audit.failures.length}`;
        const endedAtMs = Date.now();
        await persistDiagnostic(info, pin, packet, { attempt: recording.identity.attempt_id, startedAtMs, endedAtMs, failure: failure ?? null, validation: audit, controls, runningScreenshot, cycleHistory }, diagnosticIndex);
        cases.push(failure ? { variant: pin.variant, status: 'failed', error: failure } : { variant: pin.variant, status: 'observed_family_cycle' });
        if (!failure && parsed.success) expect({ variant: pin.variant, levels: [...new Set(parsed.data.stream.map(row => row.lod))].sort(), roundTripVerified: diagnosticIndex.at(-1)?.roundTripVerified }).toEqual({ variant: pin.variant, levels: [0, 1, 2], roundTripVerified: true });
        if (failure) {
          const data = parsed.success ? parsed.data : null;
          // Only the original shared pre-mount failure may stop the first two empty cases.
          // Any observation, control attempt or asset validation failure requires continued traversal.
          const preMount = cases.length <= 2 && !idleRow && controls.length === 0 && !runningScreenshot &&
            data?.latest === null && data.failure?.code === 'carbon:lease_identity' && data.failure.reference === pin.variant &&
            data.failure.observed === 'carbon:lease_identity: detached display group ' + pin.id && audit.failures.length === 0 &&
            diagnosticIndex.length === cases.length && diagnosticIndex.every(row => row.roundTripVerified &&
              row.streamRows === 0 && row.eventRows === 0 && row.actionRows === 0 && row.droppedRows === 0);
          const key = preMount ? 'carbon:lease_identity: detached display group' : undefined;
          if (key) { const variants = [...(infrastructureFailures.get(key) ?? []), pin.variant]; infrastructureFailures.set(key, variants); if (variants.length === 2 && cases.length === 2) failFast = { key, variants, visited: cases.length, expected: pins.assets.length }; }
        }
      }
      if (failFast) throw new Error(`carbon:recurrent_inspector_infrastructure: ${failFast.key}; ${failFast.visited}/${failFast.expected} variants visited, full family incomplete; lossless representative diagnostics retained`);
    }
    expect(verifyCarbonInputs(process.cwd())).toEqual(before);
    expect(cases).toHaveLength(35); expect(cases.filter(row => row.status === 'failed'), JSON.stringify(cases.filter(row => row.status === 'failed'))).toEqual([]);
  } finally {
    // Attach only this small index, never the raw/gzip diagnostics or video/trace copies.
    try { await recordJson(info, 'carbon-diagnostics-index', { format: 'lossless JSON gzip, level 9', diagnosticIndex, expectedVariants: pins.assets.length, nativeCheckCount: diagnosticIndex.reduce((n, r) => n + r.nativeChecks, 0), nativeCheckDefinition: 'actual native predicate/deep-equality calls; schema validation also covers every finite typed field; not Playwright step counts', failFast }); } finally {
    const media = await recording.finish();
    await recordJson(info, 'carbon-family-cycle-media', { attempt: recording.identity.attempt_id, cases, before, failFast, expectedVariantCount: pins.assets.length, visitedVariantCount: cases.length,
      completedVariantCount: cases.filter(row => row.status === 'observed_family_cycle').length, fullFamilyCompleted: cases.length === pins.assets.length && cases.every(row => row.status === 'observed_family_cycle'),
      after: before ? verifyCarbonInputs(process.cwd()) : null, media, source: await artifact('assets/source/steelmaking/miniature/carbon/candidate-source.json'),
      scope: 'Family inspection attempt, expected 35 assets / 3 LODs; full lossless diagnostic paths/hashes in the small index; independent visual review separate' });
    }
  }
});

test('reject_bad_pivot_missing_variant_or_support', async ({ page, baseURL }, info) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error('carbon:missing_dependency: owned miniature-preview URL');
  const recording = await startCarbonObservation(page, baseURL, info);
  const reports: unknown[] = [];
  let before: ReturnType<typeof verifyCarbonInputs> | undefined;
  try {
    recording.assertReady();
    before = verifyCarbonInputs(process.cwd());
    const staticResult = await rejectMutations(process.cwd());
    expect(staticResult.map(row => row.code)).toEqual(['carbon:missing_variant', 'carbon:pivot', 'carbon:support']);
    const clones = mutationPayloads(process.cwd());
    for (const clone of clones) {
      const startedAtMs = Date.now();
      await page.route('**/__carbon_negative__.json', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
        mode: clone.mode, family: clone.family, assetId: clone.assetId, manifest: clone.manifest, manifestSha256: clone.manifestSha256, originalManifestHashes: clone.originalManifestHashes }) }));
      if (clone.artifactUrl) await page.route(`**${clone.artifactUrl}`, route => route.fulfill({ contentType: 'model/gltf-binary', body: Buffer.from(clone.bytes) }));
      try {
        await page.goto(`${entry}?asset=${encodeURIComponent(clone.assetId)}&qa-negative=${clone.mode}&qa-attempt=${recording.identity.attempt_id}`);
        await expect(page.getByLabel('실제 자산', { exact: true })).toHaveValue(clone.assetId);
        await expect(page.getByRole('alert')).toContainText(clone.mode === 'variant' ? `binding: asset:${clone.assetId}` : clone.mode === 'pivot' ? 'rest:' : 'socket support:support');
        await expect(page.getByTestId('carbon-target-triangles')).toHaveText('0');
        await page.screenshot({ path: info.outputPath(`${clone.mode}-rejected.png`) });
        reports.push({ mode: clone.mode, startedAtMs, endedAtMs: Date.now(), error: await page.getByRole('alert').textContent(),
          localManifestSha256: clone.manifestSha256, originalGlbSha256: clone.originalGlbSha256, changedGlbSha256: clone.changedGlbSha256 });
      } finally { await page.unroute('**/__carbon_negative__.json'); if (clone.artifactUrl) await page.unroute(`**${clone.artifactUrl}`); }
    }
    expect(verifyCarbonInputs(process.cwd())).toEqual(before); expect(reports).toHaveLength(3);
    const clone = clones.find(row => row.mode === 'pivot');
    if (!clone) throw new Error('carbon:missing_dependency: signature negative clone');
    const startedAtMs = Date.now();
    await page.route('**/__carbon_negative__.json', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      mode: clone.mode, family: clone.family, assetId: clone.assetId, manifest: clone.manifest, manifestSha256: '0'.repeat(64), originalManifestHashes: clone.originalManifestHashes }) }));
    try {
      await page.goto(`${entry}?asset=${encodeURIComponent(clone.assetId)}&qa-negative=pivot&qa-attempt=${recording.identity.attempt_id}`);
      await expect(page.getByRole('alert')).toContainText('carbon:provenance: QA clone manifest/source identity');
      await expect(page.locator('canvas')).toHaveCount(0);
      await page.screenshot({ path: info.outputPath('signature-rejected.png') });
      reports.push({ mode: 'signature', startedAtMs, endedAtMs: Date.now(), error: await page.getByRole('alert').textContent() });
    } finally { await page.unroute('**/__carbon_negative__.json'); }
    expect(verifyCarbonInputs(process.cwd())).toEqual(before);
    await recordJson(info, 'carbon-static-mutation-oracle', staticResult);
  } finally {
    const media = await recording.finish();
    await recordJson(info, 'carbon-negative-media', { attempt: recording.identity.attempt_id, reports, before, after: before ? verifyCarbonInputs(process.cwd()) : null, media,
      scope: 'Private QA clones, recomputed immutable manifest/GLB digests, production structured rejection; originals preserved' });
  }
});
