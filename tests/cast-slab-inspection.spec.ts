import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import type { FileChooser, Page, TestInfo } from '@playwright/test';
import { CastApproachReportSchema } from '../src/operations/scene/castInspectionAsset';
import { startFactoryObservation } from './helpers/factory';
import { castSample, castStill, completeCastPlayback, waitForCastSample } from './helpers/castInspection';

test.use({ trace: 'off' });
const entry = process.env.STEELFLOW_CAST_ENTRY ?? (process.env.STEELFLOW_QA_PROFILE === 'miniature-preview'
  ? '/tests/fixtures/miniature-preview/cast-inspection.html?inspect=CAST-SLAB' : '/?inspect=CAST-SLAB');

async function choose(page: Page, files: Parameters<FileChooser['setFiles']>[0]) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByLabel('R4 GLB와 검사 JSON 선택').click();
  await (await chooser).setFiles(files);
}

async function ready(page: Page) {
  await expect(page.getByLabel('CAST-SLAB 실제 GLB 메시')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const sample = await waitForCastSample(page, value => value.frame > 0);
  expect(sample.frame).toBeGreaterThan(0);
}

async function saveObservation(info: TestInfo, observation: Awaited<ReturnType<Awaited<ReturnType<typeof startFactoryObservation>>['finish']>>) {
  await info.attach('cast-owned-observation', { body: JSON.stringify(observation), contentType: 'application/json' });
  await info.attach('cast-continuous-video', { path: observation.video.path, contentType: 'video/webm' });
  await info.attach('cast-observer-trace', { path: observation.trace.path, contentType: 'application/zip' });
}

test('CAST-SLAB inspection opens the actual app without backend calls', async ({ browser, baseURL }, info) => {
  if (!baseURL) throw new Error('Owned base URL required');
  const observer = await startFactoryObservation(browser, baseURL, info, 'cast-empty-'), page = observer.page;
  try {
    const apiCalls: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.url()); });
    await page.route('**/api/**', route => route.abort());
    await page.goto(entry);
    await expect(page.getByRole('heading', { name: 'CAST-SLAB 스테이션 검사' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('GLB와 JSON');
    expect(apiCalls).toEqual([]);
    await castStill(page, info, 'cast-empty');
  } finally { await saveObservation(info, await observer.finish()); }
});

test('CAST-SLAB real local artifacts retain source state and reject a replacement digest', async ({ browser, baseURL }, info) => {
  test.setTimeout(180_000);
  const glbPath = process.env.STEELFLOW_CAST_GLB, reportPath = process.env.STEELFLOW_CAST_REPORT;
  if (!baseURL || !glbPath || !reportPath) throw new Error('Supply owned baseURL and real STEELFLOW_CAST_GLB / STEELFLOW_CAST_REPORT');
  const bytes = await readFile(glbPath), report = CastApproachReportSchema.parse(JSON.parse(await readFile(reportPath, 'utf8')));
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(report.assetSha256);
  const observer = await startFactoryObservation(browser, baseURL, info, 'cast-real-'), page = observer.page;
  try {
    const apiCalls: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) apiCalls.push(request.url()); });
    await page.route('**/api/**', route => route.abort());
    await page.goto(entry);
    await choose(page, glbPath); await choose(page, reportPath); await ready(page);
    const provenance = page.locator('.cast-provenance > summary');
    await provenance.click();
    await expect(page.getByText(report.assetSha256, { exact: true })).toBeVisible();
    if (report.obstruction) await expect(page.getByText(report.obstruction.pointWorldM.map(value => value.toFixed(6)).join(', ') + ' m', { exact: true })).toBeVisible();
    await provenance.click();
    switch (report.status) {
      case 'blocked':
        await expect(page.getByRole('button', { name: '검증 경로 재생', exact: true })).toBeDisabled();
        await expect(page.getByRole('slider', { name: '클립 시간' })).toBeDisabled();
        await page.getByRole('button', { name: '접점 확대', exact: true }).click();
        await expect(page.getByRole('button', { name: '접점 확대', exact: true })).toHaveAttribute('aria-pressed', 'true');
        await castStill(page, info, 'cast-blocked-contact-before-reset');
        break;
      case 'verified-local':
        await completeCastPlayback(page, info, bytes);
        break;
      default: { const unexpected: never = report; throw new Error(String(unexpected)); }
    }
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      if (report.status === 'blocked') {
        await page.getByRole('button', { name: '접점 확대', exact: true }).click();
        await castStill(page, info, `cast-contact-${width}-before-reset`);
      }
      await page.getByRole('button', { name: '모델 전체 맞춤', exact: true }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await castStill(page, info, `cast-real-${width}`);
    }
    const invalidDigest = (report.assetSha256.startsWith('0') ? '1' : '0') + report.assetSha256.slice(1);
    await choose(page, { name: 'mismatched-report.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...report, assetSha256: invalidDigest })) });
    await expect(page.getByRole('alert')).toContainText('SHA-256');
    await expect(page.getByLabel('CAST-SLAB 실제 GLB 메시')).toHaveCount(0);
    await castStill(page, info, 'cast-mismatched-digest');
    await page.reload();
    await expect(page.getByRole('status')).toContainText('GLB와 JSON');
    await expect(page.getByLabel('CAST-SLAB 실제 GLB 메시')).toHaveCount(0);
    await choose(page, [glbPath, reportPath]); await ready(page);
    expect((await castSample(page)).seconds).toBe(0);
    expect(apiCalls).toEqual([]);
    await castStill(page, info, 'cast-fresh-reload-native-start');
  } finally { await saveObservation(info, await observer.finish()); }
});
