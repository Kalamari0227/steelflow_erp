import { defineConfig, mergeConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { resolve, basename, dirname } from 'node:path';
import base from '../../../vite.config';
const runtime = process.env.STEELFLOW_E2E_RUN_DIR, evidence = process.env.STEELFLOW_EVIDENCE_DIR;
if (process.env.STEELFLOW_QA_PROFILE !== 'miniature-preview' || !runtime || !evidence)
    throw new Error('Use the owned miniature-preview runner');
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const storyboardFrame = readFileSync(resolve('tests/fixtures/miniature-preview/storyboard-frame.json'));
const storyboardSources = ['src/operations/scene/MiniatureComposition.tsx', 'src/operations/scene/miniatureCompositionMath.ts', 'tests/fixtures/miniature-preview/storyboard.tsx', 'tests/fixtures/miniature-preview/storyboard-entry.ts', 'tests/fixtures/miniature-preview/storyboard.html', 'tests/fixtures/miniature-preview/storyboard.css', 'tests/fixtures/miniature-preview/storyboard-proof.json', 'tests/fixtures/hot-rolling/material.tsx'].map(path => ({ path, sha256: sha(readFileSync(resolve(path))) }));
export default mergeConfig(base, defineConfig({ cacheDir: resolve(runtime, 'miniature-vite-cache'),
    define: { __STORYBOARD_FRAME_SHA__: JSON.stringify(sha(storyboardFrame)), __STORYBOARD_SOURCE_SHA__: JSON.stringify(sha(JSON.stringify(storyboardSources))) },
    plugins: [{ name: 'static-storyboard-frame', configurePreviewServer(server) {
        server.middlewares.use('/miniature/storyboard-frame', (request, response) => {
            if (request.url !== '/' || request.method !== 'GET') { response.statusCode = 400; response.end('Fixed read-only storyboard frame'); return; }
            response.setHeader('Content-Type', 'application/json'); response.setHeader('Cache-Control', 'no-store'); response.end(storyboardFrame);
        });
    } }, { name: 'miniature-actual-import-closure', generateBundle(_options, bundle) {
                const modules = new Map<string, {
                    path: string;
                    bytes: number;
                    sha256: string;
                }>(), chunks: {
                    path: string;
                    bytes: number;
                    sha256: string;
                    imports: string[];
                    facade: string | null;
                }[] = [];
                for (const output of Object.values(bundle)) {
                    if (output.type !== 'chunk')
                        continue;
                    chunks.push({ path: output.fileName, bytes: Buffer.byteLength(output.code), sha256: sha(output.code), imports: [...output.imports, ...output.dynamicImports], facade: output.facadeModuleId });
                    for (const id of Object.keys(output.modules)) {
                        const file = id.split('?')[0];
                        if (!file || file.startsWith('\0') || !existsSync(file) || !statSync(file).isFile())
                            continue;
                        const bytes = readFileSync(file);
                        modules.set(file, { path: file, bytes: bytes.length, sha256: sha(bytes) });
                    }
                }
                writeFileSync(resolve(evidence, 'miniature-build-closure.json'), JSON.stringify({ context: { runtime: resolve(runtime), evidence: resolve(evidence), attempt: process.env.STEELFLOW_QA_ATTEMPT_ID, build: resolve(_options.dir ?? resolve(runtime, 'dist')), run_id: basename(resolve(dirname(process.env.ASSET_LOADER_EVIDENCE_ROOT ?? ''), '..')) }, modules: [...modules.values()], chunks }, null, 2));
            } }], build: { rollupOptions: { preserveEntrySignatures: 'strict', input: { page: resolve('tests/fixtures/miniature-preview/index.html'), storyboard: resolve('tests/fixtures/miniature-preview/storyboard.html'), 'cast-inspection': resolve('tests/fixtures/miniature-preview/cast-inspection.html'), carbon: resolve('tests/fixtures/miniature-preview/carbon.html'), 'alloy-candidate': resolve('tests/fixtures/miniature-preview/alloy-candidate/index.html'), 'node-reader': resolve('tests/fixtures/miniature-preview/node-reader.ts') }, output: { entryFileNames: chunk => chunk.name === 'node-reader' ? 'node-reader.mjs' : 'assets/[name]-[hash].js' } } } }));
