import { createHash } from 'node:crypto';
import { readNativeObservation, assertNativeInspection, rejectNativeInputs } from './helpers/alloyNativeEvidence';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { z } from 'zod';
import { validateAlloyBindings } from '../assets/source/stainless/task10/bindings';
import { assertOwnedMutation, readQaIdentity } from './helpers/qaIdentity';
import { recordAlloyInspection, assertAuthoredInspection } from './helpers/alloyInspectionMedia';
import { assertSectionInspection } from './helpers/alloySectionEvidence';
import { originalAlloySourceCoverage } from './helpers/alloySourceCoverage';
import { legacyManifestSchema } from './fixtures/miniature-preview/alloy-candidate/authored-motion';
import type { CandidateInspection } from './fixtures/miniature-preview/alloy-candidate/viewer';

const deliveryPath = 'public/assets/steelworks/task10-alloy/delivery.json';
const products = ['sts-hr', 'sts-cr', 'sts-plate', 'ti-hr', 'ti-cr', 'ti-sheet', 'ti-plate'] as const;
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const readDelivery = () => {
  const bytes = readFileSync(deliveryPath);
  const delivery = z.object({ assets: z.array(z.unknown()), operational_acceptance: z.literal(false) }).parse(JSON.parse(bytes.toString('utf8')));
  const authored = z.array(z.object({ owner: z.string(), cutaway: z.object({ roof_node_ids: z.array(z.string()), interior_node_ids: z.array(z.string()) }).optional() })).parse(delivery.assets);
  const assets = validateAlloyBindings(delivery.assets).map(a => ({ ...a, cutaway: authored.find(row => row.owner === a.owner)?.cutaway }));
  return { bytes, sha256: digest(bytes), assets };
};

const legacyManifestBytes = readFileSync('public/assets/steelworks/stainless/manifest.json');
const legacyManifest = legacyManifestSchema.parse(JSON.parse(legacyManifestBytes.toString('utf8')));
const legacyManifestSha = digest(legacyManifestBytes);

async function openViewer(page: Page, info: TestInfo, nativePackets?: Awaited<ReturnType<typeof readNativeObservation>>) {
  expect(process.env.STEELFLOW_QA_MANAGED).toBe('1');
  expect(process.env.STEELFLOW_QA_PROFILE).toBe('miniature-preview');
  expect(info.project.use.channel).toBe('chrome');
  const identity = await readQaIdentity();
  await assertOwnedMutation(page.request, identity.web_origin);
  await page.goto(`${identity.web_origin}/tests/fixtures/miniature-preview/alloy-candidate/index.html?qa-attempt=${identity.attempt_id}`);
  await expect(page.getByRole('status')).toHaveText('검사기 준비 완료');
  await page.evaluate(input => window.alloyCandidate.setMaterialSources(input), nativePackets ?? await readNativeObservation());
  return identity;
}

async function recordInspection(info: TestInfo, inspection: CandidateInspection, suffix = '') {
  const media = await recordAlloyInspection(info, inspection.owner + suffix, inspection);
  return { owner: inspection.owner, sheet: media.sheet.path, nodeRecord: media.measurements.path, authoredClipMedia: media.authoredClips };
}

test('all_sts_ti_variants_full_cycle', async ({ page }, info) => {
  test.setTimeout(600_000);
  const before = readDelivery();
  const observations = [], gaps: { owner: string; check: string; actual: unknown }[] = [];
  const failures: { owner: string; error: string }[] = [];
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const identity = await openViewer(page, info);
  try {
    for (const asset of before.assets) {
      const source = readFileSync(asset.source.path);
      expect(digest(source), asset.owner + ' source bytes').toBe(asset.source.sha256);
      try {
        const inspected = await page.evaluate(a => window.alloyCandidate.inspectVariant(a), asset);
        observations.push(await recordInspection(info, inspected));
        assertAuthoredInspection(inspected, legacyManifest.assets.find(a => a.placement_ids.includes('equipment:' + asset.owner)), legacyManifestSha);
        assertSectionInspection(asset, inspected);
        assertNativeInspection(asset, inspected);
        expect(inspected.owner).toBe(asset.owner);
        expect(inspected.variant).toBe(asset.variant);
        expect(inspected.lods.map(l => l.level)).toEqual([0, 1, 2]);
        for (const actual of inspected.lods) {
          const reference = asset.lods.find(l => l.level === actual.level);
          if (!reference) throw new Error('Missing expected LOD');
          expect(actual.sha256).toBe(reference.sha256);
          expect(actual.triangles).toBe(reference.triangles);
          expect(actual.missingNodeIds).toEqual([]);
          for (const part of actual.parts) expect(part.matchedNodes.map(n => n.id)).toContain(part.node_id);
          for (const view of actual.views) {
            expect(view.changedPixels, asset.owner + ' target visibility ' + view.direction).toBeGreaterThan(0);
            expect(view.inFrustumMeshCount).toBe(actual.meshCount);
          }
          if (asset.parts.every(p => p.motion_status === 'hold')) {
            expect(actual.support.matchedNodes).toBe(1);
            expect(actual.support.nearestTriangleDistanceM, asset.owner + ' actual rest support LOD' + actual.level).not.toBeNull();
            expect(actual.support.nearestTriangleDistanceM).toBeLessThanOrEqual(.01);
          }
          // Intrinsic Task10 acceptance checks follow actual evidence collection.
          if (!actual.motionObserved) gaps.push({ owner: asset.owner, check: 'qualified_actuator_travel_unobserved', actual: { lod: actual.level, heldPose: actual.heldPose } });
          if (actual.authoredMotion?.clips.some(c => c.fixedParts.length > 0)) gaps.push({ owner: asset.owner, check: 'hardware_operational_state_activation_unobserved', actual: { lod: actual.level, fixedParts: actual.authoredMotion.clips.flatMap(c => c.fixedParts) } });
          if (!actual.fullCycleObserved) gaps.push({ owner: asset.owner, check: 'loaded_full_cycle_unobserved_despite_any_authored_clip', actual: { lod: actual.level, parts: actual.parts.map(p => ({ function: p.function, status: p.motion_status })) } });
          if (actual.support.materialContact === null) gaps.push({ owner: asset.owner, check: 'loaded_material_contact_and_continuous_handoff_unobserved', actual: { lod: actual.level, restSupportDistanceM: actual.support.nearestTriangleDistanceM, scope: actual.support.scope } });
        }
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        failures.push({ owner: asset.owner, error: error.message });
        await writeFile(info.outputPath(asset.owner + '-observation-failure.json'), JSON.stringify({ owner: asset.owner, error: error.message }) + '\n');
      }
    }
    for (const product of products) gaps.push({ owner: product, check: 'current_v3_world_binding_and_loaded_batch_unobserved', actual: 'Executed legacy V2 ID/version/custody/lineage joined to displayed source owner; V3 batch, material dimensions and world pose unavailable.' });
    const registryBytes = readFileSync('shared/miniature-acceptance-registry.json');
    const registry = z.object({ requirement_chains: z.array(z.object({ requirement_id: z.string(),
      compiled_step_ids: z.array(z.string()), variant_ids: z.array(z.string()), placement_ids: z.array(z.string()), unresolved: z.array(z.string()) }).passthrough()) }).parse(JSON.parse(registryBytes.toString('utf8')));
    const sourceCoverage = await originalAlloySourceCoverage(before.assets);
    await writeFile(info.outputPath('eight-unbound-source-functions.json'), JSON.stringify(sourceCoverage));
    const branchIds = sourceCoverage.rows.map(r => r.requirement);
    const branches = registry.requirement_chains.filter(r => branchIds.some(id => id === r.requirement_id));
    await writeFile(info.outputPath('actual-routing-registry.json'), JSON.stringify({ path: 'shared/miniature-acceptance-registry.json', sha256: digest(registryBytes), branches }, null, 2) + '\n');
    for (const branch of branches) gaps.push({ owner: branch.requirement_id, check: 'selected_route_and_asset_binding_unobserved', actual: branch });
    for (const requirement of branchIds) if (!branches.some(b => b.requirement_id === requirement)) gaps.push({ owner: requirement, check: 'source_branch_registry_row_missing', actual: null });
  } finally {
    const after = readDelivery();
    await writeFile(info.outputPath('task10-full-cycle-result.json'), JSON.stringify({ authority: 'actual_candidate_geometry_inspection', operationalAcceptance: false,
      identity, deliveryBefore: before.sha256, deliveryAfter: after.sha256, products, observations, geometryFailures: failures, intrinsicAcceptanceGaps: gaps, pageErrors: errors }, null, 2) + '\n');
    expect(after.sha256).toBe(before.sha256);
    await page.evaluate(() => window.alloyCandidate?.dispose());
  }
  expect(errors, 'Actual viewer errors').toEqual([]);
  expect(failures, 'Actual family geometry defects; evidence retained per owner').toEqual([]);
  expect(gaps, 'TASK10 remaining gaps: current-world V3 binding, material pose/dimensions, loaded contact/full-cycle/hardware state and unresolved source-unit/optional-route mappings').toEqual([]);
});

test('reject_missing_reentry_or_wrong_form', async ({ page }, info) => {
  test.setTimeout(180_000);
  const nativePackets = await readNativeObservation();
  const nativeRejections = rejectNativeInputs(nativePackets);
  const original = readDelivery();
  const sourceHashes = original.assets.map(a => ({ owner: a.owner, source: digest(readFileSync(a.source.path)), lods: a.lods.map(l => digest(readFileSync(l.path))) }));
  const cases = [
    { name: 'missing_reentry', expected: 'missing alloy binding: variant:uncoiler:TI-CR-06', rows: original.assets.filter(a => a.owner !== 'TI-CR-06') },
    { name: 'wrong_form', expected: 'form mismatch: TI-CR-05', rows: original.assets.map(a => a.owner === 'TI-CR-05' ? { ...a, input_form: 'TI_PLATE' } : a) },
    { name: 'wrong_support', expected: 'support form: TI-SHEET-05', rows: original.assets.map(a => a.owner === 'TI-SHEET-05' ? { ...a, support: { ...a.support, form: 'TI_PLATE' } } : a) },
    { name: 'wrong_support_node', expected: 'support node: TI-SHEET-05', rows: original.assets.map(a => a.owner === 'TI-SHEET-05' ? { ...a, support: { ...a.support, surface_node: 'absent_support' } } : a) },
  ];
  const rejections = [];
  for (const c of cases) {
    let rejection: Error | undefined;
    try { validateAlloyBindings(c.rows); } catch (error) { if (!(error instanceof Error)) throw error; rejection = error; }
    expect(rejection, c.name + ' must reject the actual mutated input').toBeInstanceOf(Error);
    expect(rejection?.message, c.name + ' precise original validator reason').toBe(c.expected);
    rejections.push({ name: c.name, inputSha256: digest(JSON.stringify(c.rows)), originalErrorName: rejection?.name,
      originalErrorMessage: rejection?.message, originalTypedErrorCode: null, limit: 'Existing source validator exposes exact messages, not typed domain error codes.' });
    await writeFile(info.outputPath(c.name + '-mutated-input.json'), JSON.stringify(c.rows) + '\n');
  }
  const vaf = original.assets.find(a => a.owner === 'TI-SHEET-05');
  if (!vaf) throw new Error('Original VAF row absent');
  const identity = await openViewer(page, info, nativePackets);
  try {
    const baseline = await page.evaluate(a => window.alloyCandidate.inspectVariant(a), vaf);
    await recordInspection(info, baseline, '-original');
    assertSectionInspection(vaf, baseline);
    const arbitraryCut = { ...vaf, cutaway: { ...vaf.cutaway, roof_node_ids: [...(vaf.cutaway?.roof_node_ids ?? []), 'vaf_coil_locator'] } };
    const cutRejection = await page.evaluate(async asset => {
      try { await window.alloyCandidate.inspectVariant(asset); return null; }
      catch (error) { if (!(error instanceof Error)) throw error; return error.message; }
    }, arbitraryCut);
    expect(cutRejection).toBe('reviewed cutaway metadata mismatch');
    await writeFile(info.outputPath('actual-occlusion-and-native-rejections.json'), JSON.stringify({ nativeRejections, cutRejection,
      occludedNativeSupports: baseline.lods.map(l => ({ level: l.level, geometryStatus: l.sectionInspection?.geometryStatus,
        normal: l.sectionInspection?.normal, section: l.sectionInspection?.section, restoration: l.sectionInspection?.restoration })), operationalAcceptance: false }) + '\n');
    const changed = { ...vaf, support: { ...vaf.support, point_m: [vaf.support.point_m[0], vaf.support.point_m[1] + 10, vaf.support.point_m[2]] } };
    const corrupt = await page.evaluate(a => window.alloyCandidate.inspectVariant(a), changed);
    await recordInspection(info, corrupt, '-wrong-support');
    const restored = await page.evaluate(a => window.alloyCandidate.inspectVariant(a), vaf);
    await recordInspection(info, restored, '-restored');
    for (const lod of baseline.lods) expect(lod.support.nearestTriangleDistanceM).toBeLessThanOrEqual(.01);
    for (const lod of corrupt.lods) expect(lod.support.nearestTriangleDistanceM).toBeGreaterThan(.01);
    expect(restored.lods.map(l => ({ sha256: l.sha256, nodes: l.nodes, support: l.support }))).toEqual(baseline.lods.map(l => ({ sha256: l.sha256, nodes: l.nodes, support: l.support })));
    await writeFile(info.outputPath('actual-support-mutation.json'), JSON.stringify({ mutation: changed.support, original: baseline.lods.map(l => l.support), rejected: corrupt.lods.map(l => l.support), restored: restored.lods.map(l => l.support), scope: 'actual_rest_support_triangles_only', materialContact: null }) + '\n');
  } finally {
    const restored = readDelivery();
    const restoredHashes = restored.assets.map(a => ({ owner: a.owner, source: digest(readFileSync(a.source.path)), lods: a.lods.map(l => digest(readFileSync(l.path))) }));
    await writeFile(info.outputPath('original-restored-hashes.json'), JSON.stringify({ identity, originalDelivery: original.sha256, restoredDelivery: restored.sha256, originalArtifacts: sourceHashes, restoredArtifacts: restoredHashes, rejections, nativeRejections, operationalAcceptance: false }, null, 2) + '\n');
    expect(restored.sha256).toBe(original.sha256);
    expect(restoredHashes).toEqual(sourceHashes);
    await page.evaluate(() => window.alloyCandidate?.dispose());
  }
});
