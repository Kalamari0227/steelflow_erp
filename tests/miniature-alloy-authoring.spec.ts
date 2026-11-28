import { createHash } from 'node:crypto';
import { readNativeObservation, assertNativeInspection } from './helpers/alloyNativeEvidence';
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import { z } from 'zod';
import { validateAlloyBindings } from '../assets/source/stainless/task10/bindings';
import { assertOwnedMutation, readQaIdentity } from './helpers/qaIdentity';
import { assertSectionInspection } from './helpers/alloySectionEvidence';
import { recordAlloyInspection, assertAuthoredInspection } from './helpers/alloyInspectionMedia';
import { legacyManifestSchema } from './fixtures/miniature-preview/alloy-candidate/authored-motion';
import type { CandidateAsset, CandidateInspection } from './fixtures/miniature-preview/alloy-candidate/viewer';

// Capture owner only: STEELFLOW_QA_PROFILE=miniature-preview node scripts/storage.mjs run --category manual -- node tools/qa/run.mjs browser --spec tests/miniature-alloy-authoring.spec.ts --grep 'task10_candidate_(visual_inspection|missing_reentry_vaf_negative)' --evidence task10-authoring
// Task8 owns adding tests/fixtures/miniature-preview/alloy-candidate/index.html to the shared Vite input.
// No service, exporter, browser launcher, synthetic clock, or operational scene is created here.
test.use({ trace: 'off', video: 'off', screenshot: 'only-on-failure' });
const deliveryPath = 'public/assets/steelworks/task10-alloy/delivery.json';
const entry = '/tests/fixtures/miniature-preview/alloy-candidate/index.html';
const maxEvidenceBytes = 64 * 1024 * 1024, maxReportBytes = 8 * 1024 * 1024, maxGlbBytes = 16 * 1024 * 1024;
const finite = z.number().finite(), vector = z.tuple([finite, finite, finite]);
const refSchema = z.object({ path: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) });
function ensure(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

async function artifact(path: string) {
  ensure(/^(assets\/source\/|public\/assets\/|tests\/|shared\/|backend\/app\/data\/)[a-zA-Z0-9_./-]+$/.test(path) && !path.includes('..'), `unsafe identity path: ${path}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { path, sha256: hash.digest('hex'), bytes: (await stat(path)).size };
}

async function delivery() {
  ensure((await stat(deliveryPath)).size <= 8 * 1024 * 1024, 'delivery byte budget');
  const bytes = await readFile(deliveryPath);
  const raw = z.object({ authority: z.literal('candidate_source_only'), operational_acceptance: z.literal(false), source_recipe: refSchema, assets: z.array(z.unknown()).length(60) }).parse(JSON.parse(bytes.toString('utf8')));
  const authored = z.array(z.object({ owner: z.string(), cutaway: z.object({ roof_node_ids: z.array(z.string()), interior_node_ids: z.array(z.string()) }).optional() })).parse(raw.assets);
  const assets = validateAlloyBindings(raw.assets).map(a => ({ ...a, cutaway: authored.find(row => row.owner === a.owner)?.cutaway }));
  const recipe = await artifact(raw.source_recipe.path);
  ensure(recipe.sha256 === raw.source_recipe.sha256, 'recipe identity mismatch');
  const legacyBytes = await readFile('public/assets/steelworks/stainless/manifest.json');
  const legacy = { manifest: legacyManifestSchema.parse(JSON.parse(legacyBytes.toString('utf8'))), sha256: sha(legacyBytes) };
  return { assets, legacy, identity: { path: deliveryPath, sha256: sha(bytes), bytes: bytes.length }, recipe };
}

// Independent GLB-byte oracle: decode POSITION floats, not GLTFLoader results or
// delivery triangle totals. Bounds use transformed local POSITION AABBs, matching
// Box3.setFromObject's conservative geometry convention rather than contact bounds.
const glbSchema = z.object({ scene: z.number().int().optional(), scenes: z.array(z.object({ nodes: z.array(z.number().int()) })),
  nodes: z.array(z.object({ name: z.string().optional(), extras: z.object({ semantic_id: z.string().optional() }).optional(), children: z.array(z.number().int()).optional(), mesh: z.number().int().optional(), matrix: z.array(finite).length(16).optional(), translation: vector.optional(), rotation: z.tuple([finite, finite, finite, finite]).optional(), scale: vector.optional() })).max(2048),
  meshes: z.array(z.object({ primitives: z.array(z.object({ mode: z.number().int().optional(), indices: z.number().int().optional(), attributes: z.object({ POSITION: z.number().int() }) })) })),
  accessors: z.array(z.object({ bufferView: z.number().int(), byteOffset: z.number().int().optional(), componentType: z.number().int(), count: z.number().int().positive(), type: z.string(), sparse: z.unknown().optional() })),
  bufferViews: z.array(z.object({ buffer: z.literal(0), byteOffset: z.number().int().optional(), byteLength: z.number().int(), byteStride: z.number().int().optional() })),
});
async function rawGeometry(ref: z.infer<typeof refSchema>) {
  ensure((await stat(ref.path)).size <= maxGlbBytes, 'GLB byte budget');
  let bytes: Buffer | null = await readFile(ref.path);
  try {
    ensure(sha(bytes) === ref.sha256, `GLB source identity mismatch: ${ref.path}`);
    ensure(bytes.length >= 28 && bytes.readUInt32LE(0) === 0x46546c67 && bytes.readUInt32LE(4) === 2 && bytes.readUInt32LE(8) === bytes.length && bytes.readUInt32LE(16) === 0x4e4f534a, 'GLB v2 header');
    const jsonLength = bytes.readUInt32LE(12), binaryHeader = 20 + jsonLength;
    ensure(binaryHeader + 8 <= bytes.length && bytes.readUInt32LE(binaryHeader + 4) === 0x004e4942, 'embedded BIN chunk required');
    const doc = glbSchema.parse(JSON.parse(bytes.subarray(20, binaryHeader).toString('utf8'))), binStart = binaryHeader + 8;
    const box = new Box3(), nodes: { id: string; matrix: number[]; matrixWorld: number[]; bounds: { min: number[]; max: number[] } | null }[] = [];
    const visited = new Set<number>(); let meshCount = 0, triangles = 0;
    function visit(index: number, parent: Matrix4) {
      ensure(!visited.has(index), 'cyclic or multiply referenced scene node'); visited.add(index);
      const node = doc.nodes[index]; ensure(node, `missing GLB node ${index}`);
      const local = node.matrix ? new Matrix4().fromArray(node.matrix) : new Matrix4().compose(new Vector3(...(node.translation ?? [0, 0, 0])), new Quaternion(...(node.rotation ?? [0, 0, 0, 1])), new Vector3(...(node.scale ?? [1, 1, 1])));
      const world = new Matrix4().multiplyMatrices(parent, local);
      const nodeBox = new Box3();
      if (node.mesh !== undefined) {
        const mesh = doc.meshes[node.mesh]; ensure(mesh, 'missing GLB mesh');
        for (const primitive of mesh.primitives) {
          ensure((primitive.mode ?? 4) === 4, 'only static triangle primitives inspected');
          const position = doc.accessors[primitive.attributes.POSITION];
          ensure(position && position.type === 'VEC3' && position.componentType === 5126 && position.sparse === undefined, 'only dense float POSITION inspected');
          const view = doc.bufferViews[position.bufferView]; ensure(view, 'missing POSITION buffer view');
          const stride = view.byteStride ?? 12, start = binStart + (view.byteOffset ?? 0) + (position.byteOffset ?? 0);
          ensure(stride >= 12 && start + (position.count - 1) * stride + 12 <= binStart + (view.byteOffset ?? 0) + view.byteLength && start + (position.count - 1) * stride + 12 <= bytesLength, 'POSITION buffer extent');
          const localBox = new Box3(), vertex = new Vector3();
          for (let i = 0; i < position.count; i++) {
            const offset = start + i * stride;
            vertex.set(data.readFloatLE(offset), data.readFloatLE(offset + 4), data.readFloatLE(offset + 8));
            ensure(vertex.toArray().every(Number.isFinite), 'nonfinite POSITION'); localBox.expandByPoint(vertex);
          }
          nodeBox.union(localBox.applyMatrix4(world)); meshCount++;
          const count = primitive.indices === undefined ? position.count : doc.accessors[primitive.indices]?.count;
          ensure(count !== undefined && count % 3 === 0, 'triangle index count'); triangles += count / 3;
        }
      }
      box.union(nodeBox);
      nodes.push({ id: node.extras?.semantic_id ?? node.name ?? '', matrix: local.toArray(), matrixWorld: world.toArray(), bounds: nodeBox.isEmpty() ? null : { min: nodeBox.min.toArray(), max: nodeBox.max.toArray() } });
      for (const child of node.children ?? []) visit(child, world);
    }
    // Keep one buffer for this traversal; it is released before the next LOD.
    const data = bytes, bytesLength = data.length;
    const scene = doc.scenes[doc.scene ?? 0]; ensure(scene, 'default GLB scene');
    for (const root of scene.nodes) visit(root, new Matrix4());
    ensure(meshCount > 0 && triangles <= 500_000 && !box.isEmpty(), 'bounded nonempty geometry');
    return { meshCount, triangles, nodes, bounds: { min: box.min.toArray(), max: box.max.toArray() }, boundsMethod: 'decoded_POSITION_local_AABB_transformed_by_source_node_matrices' };
  } finally { bytes = null; }
}

async function openInspector(page: Page, info: TestInfo) {
  ensure(process.env.STEELFLOW_QA_MANAGED === '1' && process.env.STEELFLOW_QA_PROFILE === 'miniature-preview', 'owned miniature-preview runner required');
  ensure(info.project.use.channel === 'chrome', 'owned Chrome channel required');
  const identity = await readQaIdentity();
  await assertOwnedMutation(page.request, identity.web_origin);
  const session = await page.context().newCDPSession(page);
  let chrome;
  try { chrome = await session.send('Browser.getVersion'); } finally { await session.detach(); }
  await page.goto(`${identity.web_origin}${entry}?qa-attempt=${identity.attempt_id}`);
  await expect(page.locator('#status')).toHaveText('검사기 준비 완료');
  await page.evaluate(input => window.alloyCandidate.setMaterialSources(input), await readNativeObservation());
  return { identity, chrome };
}

async function capture(page: Page, asset: CandidateAsset) {
  return page.evaluate(async value => window.alloyCandidate.inspectVariant(value), asset);
}
function differences(actual: readonly number[], expected: readonly number[]) {
  ensure(actual.length === expected.length && actual.every(Number.isFinite), 'finite vector/matrix shape');
  return Math.max(0, ...actual.map((n, i) => Math.abs(n - (expected[i] ?? Infinity))));
}
async function save(info: TestInfo, name: string, result: CandidateInspection, remainingBytes = maxEvidenceBytes) {
  return recordAlloyInspection(info, name, result, remainingBytes);
}

test('task10_candidate_visual_inspection', async ({ page }, info) => {
  test.setTimeout(300_000);
  const d = await delivery(), receipt = await openInspector(page, info);
  const rows = [], failures: string[] = []; let evidenceBytes = 0;
  const sources = await Promise.all(['tests/fixtures/miniature-preview/alloy-candidate/index.html', 'tests/fixtures/miniature-preview/alloy-candidate/viewer.ts', 'tests/miniature-alloy-authoring.spec.ts', 'assets/source/stainless/task10/bindings.ts', 'tests/fixtures/miniature-preview/alloy-candidate/authored-motion.ts', 'tests/helpers/alloyInspectionMedia.ts'].map(artifact));
  try {
    for (const asset of d.assets) {
      const source = await artifact(asset.source.path); ensure(source.sha256 === asset.source.sha256, `Blend identity: ${asset.owner}`);
      const result = await capture(page, asset);
      ensure(result.owner === asset.owner && result.variant === asset.variant && result.source.sha256 === asset.source.sha256, 'captured candidate identity');
      const media = await save(info, asset.owner, result, maxEvidenceBytes - maxReportBytes - evidenceBytes); evidenceBytes += media.bytesWritten;
      assertAuthoredInspection(result, d.legacy.manifest.assets.find(a => a.placement_ids.includes('equipment:' + asset.owner)), d.legacy.sha256);
      assertSectionInspection(asset, result);
      const comparisons = [];
      assertNativeInspection(asset, result);
      for (const lod of result.lods) {
        const expectedLod = asset.lods.find(l => l.level === lod.level); ensure(expectedLod, 'unexpected LOD');
        const raw = await rawGeometry(expectedLod);
        const boundsDeltaM = Math.max(differences(lod.bounds.min, raw.bounds.min), differences(lod.bounds.max, raw.bounds.max));
        const matrixDeltas = raw.nodes.map(node => {
          const matches = lod.nodes.filter(n => n.id === node.id);
          const actualBounds = matches[0]?.bounds;
          return { id: node.id, matches: matches.length, local: matches.length === 1 ? differences(matches[0]?.matrix ?? [], node.matrix) : null, world: matches.length === 1 ? differences(matches[0]?.matrixWorld ?? [], node.matrixWorld) : null,
            boundsDeltaM: node.bounds && actualBounds ? Math.max(differences(actualBounds.min, node.bounds.min), differences(actualBounds.max, node.bounds.max)) : null,
            meshBoundsMatch: node.bounds === null || (actualBounds !== null && actualBounds !== undefined && Math.max(differences(actualBounds.min, node.bounds.min), differences(actualBounds.max, node.bounds.max)) < .0001) };
        });
        const checks = { identity: lod.sha256 === expectedLod.sha256 && lod.path === expectedLod.path, meshCount: lod.meshCount === raw.meshCount, triangleCount: lod.triangles === raw.triangles && lod.triangles === expectedLod.triangles, bounds: boundsDeltaM < .0001,
          matrices: matrixDeltas.every(n => n.matches === 1 && n.local !== null && n.local < .00001 && n.world !== null && n.world < .00001),
          meshBounds: matrixDeltas.every(n => n.meshBoundsMatch),
          nodeIds: lod.missingNodeIds.length === 0, pixels: lod.views.map(v => v.direction).join(',') === 'front,side,rear' && lod.views.every(v => v.changedPixels >= 100),
          parts: lod.parts.every(p => p.matchedNodes.length === 1), supportNode: lod.support.matchedNodes === 1 };
        for (const [check, passed] of Object.entries(checks)) if (!passed) failures.push(`${asset.owner}/LOD${lod.level}/${check}`);
        comparisons.push({ level: lod.level, checks, sourceMeshCount: raw.meshCount, sourceTriangles: raw.triangles, sourceBounds: raw.bounds, boundsMethod: raw.boundsMethod, boundsDeltaM, matrixDeltas });
      }
      const counts = result.lods.map(l => l.triangles);
      if (!((counts[0] ?? 0) > (counts[1] ?? Infinity) && (counts[1] ?? 0) > (counts[2] ?? Infinity))) failures.push(`${asset.owner}/LOD triangle reduction`);
      rows.push({ owner: asset.owner, variant: asset.variant, source, media, comparisons, lodDifferences: result.lods.map(l => ({ level: l.level, meshCount: l.meshCount, triangles: l.triangles, bounds: l.bounds, views: l.views.map(v => ({ direction: v.direction, imageSha256: v.imageSha256, changedFromLod0Pixels: v.changedFromLod0Pixels })) })) });
    }
  } finally {
    const report = JSON.stringify({ schemaVersion: 1, scope: 'actual_static_candidate_authoring', operationalAcceptance: false, fullCycleObserved: false, materialContactObserved: false, visualApproval: 'pending_independent_review', receipt, delivery: d.identity, recipe: d.recipe, sources, expectedVariants: 60, observedVariants: rows.length, expectedStaticViews: 540, authoredClipSheets: rows.reduce((n, row) => n + row.media.authoredClips.length, 0), authoredPoseViews: rows.reduce((n, row) => n + row.media.authoredClips.length * 15, 0), observedStaticViews: rows.reduce((sum, row) => sum + row.lodDifferences.reduce((n, lod) => n + lod.views.length, 0), 0), evidenceBytes, evidenceBudgetBytes: maxEvidenceBytes, rows, failures });
    ensure(Buffer.byteLength(report) <= maxReportBytes, 'bounded summary evidence');
    await writeFile(info.outputPath('authoring-inspection.json'), report);
    await page.evaluate(() => window.alloyCandidate.dispose());
  }
  expect(rows).toHaveLength(60); expect(failures).toEqual([]);
});

test('task10_candidate_missing_reentry_vaf_negative', async ({ page }, info) => {
  test.setTimeout(90_000);
  const d = await delivery();
  const cases = [
    { name: 'missing_sheet_reentry', rows: d.assets.filter(a => a.owner !== 'TI-SHEET-06'), reason: /missing alloy binding/ },
    { name: 'coil_on_plate_support', rows: d.assets.map(a => a.owner === 'TI-CR-05' ? { ...a, support: { ...a.support, form: 'TI_PLATE' } } : a), reason: /support form/ },
    { name: 'vaf_roller_instead_of_batch_saddle', rows: d.assets.map(a => a.owner === 'TI-SHEET-05' ? { ...a, support: { ...a.support, kind: 'roller_table' } } : a), reason: /support batch saddle/ },
  ];
  const sourceCases = cases.map(c => {
    let rejection: string | null = null;
    try { validateAlloyBindings(c.rows); } catch (error) { if (!(error instanceof Error)) throw error; rejection = error.message; }
    return { name: c.name, rejection, matchedExpectedReason: rejection !== null && c.reason.test(rejection), scope: 'source_contract_only', physicalContactObserved: false };
  });
  const receipt = await openInspector(page, info), samples = [];
  try {
    // Both real VAF candidates exist in delivery. Probe their original static support
    // triangles. No substitute coil/plate mesh or generated contact is introduced.
    for (const owner of ['TI-CR-05', 'TI-SHEET-05']) {
      const asset = d.assets.find(a => a.owner === owner); ensure(asset, `missing VAF source ${owner}`);
      const result = await capture(page, asset), media = await save(info, `negative-${owner}`, result);
      assertSectionInspection(asset, result);
      samples.push({ owner, media, section: result.lods.map(l => ({ level: l.level, geometryStatus: l.sectionInspection?.geometryStatus, normal: l.sectionInspection?.normal, section: l.sectionInspection?.section, restoration: l.sectionInspection?.restoration })), support: result.lods.map(l => ({ level: l.level, sha256: l.sha256, support: l.support, bounds: l.bounds, views: l.views })),
        materialFit: { coil: 'source_only_no_verified_material_sample', plate: 'source_only_no_verified_material_sample', contactDistanceM: null, acceptance: false }, reentry: 'source_contract_only_no_runtime_observation' });
    }
  } finally {
    await writeFile(info.outputPath('negative-source-and-real-support.json'), JSON.stringify({ scope: 'source_rejection_plus_actual_static_support_geometry', operationalAcceptance: false, fullCycleObserved: false, delivery: d.identity, receipt, sourceCases, samples }, null, 2));
    await page.evaluate(() => window.alloyCandidate.dispose());
  }
  expect(sourceCases.every(c => c.matchedExpectedReason)).toBe(true);
  expect(samples).toHaveLength(2);
  for (const sample of samples) for (const lod of sample.support) {
    expect(lod.support.matchedNodes).toBe(1);
    expect(lod.support.nearestTriangleDistanceM).not.toBeNull();
    expect(lod.support.materialContact).toBeNull();
  }
});
