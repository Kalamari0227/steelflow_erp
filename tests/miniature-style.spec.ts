import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { artifact, startFactoryObservation } from './helpers/factory';
import { recordJson } from './helpers/operations';
import type {} from './fixtures/miniature-preview/storyboard';

test.use({ trace: 'off' });
const viewports = [{ width: 1920, height: 1080 }, { width: 390, height: 844 }];
const sourcePaths = [
  'src/operations/scene/MiniatureComposition.tsx', 'src/operations/scene/miniatureCompositionMath.ts',
  'tests/fixtures/miniature-preview/main.tsx', 'tests/fixtures/miniature-preview/vite.config.mts',
  'tests/fixtures/miniature-preview/storyboard.tsx', 'tests/fixtures/miniature-preview/storyboard.css',
  'tests/fixtures/miniature-preview/storyboard-entry.ts', 'tests/fixtures/miniature-preview/storyboard.html',
  'tests/fixtures/miniature-preview/storyboard-frame.json', 'tests/fixtures/miniature-preview/storyboard-proof.json',
  'tests/fixtures/hot-rolling/material.tsx', 'tests/helpers/factory.ts', 'tests/miniature-style.spec.ts',
];
const seal = async () => Promise.all(sourcePaths.map(async path => ({ path, sha256: createHash('sha256').update(await readFile(path)).digest('hex') })));
async function capture(page: Page) {
  return page.evaluate(() => {
    if (!window.miniatureStoryboard) throw new Error('Storyboard controller unavailable');
    return window.miniatureStoryboard.capture();
  });
}
async function picture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + '.png');
  await page.screenshot({ path });
  await info.attach(name, { path, contentType: 'image/png' });
  return artifact(path);
}
async function load(page: Page, attempt: string, info: TestInfo, name: string) {
  const captureId = randomUUID();
  await page.goto(`/tests/fixtures/miniature-preview/storyboard.html?capture=${captureId}&qa-attempt=${attempt}`);
  await expect(page.getByRole('status')).toHaveText('정적 열연 장면 준비 완료');
  await expect(page.getByText('사전 검증 장면 · 전체 운영 실행 아님', { exact: true })).toBeVisible();
  await expect(page.getByText('CS-GI-05 도금욕 · 자산 미자격으로 정지')).toBeAttached();
  const response = await page.request.get('/miniature/storyboard-frame');
  expect(response.status()).toBe(200);
  const path = info.outputPath(name + '-frame.json');
  await writeFile(path, await response.body());
  return { captureId, frame: await artifact(path) };
}

test('early_storyboard_real_pixels', async ({ browser, baseURL }, info) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error('Owned base URL required');
  const before = await seal(), observations = [];
  for (const viewport of viewports) {
    const name = `${viewport.width}x${viewport.height}`;
    const observer = await startFactoryObservation(browser, baseURL, info, name + '-', viewport);
    try {
      const loaded = await load(observer.page, observer.identity.attempt_id, info, name);
      const steps = [];
      for (const [index, label] of ['공장 전경', '열연 작업부', '소재·접점 상세'].entries()) {
        if (index) await observer.page.getByRole('button', { name: label, exact: true }).click();
        await expect(observer.page.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
        const observed = await capture(observer.page);
        expect(observed.frameHash).toBe(loaded.frame.sha256);
        expect(observed.framing.view).toBe(['overview', 'stage', 'detail'][index]);
        expect(observed.contact.distance).toBeLessThanOrEqual(.01);
        if (index === 0) expect(observed.selectionMarker?.errorPx).toBeLessThanOrEqual(.5);
        expect(observed.materialId).toBe('hr-strip-01');
        expect(observed.geometry).toMatchObject({ originalLengthM: 4, widthM: 1.2, thicknessM: .012 });
        if (index === 1) {
          expect(observed.framing.targets.find(target => target.role === 'material')?.bounds.width).toBeGreaterThanOrEqual(40);
          expect(observed.framing.targets.find(target => target.role === 'next_target')?.bounds.width).toBeGreaterThanOrEqual(8);
        }
        const layout = await observer.page.evaluate(() => ({ width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth,
          canvas: document.querySelector('canvas')?.getBoundingClientRect().toJSON(), panel: document.querySelector('aside')?.getBoundingClientRect().toJSON() }));
        expect(layout.width).toBe(viewport.width);
        expect(layout.overflow).toBe(false);
        if (!layout.canvas || !layout.panel) throw new Error('Actual panel/canvas bounds unavailable');
        expect(layout.canvas.right <= layout.panel.left || layout.canvas.bottom <= layout.panel.top).toBe(true);
        steps.push({ index, atMs: Date.now(), label, observed, layout, image: await picture(observer.page, info, name + '-' + index) });
      }
      expect(steps[1]?.observed.materialMatrix).toEqual(steps[0]?.observed.materialMatrix);
      expect(steps[2]?.observed.materialMatrix).toEqual(steps[0]?.observed.materialMatrix);
      expect(steps[2]?.observed.entities).toEqual(steps[0]?.observed.entities);
      expect(steps[2]?.observed.framing.confirmed).toEqual(steps[0]?.observed.framing.confirmed);
      await observer.page.getByRole('button', { name: '공장 전경', exact: true }).focus();
      await observer.page.keyboard.press('Enter');
      expect((await capture(observer.page)).framing.view).toBe('overview');
      observations.push({ viewport, ...loaded, steps, media: await observer.finish() });
    } finally { await observer.finish(); }
  }
  expect(await seal()).toEqual(before);
  await recordJson(info, 'storyboard-observations', { before, after: await seal(), observations, visualApproval: 'pending_independent_actual_pixels_and_video' });
});

test('reject_occluded_or_physically_scaled_material', async ({ browser, baseURL }, info) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error('Owned base URL required');
  const before = await seal(), observations = [];
  for (const viewport of viewports) {
    const name = `${viewport.width}x${viewport.height}-negative`;
    const observer = await startFactoryObservation(browser, baseURL, info, name + '-', viewport);
    try {
      const loaded = await load(observer.page, observer.identity.attempt_id, info, name);
      await observer.page.getByRole('button', { name: '소재·접점 상세', exact: true }).click();
      const baseline = await capture(observer.page);
      await observer.page.evaluate(() => {
        const host = document.querySelector('.miniature-canvas');
        if (!host) throw new Error('Actual canvas host missing');
        const overlay = document.createElement('div'); overlay.id = 'qa-occluder';
        overlay.textContent = 'QA 가림 주입'; overlay.style.cssText = 'position:absolute;inset:20px;background:#25313d;color:white;z-index:10'; host.append(overlay);
      });
      await expect(capture(observer.page)).rejects.toThrow(/hidden or outside safe area/);
      const occluded = await picture(observer.page, info, name + '-occluded');
      await observer.page.locator('#qa-occluder').evaluate(element => element.remove());
      expect((await capture(observer.page)).materialMatrix).toEqual(baseline.materialMatrix);
      await observer.page.evaluate(() => {
        if (!window.miniatureStoryboard) throw new Error('Controller missing');
        window.miniatureStoryboard.material.scale.setScalar(2); window.miniatureStoryboard.redraw();
      });
      await expect(capture(observer.page)).rejects.toThrow('physical_scale_changed');
      const scaled = await picture(observer.page, info, name + '-scaled');
      await observer.page.evaluate(() => {
        if (!window.miniatureStoryboard) throw new Error('Controller missing');
        window.miniatureStoryboard.material.scale.setScalar(1); window.miniatureStoryboard.redraw();
      });
      const restored = await capture(observer.page);
      expect(restored.materialMatrix).toEqual(baseline.materialMatrix);
      expect(restored.entities).toEqual(baseline.entities);
      await observer.page.evaluate(() => { if (!window.miniatureStoryboard) throw new Error('Controller missing'); window.miniatureStoryboard.material.visible = false; });
      await expect(capture(observer.page)).rejects.toThrow(/actual_material_identity_changed|actual_target_pixels_missing/);
      await observer.page.evaluate(() => { if (!window.miniatureStoryboard) throw new Error('Controller missing'); window.miniatureStoryboard.material.visible = true; window.miniatureStoryboard.material.userData.materialId = 'foreign-material'; });
      await expect(capture(observer.page)).rejects.toThrow('actual_material_identity_changed');
      await observer.page.evaluate(() => { if (!window.miniatureStoryboard) throw new Error('Controller missing'); window.miniatureStoryboard.material.userData.materialId = 'hr-strip-01'; });
      expect((await capture(observer.page)).materialMatrix).toEqual(baseline.materialMatrix);
      observations.push({ viewport, ...loaded, baseline, occluded, scaled, restored, media: await observer.finish() });
    } finally { await observer.finish(); }
  }
  expect(await seal()).toEqual(before);
  await recordJson(info, 'storyboard-negative-observations', { before, after: await seal(), observations });
});
