import { test, expect } from '@playwright/test';
import type { ConsoleMessage, Request, Response } from '@playwright/test';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { z } from 'zod';
import { startCarbonObservation } from './fixtures/miniature-preview/carbon-recording';
import { nativeMutationPayloads, verifyNativeNegativeInputs } from './fixtures/miniature-preview/carbon-native-negative.mjs';
import { recordJson } from './helpers/operations';
import pins from '../assets/source/steelmaking/miniature/carbon/provenance.json' with { type: 'json' };
import delivery from '../assets/source/steelmaking/miniature/carbon/delivery/native-delivery-index.json' with { type: 'json' };

const entry = '/tests/fixtures/miniature-preview/carbon.html';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const received = z.object({url:z.string().url(),bytes:z.number().int().positive(),sha256:z.string().regex(/^[a-f0-9]{64}$/)});
test.use({trace:{mode:'on',screenshots:false,snapshots:true,sources:true,attachments:false}});

test('reject_native_bad_pivot_missing_variant_or_support', async ({page,baseURL},info) => {
  test.setTimeout(180_000);
  if (!baseURL) throw new Error('carbon:missing_dependency: owned miniature-preview URL');
  expect(resolve(info.file)).toBe(resolve('tests/miniature-carbon-native-negative.spec.ts'));
  expect(info.title).toBe('reject_native_bad_pivot_missing_variant_or_support');
  const before = verifyNativeNegativeInputs(process.cwd());
  const recording = await startCarbonObservation(page,baseURL,info);
  const payloadUrl = new URL('/__carbon_negative__.json',baseURL).href;
  const allManifests = [...pins.families.map(f => f.manifest),...delivery.families.map(f => f.manifest)];
  const nativeReports: unknown[] = [];
  try {
    recording.assertReady();
    const nativeClones = nativeMutationPayloads(process.cwd());
    for (const native of nativeClones) {
      const startedAtMs = Date.now();
      const url = (path: string) => new URL('/'+path.replace(/^public\//, ''), baseURL).href;
      const expectedOriginals = [native.canonicalManifest, native.parentManifest, native.originalGlb,
        ...allManifests.filter(p => ![native.canonicalManifest.path,native.parentManifest.path].includes(p.path))];
      const originals = [];
      for (const pin of expectedOriginals) {
        const response = await page.request.get(url(pin.path), { maxRedirects: 0 });
        try {
          expect(response.ok()).toBe(true); expect(response.url()).toBe(url(pin.path));
          const bytes = await response.body(), receipt = { url:response.url(), bytes:bytes.length, sha256:sha(bytes) };
          expect(receipt).toEqual({url:url(pin.path),bytes:pin.bytes,sha256:pin.sha256});
          originals.push(receipt);
        } finally { await response.dispose(); }
      }
      const payload = { mode:native.mode, family:native.family, assetId:native.assetId, manifest:native.manifest,
        manifestSha256:native.manifestSha256, parentManifestSha256:native.parentManifestSha256, originalManifestHashes:native.originalManifestHashes };
      expect(sha(Buffer.from(payload.manifest))).toBe(payload.manifestSha256);
      expect(native.changedGlbSha256).toBe(native.mode === 'variant' ? null : sha(native.bytes));
      const responses: { url:string; status:number; bytes:number; sha256:string }[] = [];
      const reads: Promise<void>[] = [];
      const watched = new Set([...expectedOriginals.map(pin => url(pin.path)), payloadUrl]);
      const collectResponse = (response: Response) => {
        if (watched.has(response.url())) reads.push((async () => {
          const bytes = await response.body();
          responses.push({ url:response.url(), status:response.status(), bytes:bytes.length, sha256:sha(bytes) });
        })());
      };
      const fallbackRequests: string[] = [], pageErrors: string[] = [];
      const pageLogs: {type:string;text:string;url:string}[] = [];
      const caseReport: Record<string,unknown> = {mode:native.mode,status:'started',startedAtMs,originalActualServed:originals,
        browserResponses:responses,fallbackRequests,pageLogs,pageErrors};
      nativeReports.push(caseReport);
      const observeConsole = (message: ConsoleMessage) => { pageLogs.push({type:message.type(),text:message.text(),url:message.location().url}); };
      const observeError = (error: Error) => { pageErrors.push(error.message); };
      const canonicalGlbs = new Set(pins.assets.flatMap(a => a.lods.map(l => url(l.path))));
      const observeRequest = (request: Request) => { if (canonicalGlbs.has(request.url())) fallbackRequests.push(request.url()); };
      await page.goto('about:blank');
      expect(await page.evaluate(() => window.carbonInspector === undefined)).toBe(true);
      page.on('response', collectResponse); page.on('request', observeRequest);
      page.on('console',observeConsole); page.on('pageerror',observeError);
      let payloadRoute = false, glbRoute = false;
      try {
        await page.route(payloadUrl, async route => {
          expect(route.request().method()).toBe('GET');
          await route.fulfill({contentType:'application/json',body:JSON.stringify(payload)});
        }); payloadRoute = true;
        if (native.mode !== 'variant') {
          await page.route(url(native.originalGlb.path), async route => {
            expect(route.request().method()).toBe('GET');
            await route.fulfill({contentType:'model/gltf-binary',body:Buffer.from(native.bytes)});
          }); glbRoute = true;
        }
        await page.goto(`${entry}?asset=${encodeURIComponent(native.assetId)}&qa-negative=${native.mode}&qa-parent=native&qa-attempt=${recording.identity.attempt_id}`);
        await expect(page.getByLabel('실제 자산', { exact:true })).toHaveValue(native.assetId);
        const preciseError = native.mode === 'variant' ? `binding: asset:${native.assetId}` : native.mode === 'pivot' ? 'binding: rest:cutting_tool' : 'binding: socket support:support';
        await expect(page.getByRole('alert')).toHaveText(preciseError);
        await expect(page.getByTestId('carbon-target-triangles')).toHaveText('0');
        const snapshot = await page.evaluate(() => window.carbonInspector?.snapshot() ?? null);
        if (native.mode === 'variant') {
          expect(snapshot).toBeNull(); await expect(page.locator('canvas')).toHaveCount(0);
        } else {
          const state = z.object({ source:z.object({mode:z.literal('qa-native'),parentManifest:received,receivedManifest:received}),
            presentation:z.object({phase:z.literal('error')}), latest:z.null(), stream:z.array(z.unknown()).length(0),
            failure:z.object({code:z.literal('carbon:load'),observed:z.string()}) }).parse(snapshot);
          expect(state.source.parentManifest).toEqual(originals[1]);
          expect(state.source.receivedManifest).toEqual({url:new URL('/__carbon_negative__.json',baseURL).href,bytes:Buffer.byteLength(native.manifest),sha256:native.manifestSha256});
          expect(state.failure.observed).toContain(preciseError);
        }
        await Promise.all(reads);
        for (const original of originals.filter(r => r.url.endsWith('/manifest.json'))) expect(responses).toContainEqual({...original,status:200});
        expect(responses.filter(r => r.url === url(native.originalGlb.path))).toEqual(native.mode === 'variant' ? [] :
          [{url:url(native.originalGlb.path),status:200,bytes:native.bytes.length,sha256:sha(native.bytes)}]);
        expect(fallbackRequests).toEqual([]); expect(pageErrors).toEqual([]);
        const screenshot = `native-only-${native.mode}-rejected.png`;
        await page.screenshot({path:info.outputPath(screenshot)});
        const report = { mode:native.mode, parentMode:'native', startedAtMs, endedAtMs:Date.now(), screenshot,
          queryParent:'native', parentManifestSha256:native.parentManifestSha256, originalActualServed:originals,
          sourceGlb:{url:url(native.originalGlb.path),originalSha256:native.originalGlbSha256,mutatedSha256:native.changedGlbSha256,
            mutatedBytes:native.bytes.length,modified:native.mode !== 'variant'},
          manifest:{sha256:sha(Buffer.from(native.manifest)),bytes:Buffer.byteLength(native.manifest)},
          editableSource:{...native.editableSource,modified:false}, browserResponses:responses, fallbackRequests, pageLogs, pageErrors,
          error:await page.getByRole('alert').textContent(), triangles:0, snapshot };
        Object.assign(caseReport,report,{status:'rejected-as-expected'});
      } catch (error) {
        caseReport.failure = error instanceof Error ? error.message : String(error); throw error;
      } finally {
        caseReport.endedAtMs = Date.now();
        page.off('response',collectResponse); page.off('request',observeRequest);
        page.off('console',observeConsole); page.off('pageerror',observeError);
        try { if (glbRoute) await page.unroute(url(native.originalGlb.path)); }
        finally { try { if (payloadRoute) await page.unroute(payloadUrl); }
          finally { await page.goto('about:blank'); await Promise.all(reads); } }
      }
    }
    expect(nativeReports).toHaveLength(3);
  } finally {
    let after: ReturnType<typeof verifyNativeNegativeInputs> | undefined;
    try {
      after = verifyNativeNegativeInputs(process.cwd());
      expect(after).toEqual(before);
    } finally {
      let media: Awaited<ReturnType<typeof recording.finish>> | undefined;
      try { media = await recording.finish(); }
      finally {
        await recordJson(info,'carbon-native-negative-raw',{
          scope:'dedicated native negative; genuine installed parent/GLB bytes; original official suite and seals preserved',
          attempt:recording.identity.attempt_id, testId:info.testId, before, after, reports:nativeReports, media,
        });
      }
    }
  }
});
