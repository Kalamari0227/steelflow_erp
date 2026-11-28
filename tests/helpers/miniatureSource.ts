import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { TestInfo } from '@playwright/test';
import { z } from 'zod';
import { artifact } from './factory';
import { recordJson } from './operations';
import { readMiniatureCodec } from './miniatureReader';
class MiniatureSourceError extends Error {
    readonly name = 'MiniatureSourceError';
}
function agree(condition: boolean, code: string): asserts condition { if (!condition)
    throw new MiniatureSourceError(code); }
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const closureShape = z.object({ modules: z.array(z.object({ path: z.string(), bytes: z.number(), sha256: digest })), chunks: z.array(z.object({ path: z.string(), bytes: z.number(), sha256: digest })).optional(), pid: z.number().optional() });
export async function sealMiniatureSources(testInfo: TestInfo, stage: string) {
    const { proof } = await readMiniatureCodec();
    const evidence = process.env.STEELFLOW_EVIDENCE_DIR, build = process.env.STEELFLOW_E2E_BUILD_DIR;
    agree(Boolean(evidence && build), 'owned_source_context');
    if (!evidence || !build)
        throw new MiniatureSourceError('owned_source_context');
    const frontend = closureShape.parse(JSON.parse(await readFile(join(evidence, 'miniature-build-closure.json'), 'utf8'))), backend = closureShape.parse(JSON.parse(await readFile(join(evidence, 'miniature-backend-imports.json'), 'utf8')));
    const files = [...frontend.modules, ...backend.modules, ...(frontend.chunks ?? []).map(c => ({ ...c, path: join(build, c.path) })), ...Object.entries(proof.source_files).map(([path, sha256]) => ({ path: resolve(path), sha256, bytes: 0 }))];
    for (const name of ['bundle.json', 'domain.json', 'collections.json', 'reader.json', 'schema.json', 'layout.json', 'index.html', 'vite.config.mts']) {
        const file = resolve('tests/fixtures/miniature-preview', name), bytes = await readFile(file);
        files.push({ path: file, bytes: bytes.length, sha256: sha(bytes) });
    }
    const rows = [];
    for (const file of files) {
        const bytes = await readFile(file.path);
        agree(sha(bytes) === file.sha256, 'source_import_changed');
        rows.push({ path: file.path, bytes: bytes.length, sha256: sha(bytes) });
    }
    const path = await recordJson(testInfo, 'source-seal-' + stage, { frontend, backend, files: rows });
    return { artifact: await artifact(path), content: JSON.stringify({ frontend, backend, files: rows }) };
}
