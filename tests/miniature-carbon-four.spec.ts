import { test, expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { writeFile, readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { startCarbonObservation } from './fixtures/miniature-preview/carbon-recording';
import { recordJson } from './helpers/operations';
import { auditSourceCycle } from './helpers/carbonFourSolid';
import {
  auditFourFrames,
  freezeFour,
  geometryDigest,
} from './helpers/carbonFourAudit';
import type { QaGeometry } from './helpers/carbonFourAudit';
import {
  FOUR_NAMES,
  digest,
  openFourOriginals,
  requireFour,
} from './helpers/carbonFourOriginals';
import type { FourOriginal } from './helpers/carbonFourOriginals';
import {
  ORIGINAL_MANIFEST_SHA,
  FAMILY_ENTRY,
  MANIFEST_URL,
  ui,
  readyFrame,
  geometry,
  normalizeFour,
  savePacked,
  canvasImage,
  beginCycleObservation,
  collectCycle,
  sideRunningAndBlock,
} from './helpers/carbonFourBrowser';
import type { SpecialistInspector } from './helpers/carbonFourBrowser';

test.use({
  trace: {
    mode: 'on',
    screenshots: false,
    snapshots: true,
    sources: true,
    attachments: false,
  },
});

async function enterFamily(page: Page, attempt: string) {
  await page.goto(`${FAMILY_ENTRY}?qa-attempt=${encodeURIComponent(attempt)}`);
  await expect(page.getByTestId('carbon-scope')).toContainText('합성 family');
  const catalog = page.getByLabel('실제 자산', { exact: true });
  await expect(catalog.locator('option')).toHaveCount(35);
  const original = await catalog.inputValue();
  await expect(ui(page, 'open')).toBeVisible();
  await ui(page, 'open').click();
  await expect(ui(page, 'panel')).toBeVisible();
  await expect(ui(page, 'asset').locator('option')).toHaveCount(4);
  const inventory = await ui(page, 'asset')
    .locator('option')
    .evaluateAll((options) =>
      options.map((o) => (o as HTMLOptionElement).value),
    );
  expect(inventory).toEqual([...FOUR_NAMES]);
  return original;
}
async function leaveFamily(page: Page, original: string) {
  await ui(page, 'back').click();
  await expect(page.getByLabel('실제 자산', { exact: true })).toHaveValue(
    original,
  );
  await expect(
    page.getByLabel('실제 자산', { exact: true }).locator('option'),
  ).toHaveCount(35);
  await expect(page.getByTestId('carbon-scope')).toBeVisible();
}
async function selectOriginal(page: Page, original: FourOriginal, lod: number) {
  await ui(page, 'asset').selectOption(original.pin.name);
  await readyFrame(page, { asset: original.pin.name });
  await ui(page, 'lod').selectOption(String(lod));
  await readyFrame(page, { asset: original.pin.name, lod });
  await ui(page, 'reset').click();
  await ui(page, 'angle').selectOption('front');
  const idle = await readyFrame(page, {
    asset: original.pin.name,
    lod,
    mode: 'idle',
    angle: 'front',
  });
  expect(idle.selectionId).toBe(original.source.id);
  expect(idle.nativeFrame).toBe(1);
  return idle;
}
async function wireDetailPair(
  page: Page,
  original: FourOriginal,
  lod: number,
  info: TestInfo,
  mode: 'idle' | 'blocked',
) {
  const names = ['crop-detail', 'cutoff-detail'] as const,
    details = [];
  for (const [index, angle] of names.entries()) {
    await ui(page, 'angle').selectOption(angle);
    const row = await readyFrame(page, {
      asset: original.pin.name,
      lod,
      mode,
      angle,
    });
    const ids =
      index === 0
        ? ['rough_billet', 'crop_upper_blade']
        : ['finish_billet', 'cutoff_blade'];
    for (const suffix of ids) {
      const part = row.visibility.find((v) => v.id.endsWith('/' + suffix));
      requireFour(
        part?.visible && part.inFrustum,
        'wire_detail_actual_member_visible',
        { angle, suffix },
      );
      const [x0, y0, x1, y1] = part.pixelBounds,
        [width, height] = row.camera.viewport;
      requireFour(
        Math.min(width!, x1!) - Math.max(0, x0!) > 16 &&
          Math.min(height!, y1!) - Math.max(0, y0!) > 16,
        'wire_detail_useful_pixels',
        { angle, suffix, bounds: part.pixelBounds },
      );
    }
    details.push(
      await canvasImage(
        page,
        info,
        `${original.pin.name}-lod${lod}-${mode}-${angle}`,
      ),
    );
  }
  requireFour(
    JSON.stringify(details[0]!.witness.row.camera.world) !==
      JSON.stringify(details[1]!.witness.row.camera.world),
    'independent_wire_detail_cameras',
    details.map((d) => d.witness.row.camera),
  );
  return details;
}
async function persistRunning(
  info: TestInfo,
  name: string,
  result: Awaited<ReturnType<typeof sideRunningAndBlock>>,
) {
  const bytes = Buffer.from(result.png, 'base64'),
    path = info.outputPath(`${name}-side-running.png`);
  requireFour(
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    'running_png',
    name,
  );
  await writeFile(path, bytes, { flag: 'wx' });
  return {
    path,
    sha256: digest(bytes),
    bytes: bytes.length,
    witness: result.row,
  };
}
async function rejection(
  page: Page,
  code: string,
  info: TestInfo,
  name: string,
) {
  await expect(ui(page, 'error')).toContainText(code);
  const state = await page.evaluate(() =>
    window.carbonFourInspector?.snapshot(),
  );
  requireFour(
    state?.phase === 'error' && state.error?.startsWith(code + ':'),
    'named_rejection',
    state,
  );
  requireFour(
    state.latest === null,
    'rejected_target_not_accepted',
    state.latest,
  );
  const path = info.outputPath(`${name}-rejected-ui.png`);
  await page.screenshot({ path, timeout: 5000 });
  return {
    code,
    error: state.error,
    path,
    sha256: digest(await readFile(path)),
    state,
  };
}
const rawGeometryHash = (g: QaGeometry[]) => digest(JSON.stringify(g));

// A source/hash failure, wrong semantic axis, material identity, support movement,
// skipped phase, late native Block, or missing real pixels must make this fail.
test('all_four_source_requirements_full_cycle', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(360_000);
  requireFour(baseURL, 'owned_origin', 'miniature-preview URL required');
  const originals = await openFourOriginals(
    process.cwd(),
    ORIGINAL_MANIFEST_SHA,
  );
  await savePacked(info, 'original-source-red-active-version', {
    originalRed: originals.originalRed,
    active: originals.cases.map((c) => ({
      slug: c.pin.name,
      originalSourceSha256: c.originalSourceSha256,
      activeSourceSha256: c.pin.editableSource.sha256,
    })),
  });
  const recording = await startCarbonObservation(page, baseURL, info),
    rows: Record<string, unknown>[] = [],
    errors: { row: string; error: string }[] = [];
  let original35 = '';
  try {
    recording.assertReady();
    original35 = await enterFamily(page, recording.identity.attempt_id);
    for (const original of originals.cases)
      for (const lod of [0, 1, 2]) {
        const name = `${original.pin.name}-lod${lod}`,
          startedAt = Date.now(),
          images: unknown[] = [];
        let error: string | undefined,
          observed: Awaited<ReturnType<typeof collectCycle>> | undefined,
          audit: unknown,
          meshInput: QaGeometry[] | undefined;
        try {
          const independentCycle = auditSourceCycle(original, lod);
          await savePacked(info, `${name}-independent-cycle`, independentCycle);
          const idle = await selectOriginal(page, original, lod);
          let geometryError: string | null = null;
          try {
            meshInput = await geometry(page);
          } catch (reason) {
            geometryError = String(reason);
          }
          images.push(await canvasImage(page, info, `${name}-front-idle`));
          await ui(page, 'angle').selectOption('side');
          const side = await readyFrame(page, {
            asset: original.pin.name,
            lod,
            mode: 'idle',
            angle: 'side',
          });
          await beginCycleObservation(page, side);
          images.push(
            await persistRunning(
              info,
              name,
              await sideRunningAndBlock(page, side),
            ),
          );
          const blocked = await readyFrame(page, {
            asset: original.pin.name,
            lod,
            mode: 'blocked',
          });
          requireFour(
            blocked.nativeFrame > 1 && blocked.nativeFrame < 73,
            'native_block_intermediate',
            blocked.nativeFrame,
          );
          const blockedGeometry = meshInput ? await geometry(page) : undefined;
          const held = await readyFrame(page, {
            asset: original.pin.name,
            lod,
            mode: 'blocked',
            after: blocked.performanceNow + 350,
          });
          expect(freezeFour(normalizeFour(held, meshInput ?? []))).toEqual(
            freezeFour(normalizeFour(blocked, meshInput ?? [])),
          );
          if (meshInput && blockedGeometry) {
            expect(await geometry(page)).toEqual(blockedGeometry);
            expect(geometryDigest(blockedGeometry)).toBe(
              geometryDigest(meshInput),
            );
          }
          if (original.pin.name === 'wire-shears')
            images.push(
              ...(await wireDetailPair(page, original, lod, info, 'blocked')),
            );
          else {
            await ui(page, 'angle').selectOption('detail');
            await readyFrame(page, {
              asset: original.pin.name,
              lod,
              mode: 'blocked',
              angle: 'detail',
            });
            images.push(await canvasImage(page, info, `${name}-close-blocked`));
          }
          await ui(page, 'resume').click();
          const complete = await readyFrame(
            page,
            { asset: original.pin.name, lod, mode: 'complete' },
            idle.clip.duration * 2000 + 5000,
          );
          expect(complete.elapsedSeconds).toBe(3);
          expect(complete.nativeFrame).toBe(73);
          observed = await collectCycle(page);
          requireFour(!observed.error, 'cycle_observer', observed.error);
          await ui(page, 'angle').selectOption('rear');
          await readyFrame(page, {
            asset: original.pin.name,
            lod,
            mode: 'complete',
            angle: 'rear',
          });
          images.push(await canvasImage(page, info, `${name}-rear-complete`));
          const actions = await page.evaluate(
            () => window.carbonFourInspector?.actions() ?? [],
          );
          const controls = actions.filter(
            (a) =>
              a.asset === original.pin.name &&
              a.lod === lod &&
              a.acceptedAt >= side.performanceNow &&
              ['play', 'block', 'resume', 'contact'].includes(a.action),
          );
          expect(controls.map((a) => a.action)).toEqual([
            'play',
            'block',
            'resume',
          ]);
          expect(controls.every((a) => a.trusted)).toBe(true);
          requireFour(
            controls[1]!.elapsedSeconds > 0 &&
              controls[1]!.elapsedSeconds < 3 &&
              controls[2]!.elapsedSeconds === controls[1]!.elapsedSeconds,
            'native_hold_resume_phase',
            controls,
          );
          const full = [idle, ...observed.rows];
          // The idle side observer baseline may refer to the same draw as front idle;
          // audit one immutable sample per genuine draw in increasing observation order.
          const unique = full.filter(
            (r, i) =>
              !i ||
              (r.sequence > full[i - 1]!.sequence &&
                r.renderSequence > full[i - 1]!.renderSequence),
          );
          requireFour(
            meshInput && !geometryError,
            'unsupported_geometry_export',
            geometryError,
          );
          audit = auditFourFrames(
            original,
            lod,
            unique.map((r) => normalizeFour(r, meshInput!)),
          );
          await savePacked(info, `${name}-actions`, actions);
        } catch (reason) {
          error = reason instanceof Error ? reason.message : String(reason);
          errors.push({ row: name, error });
          try {
            const path = info.outputPath(`${name}-failure.png`);
            await page.screenshot({ path, timeout: 5000 });
            images.push({ path, failure: true });
          } catch (captureError) {
            errors.push({
              row: name,
              error: `failure pixels: ${String(captureError)}`,
            });
          }
        } finally {
          if (!observed) {
            try {
              observed = await collectCycle(page);
            } catch {
              /* Explicit authoring failure above remains; no invented stream. */
            }
          }
          const diagnostic = await savePacked(
            info,
            `${name}-source-geometry-observations`,
            {
              original: original.pin,
              meshInput,
              observed,
              audit,
              images,
              error: error ?? null,
              startedAt,
              endedAt: Date.now(),
              independentVisualApproval: 'PENDING',
              media:
                'same canonical native scenario video/trace; row wall times and frame timeOrigin join its interval',
            },
          );
          rows.push({
            name,
            status: error ? 'FAILED' : 'MEASURED',
            diagnostic,
            images,
            startedAt,
            endedAt: Date.now(),
            error: error ?? null,
          });
        }
      }
    await leaveFamily(page, original35);
  } finally {
    await recordJson(info, 'four-full-cycle-index', {
      rows,
      errors,
      browserAcceptance: errors.length
        ? 'FAILED'
        : 'measured_requires_independent_visual_review',
      independentVisualApproval: 'PENDING',
      canonicalPlacementApproval: 'outside family scope',
    });
    const media = await recording.finish();
    requireFour(
      media.chrome.presentationConfirmed,
      'actual_chrome_presentation',
      media.chrome,
    );
  }
  expect(rows).toHaveLength(12);
  expect(errors).toEqual([]);
});

// Real HTTP payload corruption + isolated mutations of loaded scene geometry.
// Missing live geometry mutation support fails explicitly; pure validator calls are never substituted.
test('reject_four_source_or_contact_corruption', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(420_000);
  requireFour(baseURL, 'owned_origin', 'miniature-preview URL required');
  const originals = await openFourOriginals(
    process.cwd(),
    ORIGINAL_MANIFEST_SHA,
  );
  await savePacked(info, 'original-source-red-active-version', {
    originalRed: originals.originalRed,
    active: originals.cases.map((c) => ({
      slug: c.pin.name,
      originalSourceSha256: c.originalSourceSha256,
      activeSourceSha256: c.pin.editableSource.sha256,
    })),
  });
  const recording = await startCarbonObservation(page, baseURL, info),
    reports: unknown[] = [],
    errors: { row: string; error: string }[] = [];
  let original35 = '';
  const reopen = async (original: FourOriginal, lod: number) => {
    await leaveFamily(page, original35);
    await ui(page, 'open').click();
    return selectOriginal(page, original, lod);
  };
  try {
    recording.assertReady();
    original35 = await enterFamily(page, recording.identity.attempt_id);
    for (const original of originals.cases)
      for (const lod of [0, 1, 2]) {
        const name = `${original.pin.name}-lod${lod}`;
        try {
          await savePacked(
            info,
            `${name}-negative-independent-cycle`,
            auditSourceCycle(original, lod),
          );
          const before = await selectOriginal(page, original, lod);
          let beforeGeometry: QaGeometry[] | undefined;
          try {
            beforeGeometry = await geometry(page);
          } catch {
            /* Source response negatives remain independently executable; live geometry criteria fail below. */
          }
          requireFour(
            beforeGeometry,
            'actual_geometry_required',
            'negative baseline',
          );
          auditFourFrames(
            original,
            lod,
            [normalizeFour(before, beforeGeometry)],
            false,
          );
          if (original.pin.name === 'wire-shears') {
            await wireDetailPair(page, original, lod, info, 'idle');
            await ui(page, 'angle').selectOption('front');
            await readyFrame(page, {
              asset: original.pin.name,
              lod,
              mode: 'idle',
              angle: 'front',
            });
          }
          const beforePose = freezeFour(
            normalizeFour(before, beforeGeometry ?? []),
          );
          await canvasImage(page, info, `${name}-original`);
          for (const role of ['equipment', 'sample'] as const) {
            const input = original.glb(lod, role),
              path = `/assets/steelworks/carbon-four/${input.pin.path}`,
              mutant = Buffer.from(input.bytes);
            mutant[mutant.length - 1] = mutant[mutant.length - 1]! ^ 1;
            let intercepted = 0;
            await page.route(`**${path}`, (route) => {
              intercepted++;
              return route.fulfill({
                contentType: 'model/gltf-binary',
                body: mutant,
              });
            });
            try {
              await reopen(original, lod).catch(() => {}); // wait on the expected named UI rejection below
              const rejected = await rejection(
                page,
                'carbon-four:glb_sha',
                info,
                `${name}-${role}-sha`,
              );
              requireFour(
                intercepted > 0 && digest(mutant) !== input.pin.sha256,
                'real_payload_mutation',
                { intercepted, path },
              );
              reports.push({
                name,
                kind: `${role}-sha`,
                originalSha256: input.pin.sha256,
                mutantSha256: digest(mutant),
                intercepted,
                rejected,
              });
            } finally {
              await page.unroute(`**${path}`);
            }
            const restored = await reopen(original, lod),
              restoredGeometry = beforeGeometry ? await geometry(page) : [];
            expect(
              freezeFour(normalizeFour(restored, restoredGeometry)),
            ).toEqual(beforePose);
            auditFourFrames(
              original,
              lod,
              [normalizeFour(restored, restoredGeometry)],
              false,
            );
            expect(restored.identity).toEqual(before.identity);
            if (beforeGeometry)
              expect(rawGeometryHash(restoredGeometry)).toBe(
                rawGeometryHash(beforeGeometry),
              );
            await canvasImage(page, info, `${name}-${role}-restored`);
          }
          requireFour(
            beforeGeometry,
            'unsupported_live_geometry_negative',
            'original geometry export absent',
          );
          for (const kind of ['pivot', 'support'] as const) {
            const beforeState = await geometry(page),
              beforeHash = rawGeometryHash(beforeState);
            const beforeFrame = await page.evaluate(() =>
              window.carbonFourInspector!.inspect(),
            );
            const beforeReceiptHash = digest(
              JSON.stringify({
                geometry: beforeState,
                matrices: beforeFrame.matrices,
              }),
            );
            const beforePixels = await canvasImage(
              page,
              info,
              `${name}-${kind}-before`,
            );
            let token: string | undefined;
            try {
              const mutation = await page.evaluate((kind) => {
                const inspector = window.carbonFourInspector as
                  | SpecialistInspector
                  | undefined;
                if (!inspector?.mutateGeometry || !inspector.restoreGeometry)
                  throw new Error(
                    'four:unsupported_live_geometry_negative: actual loaded scene mutation/restoration seam absent',
                  );
                return inspector.mutateGeometry(kind);
              }, kind);
              token = mutation.token;
              const rejected = await rejection(
                page,
                kind === 'pivot'
                  ? 'carbon-four:equipment_sample_matrix'
                  : 'carbon-four:actual_contact',
                info,
                `${name}-${kind}`,
              );
              const changed = await geometry(page);
              const changedPixels = await canvasImage(
                page,
                info,
                `${name}-${kind}-actual-corrupt-draw`,
                true,
              );
              const evidence = await savePacked(
                info,
                `${name}-${kind}-changed-geometry`,
                {
                  before: beforeState,
                  after: changed,
                  mutation,
                  rejected,
                  beforePixels,
                  changedPixels,
                },
              );
              requireFour(
                changedPixels.sha256 !== beforePixels.sha256,
                'actual_corruption_different_pixels',
                { before: beforePixels.sha256, after: changedPixels.sha256 },
              );
              expect(mutation.beforeHash).toBe(beforeReceiptHash);
              expect(mutation.afterHash).toBe(
                digest(
                  JSON.stringify({
                    geometry: changed,
                    matrices: rejected.state.rejected!.matrices,
                  }),
                ),
              );
              requireFour(
                rejected.state.rejected!.renderSequence >
                  beforeFrame.renderSequence,
                'real_corrupted_draw',
                rejected.state.rejected!.renderSequence,
              );
              requireFour(
                !isDeepStrictEqual(changed, beforeState),
                'real_loaded_geometry_changed',
                { name, kind, target: mutation.target },
              );
              requireFour(
                mutation.beforeHash !== mutation.afterHash,
                'mutation_receipt_changed',
                mutation,
              );
              reports.push({
                name,
                kind,
                beforeHash,
                afterHash: rawGeometryHash(changed),
                evidence,
                rejected,
              });
            } finally {
              if (token)
                await page.evaluate((token) => {
                  const inspector = window.carbonFourInspector as
                    | SpecialistInspector
                    | undefined;
                  if (!inspector?.restoreGeometry)
                    throw new Error('four:restoration_unsupported');
                  return inspector.restoreGeometry(token);
                }, token);
            }
            const restored = await readyFrame(page, {
                asset: original.pin.name,
                lod,
                mode: 'idle',
              }),
              restoredGeometry = await geometry(page);
            expect(rawGeometryHash(restoredGeometry)).toBe(beforeHash);
            expect(
              freezeFour(normalizeFour(restored, restoredGeometry)),
            ).toEqual(beforePose);
            auditFourFrames(
              original,
              lod,
              [normalizeFour(restored, restoredGeometry)],
              false,
            );
            expect(restored.identity).toEqual(before.identity);
            await canvasImage(page, info, `${name}-${kind}-restored`);
          }
        } catch (reason) {
          const error =
            reason instanceof Error ? reason.message : String(reason);
          errors.push({ row: name, error });
          try {
            await page.screenshot({
              path: info.outputPath(`${name}-negative-failure.png`),
              timeout: 5000,
            });
          } catch (captureError) {
            errors.push({
              row: name,
              error: `failure pixels: ${String(captureError)}`,
            });
          }
          // An isolated failure cannot contaminate the next candidate's loaded scene.
          try {
            await reopen(original, lod);
          } catch (restoreError) {
            errors.push({
              row: name,
              error: `original restoration: ${String(restoreError)}`,
            });
          }
        }
      }
    let manifestHits = 0;
    const originalResponse = await page.request.get(MANIFEST_URL),
      originalBytes = await originalResponse.body();
    requireFour(
      originalResponse.ok(),
      'original_manifest_response',
      originalResponse.status(),
    );
    const missing = JSON.parse(originalBytes.toString('utf8')) as {
      cases: unknown[];
    };
    missing.cases.pop();
    const changed = Buffer.from(JSON.stringify(missing));
    await page.route(`**${MANIFEST_URL}`, (route) => {
      manifestHits++;
      return route.fulfill({ contentType: 'application/json', body: changed });
    });
    try {
      await leaveFamily(page, original35);
      await ui(page, 'open').click();
      const rejected = await rejection(
        page,
        'carbon-four:manifest_sha',
        info,
        'missing-original-candidate',
      );
      requireFour(manifestHits > 0, 'manifest_intercepted', manifestHits);
      reports.push({
        kind: 'missing-candidate-real-manifest',
        beforeHash: digest(originalBytes),
        afterHash: digest(changed),
        manifestHits,
        rejected,
      });
    } finally {
      await page.unroute(`**${MANIFEST_URL}`);
    }
    const restored = await reopen(originals.cases[0]!, 0);
    expect(restored.identity.sourceSha256).toBe(
      originals.cases[0]!.pin.editableSource.sha256,
    );
    await leaveFamily(page, original35);
    const after = await openFourOriginals(process.cwd(), ORIGINAL_MANIFEST_SHA);
    expect(after.cases.map((c) => c.pin)).toEqual(
      originals.cases.map((c) => c.pin),
    );
  } finally {
    await savePacked(info, 'four-negative-source-contact-restoration', {
      reports,
      errors,
      independentVisualApproval: 'PENDING',
      geometryHashScope:
        'actual geometry() local arrays plus exported current matrices/visibility; no file write',
    });
    const media = await recording.finish();
    requireFour(
      media.chrome.presentationConfirmed,
      'actual_chrome_presentation',
      media.chrome,
    );
  }
  expect(reports).toHaveLength(49);
  expect(errors).toEqual([]);
});
