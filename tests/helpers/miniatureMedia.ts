import { isDeepStrictEqual } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { z } from 'zod';
export class MiniatureMediaError extends Error {
    readonly name = 'MiniatureMediaError';
}
const eventShape = z.object({ type: z.string(), callId: z.string().optional(), class: z.string().optional(), method: z.string().optional(), startTime: z.number().finite().optional(), endTime: z.number().finite().optional(), timestamp: z.number().finite().optional(), pageId: z.string().optional(), file: z.string().optional(), params: z.record(z.string(), z.unknown()).optional(), result: z.record(z.string(), z.unknown()).optional(), error: z.unknown().optional() }).passthrough();
function ensure(ok: boolean, message: string): asserts ok { if (!ok)
    throw new MiniatureMediaError(message); }
/** Read original Playwright ZIP members in memory; never extract paths or invoke a child decoder. */
export function traceMembers(bytes: Buffer) { let end = -1; for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (bytes.readUInt32LE(i) === 0x06054b50) {
        end = i;
        break;
    } ensure(end >= 0, 'Trace ZIP directory'); const count = bytes.readUInt16LE(end + 10), files: {
    name: string;
    body: Buffer;
}[] = []; let at = bytes.readUInt32LE(end + 16); for (let n = 0; n < count; n++) {
    ensure(bytes.readUInt32LE(at) === 0x02014b50, 'Trace ZIP member');
    const method = bytes.readUInt16LE(at + 10), size = bytes.readUInt32LE(at + 20), length = bytes.readUInt32LE(at + 24), names = bytes.readUInt16LE(at + 28), extra = bytes.readUInt16LE(at + 30), comments = bytes.readUInt16LE(at + 32), offset = bytes.readUInt32LE(at + 42), name = bytes.subarray(at + 46, at + 46 + names).toString('utf8');
    if (name.endsWith('.trace') || name.startsWith('screencast/')) {
        ensure(bytes.readUInt32LE(offset) === 0x04034b50, 'Trace ZIP local header');
        const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28), compressed = bytes.subarray(start, start + size);
        ensure(method === 0 || method === 8, 'Trace compression unsupported');
        const body = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: length + 1 });
        ensure(body.length === length, 'Trace decompressed length');
        files.push({ name, body });
    }
    at += 46 + names + extra + comments;
} return files; }
export type FingerprintBounds = {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
};
export type TraceExpected = { captureId:string; attemptId:string; frameSha256:string; samples:readonly unknown[]; parseSample:(value:unknown)=>unknown; authority:{runId:string;revision:number;confirmedSimMs:number;bundleHash:string} };
export function validateMiniatureTrace(entries: readonly {name:string;body:Buffer}[], input:TraceExpected) {
    const streams=entries.filter(e=>e.name.endsWith('.trace')); ensure(streams.length===1,'Trace single context stream');
    const stream=streams[0]; ensure(stream!==undefined,'Trace stream');
    const events=stream.body.toString('utf8').split('\n').filter(Boolean).map(l=>eventShape.parse(JSON.parse(l)));
    const actions=events.filter(e=>e.type==='before'), pages=actions.filter(e=>e.class==='BrowserContext'&&e.method==='newPage');
    ensure(pages.length===1,'Trace single page context');
    const complete=(before:z.infer<typeof eventShape>|undefined)=>{ensure(before!==undefined,'Trace missing primitive');const matches=events.filter(e=>e.type==='after'&&e.callId===before.callId);ensure(before.callId!==undefined&&actions.filter(a=>a.callId===before.callId).length===1&&matches.length===1,'Trace unique call completion');const after=matches[0];ensure(before.startTime!==undefined&&after?.endTime!==undefined&&after.endTime>=before.startTime&&after.error===undefined,'Trace successful finite completion');return {before,after,start:before.startTime,end:after.endTime};};
    const navigations=actions.filter(e=>e.class==='Frame'&&e.method==='goto');ensure(navigations.length===1,'Trace navigation count');const nav=navigations[0];ensure(nav!==undefined&&typeof nav.params?.url==='string','Trace navigation URL');
    const url=new URL(nav.params.url,'http://127.0.0.1');ensure(url.pathname==='/tests/fixtures/miniature-preview/index.html'&&url.searchParams.get('capture')===input.captureId&&url.searchParams.get('qa-attempt')===input.attemptId,'Trace current capture navigation');
    const navigation=complete(nav), shots=actions.filter(e=>e.class==='Page'&&e.method==='screenshot'), clicks=actions.filter(e=>e.class==='Frame'&&e.method==='click'), reads=actions.filter(e=>e.class==='Frame'&&e.method==='getAttribute'&&e.params?.name==='data-miniature-sample');
    ensure(shots.length===1&&clicks.length===2&&reads.length===3&&input.samples.length===3,'Trace primitive counts');
    const shot=shots[0];ensure(shot!==undefined&&shot.params?.fullPage===true&&shot.params?.type==='png','Trace Step0 screenshot');
    ensure(clicks.every(c=>c.params?.selector==='#target-toggle'&&c.params?.strict===true)&&reads.every(r=>r.params?.selector==='canvas'&&r.params?.strict===true),'Trace target selectors');
    const timeline=[navigation,complete(shot),...reads.flatMap((r,i)=>i<2?[complete(r),complete(clicks[i])]:[complete(r)])];
    ensure(timeline.every((c,i)=>i===0||c.start> (timeline[i-1]?.end??Infinity)),'Trace primitive order');
    const tuple=z.object({captureId:z.string(),attemptId:z.string(),frameSha256:z.string(),runId:z.string(),revision:z.number(),confirmedSimMs:z.number(),bundleHash:z.string(),drawSequence:z.number(),effectiveVisible:z.boolean(),entityId:z.literal('CUT-SLAB'),lod:z.literal(0)});
    reads.forEach((r,i)=>{const value=complete(r).after.result?.value;ensure(typeof value==='string','Trace sampled JSON return');const sample=input.parseSample(JSON.parse(value)),v=tuple.parse(sample);ensure(isDeepStrictEqual(sample,input.samples[i])&&v.captureId===input.captureId&&v.attemptId===input.attemptId&&v.frameSha256===input.frameSha256&&v.drawSequence===i+1&&v.effectiveVisible===(i!==1)&&v.runId===input.authority.runId&&v.revision===input.authority.revision&&v.confirmedSimMs===input.authority.confirmedSimMs&&v.bundleHash===input.authority.bundleHash,'Trace sampled authority/order');});
    const frames=events.filter(e=>e.type==='screencast-frame'), pageIds=new Set(frames.map(f=>f.pageId));ensure(pageIds.size===1&&!pageIds.has(undefined),'Trace single screencast page');
    const first=complete(clicks[0]),second=complete(clicks[1]),step=complete(shot);
    // A displayed frame can be recorded while the Step 0 screenshot is in flight.
    for(const [low,high]of [[step.start,first.start],[first.end,second.start],[second.end,Infinity]] satisfies [number,number][])ensure(frames.some(f=>{if(f.timestamp===undefined||f.timestamp<=low||f.timestamp>=high||!f.file?.startsWith('screencast/'))return false;const member=entries.find(e=>e.name===f.file);return member!==undefined&&member.body.length>4&&member.body.readUInt16BE(0)===0xffd8&&member.body.readUInt16BE(member.body.length-2)===0xffd9;}),'Trace displayed interval JPEG');
    ensure(events.some(e=>e.type==='frame-snapshot'&&JSON.stringify(e).includes(input.captureId)&&JSON.stringify(e).includes(input.frameSha256.slice(0,16))),'Trace visible fingerprint snapshot');
    return {traceEvents:events.length,traceScreencastFrames:frames.length,orderedActions:{navigation:navigation.start,hide:first.start,restore:second.start}};
}
export async function verifyMiniatureMedia(page: Page, input: {
    readonly video: string;
    readonly trace: string;
    readonly step0: string;
    readonly captureId: string;
    readonly frameSha256: string;
    readonly fingerprint: FingerprintBounds;
    readonly attemptId: string;
    readonly samples: readonly unknown[];
    readonly parseSample: (value: unknown) => unknown;
    readonly authority: {runId:string; revision:number; confirmedSimMs:number; bundleHash:string};
}) {
    const entries = traceMembers(await readFile(input.trace)), trace = validateMiniatureTrace(entries,input);
    const video = await readFile(input.video), reference = await readFile(input.step0);
    const decoded = await page.evaluate(async ({ encoded, reference, bounds }) => {
        const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0)), video = document.createElement('video');
        video.muted = true;
        video.preload = 'auto';
        const url = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
        video.src = url;
        const wait = (event: 'loadedmetadata' | 'seeked') => new Promise<void>((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Native WebM ' + event + ' timeout')), 10000); video.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true }); video.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Native WebM decode error ' + video.error?.code)); }, { once: true }); });
        try {
            await wait('loadedmetadata');
            if (!Number.isFinite(video.duration) || video.duration <= 0 || video.videoWidth !== 1440 || video.videoHeight !== 1000)
                throw new Error('Native WebM metadata shape');
            const canvas = document.createElement('canvas');
            canvas.width = 1440;
            canvas.height = 1000;
            const context = canvas.getContext('2d');
            if (!context)
                throw new Error('Native decoded canvas unavailable');
            const image = new Image();
            image.src = 'data:image/png;base64,' + reference;
            await image.decode();
            context.drawImage(image, 0, 0);
            const target = context.getImageData(Math.floor(bounds.x), Math.floor(bounds.y), Math.floor(bounds.width), Math.floor(bounds.height)).data;
            let contrast = 0;
            for (let i = 4; i < target.length; i += 4)
                contrast += Math.abs((target[i] ?? 0) - (target[i - 4] ?? 0));
            if (contrast < 100)
                throw new Error('Step0 fingerprint has no visible pixel content');
            const samples = [];
            for (const time of [video.duration * .2, video.duration * .55, Math.max(.001, video.duration - .04)]) {
                const ready = wait('seeked');
                video.currentTime = time;
                await ready;
                if (video.readyState < 2)
                    throw new Error('Native current frame unavailable');
                context.drawImage(video, 0, 0);
                const rgba = context.getImageData(Math.floor(bounds.x), Math.floor(bounds.y), Math.floor(bounds.width), Math.floor(bounds.height)).data;
                let difference = 0;
                for (let i = 0; i < rgba.length; i++)
                    if (i % 4 !== 3)
                        difference += Math.abs((rgba[i] ?? 0) - (target[i] ?? 0));
                samples.push({ time: video.currentTime, fingerprintMeanDifference: difference / (rgba.length * .75), decoded: true });
            }
            return { duration: video.duration, width: video.videoWidth, height: video.videoHeight, samples, nativeDecoder: 'owned Chrome HTMLVideoElement', nativeExit: null, stdout: null, stderr: null, unsupported: false };
        }
        finally {
            video.removeAttribute('src');
            video.load();
            URL.revokeObjectURL(url);
        }
    }, { encoded: video.toString('base64'), reference: reference.toString('base64'), bounds: input.fingerprint });
    const content = z.strictObject({ duration: z.number().positive(), width: z.literal(1440), height: z.literal(1000), samples: z.array(z.strictObject({ time: z.number().nonnegative(), fingerprintMeanDifference: z.number().nonnegative(), decoded: z.literal(true) })).length(3), nativeDecoder: z.literal('owned Chrome HTMLVideoElement'), nativeExit: z.null(), stdout: z.null(), stderr: z.null(), unsupported: z.literal(false) }).parse(decoded);
    ensure(content.samples.every((s, i) => i === 0 || s.time > (content.samples[i - 1]?.time ?? Infinity)), 'Decoded video chronological samples');
    ensure(content.samples.some(s => s.fingerprintMeanDifference < 20), 'Actual video visible attempt/frame fingerprint');
    return { traceMembers: entries.map(e => e.name), ...trace, video: content, presentationClaim: 'Only original CDP FramePresented events can certify presentation; native decode is content evidence', perceptualReview: 'PENDING' };
}
