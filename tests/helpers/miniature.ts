import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Browser, Page, TestInfo } from '@playwright/test';
import { expect } from '@playwright/test';
import { z } from 'zod';
import { readMiniatureCodec } from './miniatureReader';
import { assertNoSymlink, assertOwnedHealth } from '../../tools/qa/ownership.mjs';
import { artifact, startFactoryObservation } from './factory';
import { recordJson } from './operations';
import { verifyMiniatureMedia } from './miniatureMedia';
import type { FingerprintBounds } from './miniatureMedia';
import { sealMiniatureSources } from './miniatureSource';
import { miniatureOracle } from './miniatureOracle';
const finite = z.number().finite(), matrix = z.array(finite).length(16), vector = z.array(finite).length(3), digest = z.string().regex(/^[a-f0-9]{64}$/);
const artifactShape = z.strictObject({ path: z.string(), bytes: z.number().positive(), sha256: digest });
export const miniatureSample = z.strictObject({ captureId: z.string(), attemptId: z.string(), frameSha256: digest, runId: z.string(), revision: finite, confirmedSimMs: finite, bundleHash: digest, entityId: z.literal('CUT-SLAB'), lod: z.literal(0), drawSequence: z.number().int().positive(), sampledAtMs: finite, nodes: z.array(z.strictObject({ id: z.string(), matrixWorld: matrix, visible: z.boolean(), mesh: z.boolean() })).max(256), root: matrix, part: matrix, socket: matrix, effectiveVisible: z.boolean(), camera: z.strictObject({ matrixWorld: matrix, projectionMatrix: matrix }), material: z.strictObject({ id: z.string(), versionId: z.string(), attachmentId: z.string(), matrixWorld: matrix, bounds: vector }), bodyBounds: z.strictObject({ min: vector, max: vector }), viewport: z.strictObject({ width: z.literal(960), height: z.literal(600) }) });
const chromeShape = z.strictObject({ artifact: artifactShape, events: z.record(z.string(), z.number()), presentedFrameEvents: z.number(), presentationConfirmed: z.boolean() });
export const miniatureReceipt = z.strictObject({ kind: z.literal('miniature-scene-frame-v1'), captureId: z.string(), attemptId: z.string(), qualification: z.literal('pre_admission'), frame: artifactShape, world: artifactShape, glb: artifactShape, manifest: artifactShape, sourceSeal: artifactShape, samples: z.array(miniatureSample).length(3), images: z.array(artifactShape).length(3), pixels: z.strictObject({ changedPixels: z.number(), inBounds: z.number(), outside: z.number(), restoredDifference: z.number(), bounds: z.strictObject({ left: z.number(), right: z.number(), top: z.number(), bottom: z.number() }) }), video: artifactShape, trace: artifactShape, chrome: chromeShape, step0: artifactShape, step0AtMs: finite, firstActionAtMs: finite, cancelled: z.literal(false) });
export type MiniatureReceipt = z.infer<typeof miniatureReceipt>;
export type MiniatureExpected = {
    readonly captureId: string;
    readonly attemptId: string;
    readonly evidenceRoot: string;
    readonly frameSha256: string;
    readonly sourceSealSha256: string;
    readonly videoSha256: string;
    readonly admission: 'pre_admission' | 'canonical';
    readonly fingerprint: FingerprintBounds;
    readonly traceSha256: string;
    readonly step0Sha256: string;
};
export class MiniatureObservationError extends Error {
    readonly name = 'MiniatureObservationError';
    constructor(readonly code: string) { super(code); }
}
function agree(condition: boolean, code: string): asserts condition {
    if (!condition)
        throw new MiniatureObservationError(code);
}
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
async function pixelDifference(page: Page, a: Buffer, b: Buffer, bounds: {
    left: number;
    right: number;
    top: number;
    bottom: number;
}) {
    return page.evaluate(async ({ a, b, bounds }) => {
        const decode = async (encoded: string) => {
            const image = new Image();
            image.src = 'data:image/png;base64,' + encoded;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const ctx = canvas.getContext('2d');
            if (!ctx)
                throw new Error('PNG decoder');
            ctx.drawImage(image, 0, 0);
            return { width: image.width, height: image.height, bytes: ctx.getImageData(0, 0, image.width, image.height).data };
        };
        const x = await decode(a), y = await decode(b);
        if (x.width !== 960 || x.height !== 600 || y.width !== 960 || y.height !== 600)
            throw new Error('Canvas dimensions');
        let changedPixels = 0, inBounds = 0, outside = 0;
        for (let i = 0; i < x.bytes.length; i += 4) {
            const delta = Math.abs((x.bytes[i] ?? 0) - (y.bytes[i] ?? 0)) + Math.abs((x.bytes[i + 1] ?? 0) - (y.bytes[i + 1] ?? 0)) + Math.abs((x.bytes[i + 2] ?? 0) - (y.bytes[i + 2] ?? 0));
            if (delta <= 30)
                continue;
            changedPixels++;
            const px = (i / 4) % 960, py = Math.floor(i / 4 / 960);
            if (px >= bounds.left - 2 && px <= bounds.right + 2 && py >= bounds.top - 2 && py <= bounds.bottom + 2)
                inBounds++;
            else
                outside++;
        }
        return { changedPixels, inBounds, outside };
    }, { a: a.toString('base64'), b: b.toString('base64'), bounds });
}
function close(actual: readonly number[], expected: readonly number[], code: string) { agree(actual.length === expected.length && actual.every((n, i) => Math.abs(n - (expected[i] ?? Infinity)) <= 1e-5), code); }
export async function validateMiniatureReceipt(input: unknown, expected: MiniatureExpected, page: Page) {
    const { parseSceneFrame, parseProductionAssetManifest, bindingsFromAssetManifest, proof, recipes } = await readMiniatureCodec();
    const receipt = miniatureReceipt.parse(input);
    agree(expected.admission === 'pre_admission', 'canonical_receipt_refuses_fixture');
    agree(receipt.captureId === expected.captureId && receipt.attemptId === expected.attemptId, 'recording_identity');
    agree(receipt.frame.sha256 === expected.frameSha256, 'frame_bytes');
    agree(receipt.sourceSeal.sha256 === expected.sourceSealSha256, 'source_seal');
    agree(receipt.video.sha256 === expected.videoSha256, 'replayed_video');
    agree(receipt.trace.sha256 === expected.traceSha256 && receipt.step0.sha256 === expected.step0Sha256, 'mixed_trace_or_step0');
    for (const item of [receipt.frame, receipt.world, receipt.glb, receipt.manifest, receipt.sourceSeal, ...receipt.images, receipt.video, receipt.trace, receipt.chrome.artifact, receipt.step0]) {
        agree(resolve(item.path).startsWith(resolve(expected.evidenceRoot) + sep), 'artifact_scope');
        assertNoSymlink(item.path);
        const actual = await artifact(item.path);
        agree(actual.sha256 === item.sha256 && actual.bytes === item.bytes, 'artifact_changed');
    }
    for (const [item, signature] of [[receipt.video, '1a45dfa3'], [receipt.trace, '504b0304'], [receipt.step0, '89504e470d0a1a0a'], ...receipt.images.map(i => [i, '89504e470d0a1a0a'] satisfies [
            typeof i,
            string
        ])] satisfies [
        z.infer<typeof artifactShape>,
        string
    ][]) {
        agree((await readFile(item.path)).subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex')), 'media_signature');
    }
    const frame = parseSceneFrame(await readFile(receipt.frame.path)), world = JSON.parse(await readFile(receipt.world.path, 'utf8'));
    agree(isDeepStrictEqual(frame.world, world), 'mixed_world');
    agree(frame.qualification.mode === 'pre_admission' && frame.world.run.profile === 'v3_contract_test', 'fixture_qualification');
    const manifestRaw = await readFile(receipt.manifest.path, 'utf8'), glb = await readFile(receipt.glb.path);
    agree(sha(manifestRaw) === proof.source_files['public/assets/steelworks/manifest.json'] && sha(glb) === proof.source_files['public/assets/steelworks/shear-lod0.glb'], 'source_or_glb');
    const manifest = parseProductionAssetManifest(manifestRaw), asset = manifest.assets.find(a => a.id === proof.asset_id);
    agree(asset !== undefined, 'asset');
    const selection: Record<string, string> = {};
    for (const socket of asset.sockets) {
        const family = socket.forms[0];
        agree(family !== undefined, 'source_socket_family');
        selection[socket.id] = family;
    }
    agree(isDeepStrictEqual(bindingsFromAssetManifest(manifest, [{ owner_id: 'CUT-SLAB', asset_id: proof.asset_id, socket_families: selection }])[0], frame.asset_bindings[0]?.binding), 'server_binding_source');
    const oracle = miniatureOracle(frame, glb, manifestRaw, { parseProductionAssetManifest, recipes }), authority = frame.authorizations[0];
    agree(authority !== undefined, 'authority');
    let previous = 0;
    for (const [index, sample] of receipt.samples.entries()) {
        agree(sample.captureId === expected.captureId && sample.attemptId === expected.attemptId && sample.frameSha256 === expected.frameSha256, 'mixed_sample');
        agree(sample.runId === frame.world.run.id && sample.revision === frame.world.run.revision && sample.confirmedSimMs === frame.world.run.elapsed_ms && sample.bundleHash === frame.world.run.bundle_hash, 'mixed_revision_or_time');
        agree(sample.drawSequence > previous, 'sample_order');
        previous = sample.drawSequence;
        agree(sample.effectiveVisible === (index !== 1), 'metadata_only_visibility');
        agree(sample.nodes.every(n => n.visible === (index !== 1)), 'ancestor_visibility');
        agree(sample.nodes.length === oracle.nodes.length, 'missing_node');
        for (const expectedNode of oracle.nodes) {
            const node = sample.nodes.find(n => n.id === expectedNode.id);
            agree(node !== undefined, 'missing_node');
            close(node.matrixWorld, expectedNode.matrixWorld, 'forged_node_matrix');
        }
        close(sample.root, oracle.root, 'forged_root');
        close(sample.part, oracle.part, 'forged_part');
        close(sample.socket, oracle.socket, 'forged_socket');
        close(sample.material.matrixWorld, oracle.material, 'forged_material');
        close(sample.bodyBounds.min, oracle.bodyBounds.min, 'forged_body_bounds');
        close(sample.bodyBounds.max, oracle.bodyBounds.max, 'forged_body_bounds');
        const dimensions = authority.material.dimensions;
        agree(dimensions.length_mm !== null && dimensions.thickness_mm !== null && dimensions.width_mm !== null, 'material_dimensions');
        close(sample.material.bounds, [dimensions.length_mm / 1000, dimensions.thickness_mm / 1000, dimensions.width_mm / 1000], 'forged_material_bounds');
        close(sample.camera.matrixWorld, oracle.camera.matrixWorld, 'forged_camera');
        close(sample.camera.projectionMatrix, oracle.camera.projectionMatrix, 'forged_projection');
        agree(sample.material.id === authority.material.material_id && sample.material.versionId === authority.material.material_version_id && sample.material.attachmentId === authority.attachment_id, 'mixed_material_attachment');
    }
    const images = await Promise.all(receipt.images.map(i => readFile(i.path))), positive = images[0], hidden = images[1], restored = images[2];
    agree(positive !== undefined && hidden !== undefined && restored !== undefined, 'images');
    const delta = await pixelDifference(page, positive, hidden, oracle.projected), restore = await pixelDifference(page, positive, restored, oracle.projected);
    agree(delta.changedPixels > 500 && delta.inBounds > 500 && delta.outside === 0 && restore.changedPixels === 0, 'target_pixels');
    agree(JSON.stringify(receipt.pixels) === JSON.stringify({ ...delta, restoredDifference: restore.changedPixels, bounds: oracle.projected }), 'pixel_summary');
    agree(receipt.step0AtMs <= receipt.firstActionAtMs, 'step0_order');
    const chrome = z.object({ traceEvents: z.array(z.object({ name: z.string() }).passthrough()) }).parse(JSON.parse(await readFile(receipt.chrome.artifact.path, 'utf8'))), counts: Record<string, number> = {};
    for (const event of chrome.traceEvents)
        counts[event.name] = (counts[event.name] ?? 0) + 1;
    agree(JSON.stringify(Object.entries(counts).sort()) === JSON.stringify(Object.entries(receipt.chrome.events).sort()), 'chrome_summary');
    agree(receipt.chrome.presentedFrameEvents === (counts.FramePresented ?? 0) && receipt.chrome.presentationConfirmed === ((counts.FramePresented ?? 0) > 0), 'presentation_claim');
    await verifyMiniatureMedia(page, { video: receipt.video.path, trace: receipt.trace.path, step0: receipt.step0.path, captureId: expected.captureId, frameSha256: expected.frameSha256, fingerprint: expected.fingerprint, attemptId: expected.attemptId, samples: receipt.samples, parseSample: miniatureSample.parse, authority: {runId:frame.world.run.id,revision:frame.world.run.revision,confirmedSimMs:frame.world.run.elapsed_ms,bundleHash:frame.world.run.bundle_hash} });
    return receipt;
}
export async function captureMiniature(browser: Browser, baseURL: string, testInfo: TestInfo, label: string, verifierPage: Page) {
    const codec = await readMiniatureCodec(), { parseSceneFrame } = codec;
    const captureId = randomUUID(), recording = await startFactoryObservation(browser, baseURL, testInfo, `${label}-`), page = recording.page, prefix = (name: string) => `${label}-${name}`, network: Promise<{
        url: string;
        bytes: Buffer;
    }>[] = [];
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.pathname === '/assets/steelworks/shear-lod0.glb' || url.pathname === '/api/v1/scene-frame')
            network.push(response.body().then(bytes => ({ url: url.pathname, bytes })));
    });
    let finished = false;
    try {
        const before = await sealMiniatureSources(testInfo, prefix('before'));
        const frameResponse = await page.request.get('/api/v1/scene-frame'), worldResponse = await page.request.get('/api/v1/world');
        agree(frameResponse.ok() && worldResponse.ok(), 'http_frame_world');
        const frameBytes = await frameResponse.body(), worldBytes = await worldResponse.body(), frame = parseSceneFrame(frameBytes);
        agree(frameResponse.headers()['x-preview-proof'] === sha(await readFile('tests/fixtures/miniature-preview/scene-proof.json')), 'server_capability');
        assertOwnedHealth(await (await page.request.get('/health')).json(), recording.identity);
        const framePath = testInfo.outputPath(prefix('frame.json')), worldPath = testInfo.outputPath(prefix('world.json'));
        await writeFile(framePath, frameBytes);
        await writeFile(worldPath, worldBytes);
        await page.goto(`/tests/fixtures/miniature-preview/index.html?capture=${captureId}&qa-attempt=${recording.identity.attempt_id}`);
        await expect(page.locator('#status')).toHaveText('실제 모델 표시');
        const canvas = page.locator('canvas');
        await expect(canvas).toHaveAttribute('data-draw-sequence', '1');
        const loaded = await Promise.all(network), networkGlb = loaded.find(r => r.url.endsWith('.glb')), networkFrame = loaded.find(r => r.url === '/api/v1/scene-frame');
        agree(networkGlb !== undefined && networkFrame !== undefined, 'actual_network_bytes');
        agree(networkFrame.bytes.equals(frameBytes), 'browser_frame_bytes');
        const glbPath = testInfo.outputPath(prefix('network.glb')), manifestPath = testInfo.outputPath(prefix('manifest.json'));
        await writeFile(glbPath, networkGlb.bytes);
        await writeFile(manifestPath, await readFile('public/assets/steelworks/manifest.json'));
        const samples: z.infer<typeof miniatureSample>[] = [], images: z.infer<typeof artifactShape>[] = [];
        const sample = async (index: number) => { samples.push(miniatureSample.parse(JSON.parse(await canvas.getAttribute('data-miniature-sample') ?? 'null'))); const path = testInfo.outputPath(prefix(`sample-${index}.png`)); await canvas.screenshot({ path }); images.push(await artifact(path)); };
        const step0Path = testInfo.outputPath(prefix('step-0.png'));
        await page.screenshot({ path: step0Path, fullPage: true });
        const fingerprint = z.strictObject({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).parse(await page.locator('#fingerprint').boundingBox());
        const step0AtMs = Date.now();
        await sample(0);
        const firstActionAtMs = Date.now();
        await page.locator('#target-toggle').click();
        await expect(canvas).toHaveAttribute('data-draw-sequence', '2');
        await sample(1);
        await page.locator('#target-toggle').click();
        await expect(canvas).toHaveAttribute('data-draw-sequence', '3');
        await sample(2);
        const after = await sealMiniatureSources(testInfo, prefix('after'));
        agree(before.content === after.content, 'source_changed_during_capture');
        const oracle = miniatureOracle(frame, networkGlb.bytes, await readFile(manifestPath, 'utf8'), codec), buffers = await Promise.all(images.map(i => readFile(i.path))), a = buffers[0], b = buffers[1], c = buffers[2];
        agree(a !== undefined && b !== undefined && c !== undefined, 'images');
        const delta = await pixelDifference(verifierPage, a, b, oracle.projected), restored = await pixelDifference(verifierPage, a, c, oracle.projected);
        await recordJson(testInfo, prefix('independent-oracle'), oracle);
        const media = await recording.finish();
        finished = true;
        const receipt: MiniatureReceipt = { kind: 'miniature-scene-frame-v1', captureId, attemptId: recording.identity.attempt_id, qualification: 'pre_admission', frame: await artifact(framePath), world: await artifact(worldPath), glb: await artifact(glbPath), manifest: await artifact(manifestPath), sourceSeal: after.artifact, samples, images, pixels: { ...delta, restoredDifference: restored.changedPixels, bounds: oracle.projected }, video: media.video, trace: media.trace, chrome: media.chrome, step0: await artifact(step0Path), step0AtMs, firstActionAtMs, cancelled: false };
        const expected: MiniatureExpected = { captureId, attemptId: recording.identity.attempt_id, evidenceRoot: testInfo.outputDir, frameSha256: sha(frameBytes), sourceSealSha256: after.artifact.sha256, videoSha256: media.video.sha256, admission: 'pre_admission', fingerprint, traceSha256: media.trace.sha256, step0Sha256: receipt.step0.sha256 };
        const content = await verifyMiniatureMedia(verifierPage, { video: receipt.video.path, trace: receipt.trace.path, step0: receipt.step0.path, captureId, frameSha256: expected.frameSha256, fingerprint, attemptId: recording.identity.attempt_id, samples, parseSample: miniatureSample.parse, authority: {runId:frame.world.run.id,revision:frame.world.run.revision,confirmedSimMs:frame.world.run.elapsed_ms,bundleHash:frame.world.run.bundle_hash} });
        await recordJson(testInfo, prefix('media-content'), content);
        await recordJson(testInfo, prefix('receipt'), receipt);
        await recordJson(testInfo, prefix('expected-recording'), expected);
        await recordJson(testInfo, prefix('visual-review'), { status: 'PENDING', reason: 'Independent pixel/video and geometry review is required', rows: ['target readability', 'part/socket contact', 'material silhouette'] });
        return { receipt, expected };
    }
    finally {
        if (!finished)
            await recording.finish();
    }
}
