import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { assertNoSymlink, verifyOwnedEvidenceDirectory } from '../../tools/qa/ownership.mjs';
import type * as Reader from '../fixtures/miniature-preview/node-reader';
class MiniatureReaderError extends Error { readonly name = 'MiniatureReaderError'; }
function requireBound(condition: boolean, code: string): asserts condition { if (!condition) throw new MiniatureReaderError(code); }
const digest = z.string().regex(/^[a-f0-9]{64}$/), fileShape = z.object({ path: z.string(), bytes: z.number().int().nonnegative(), sha256: digest });
const closureShape = z.object({ context: z.object({ runtime: z.string(), evidence: z.string(), build: z.string(), attempt: z.string(), run_id: z.string() }), modules: z.array(fileShape), chunks: z.array(fileShape.extend({ imports: z.array(z.string()), facade: z.string().nullable() })) });
const apiShape = z.object({
    parseSceneFrame: z.custom<typeof Reader.parseSceneFrame>(v => typeof v === 'function'),
    parseProductionAssetManifest: z.custom<typeof Reader.parseProductionAssetManifest>(v => typeof v === 'function'),
    bindingsFromAssetManifest: z.custom<typeof Reader.bindingsFromAssetManifest>(v => typeof v === 'function'),
    proof: z.custom<typeof Reader.proof>(v => typeof v === 'object' && v !== null),
    recipes: z.custom<typeof Reader.recipes>(v => typeof v === 'object' && v !== null),
});
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
/** The single consumer entry is accepted only from this live wrapper allocation and current build closure. */
export async function readMiniatureCodec() {
    const { STEELFLOW_E2E_RUN_DIR: runtime, STEELFLOW_E2E_BUILD_DIR: build, STEELFLOW_EVIDENCE_DIR: evidence, STEELFLOW_QA_ATTEMPT_ID: attempt, ASSET_LOADER_EVIDENCE_ROOT: assetRoot } = process.env;
    requireBound(Boolean(runtime && build && evidence && attempt && assetRoot), 'reader_owned_context');
    if (!runtime || !build || !evidence || !attempt || !assetRoot) throw new MiniatureReaderError('reader_owned_context');
    const allocation = resolve(dirname(assetRoot), '..'), runtimeBase = join(allocation, 'runtime');
    requireBound(resolve(runtime).startsWith(runtimeBase + sep) && resolve(build) === join(resolve(runtime), 'dist') && resolve(evidence).startsWith(join(allocation, 'evidence') + sep), 'reader_owned_roots');
    for (const value of [allocation, runtime, build, evidence]) assertNoSymlink(value);
    verifyOwnedEvidenceDirectory(evidence, process.env.STEELFLOW_QA_EVIDENCE_TOKEN);
    const marker = z.object({ runId: z.string(), status: z.literal('running'), finishedAt: z.null() }).parse(JSON.parse(await readFile(join(allocation, 'storage-run.json'), 'utf8')));
    requireBound(marker.runId === basename(allocation), 'reader_allocation');
    const resource = z.object({ runtime: z.string(), storage_run_id: z.string(), env: z.object({ STEELFLOW_QA_ATTEMPT_ID: z.string(), STEELFLOW_E2E_BUILD_DIR: z.string() }) }).parse(JSON.parse(await readFile(join(evidence, 'resources.json'), 'utf8')));
    requireBound(resource.runtime === runtime && resource.storage_run_id === marker.runId && resource.env.STEELFLOW_QA_ATTEMPT_ID === attempt && resource.env.STEELFLOW_E2E_BUILD_DIR === build, 'reader_attempt');
    const closure = closureShape.parse(JSON.parse(await readFile(join(evidence, 'miniature-build-closure.json'), 'utf8')));
    requireBound(closure.context.runtime === runtime && closure.context.build === build && closure.context.evidence === evidence && closure.context.attempt === attempt && closure.context.run_id === marker.runId, 'reader_stale_build');
    const entry = closure.chunks.find(c => c.path === 'node-reader.mjs');
    requireBound(entry?.facade === resolve('tests/fixtures/miniature-preview/node-reader.ts'), 'reader_fixed_entry');
    for (const file of closure.modules) { assertNoSymlink(file.path); const b = await readFile(file.path); requireBound(b.length === file.bytes && sha(b) === file.sha256, 'reader_source_changed'); }
    for (const chunk of closure.chunks) {
        const target = resolve(build, chunk.path);
        requireBound(target.startsWith(resolve(build) + sep), 'reader_chunk_scope'); assertNoSymlink(target);
        const bytes = await readFile(target); requireBound(bytes.length === chunk.bytes && sha(bytes) === chunk.sha256, 'reader_chunk_changed');
        requireBound(chunk.imports.every(name => closure.chunks.some(c => c.path === name)), 'reader_external_import');
    }
    return apiShape.parse(await import(pathToFileURL(join(build, 'node-reader.mjs')).href));
}
