import {readFile,writeFile} from 'node:fs/promises';
import {z} from 'zod';
import {artifact} from './helpers/factory';
import {readMiniatureCodec} from './helpers/miniatureReader';
import { test, expect } from '@playwright/test';
import { captureMiniature, validateMiniatureReceipt, MiniatureObservationError } from './helpers/miniature';
import { recordJson } from './helpers/operations';
test.use({ trace: 'off' });
test('schema3_bound_pixels_and_video', async ({ browser, baseURL, page }, testInfo) => {
    test.setTimeout(120000);
    if (!baseURL)
        throw new MiniatureObservationError('owned_base_url');
    const captured = await captureMiniature(browser, baseURL, testInfo, 'current', page);
    expect(await validateMiniatureReceipt(captured.receipt, captured.expected, page)).toEqual(captured.receipt);
});
test('reject_replayed_or_mixed_evidence', async ({ browser, baseURL, page }, testInfo) => {
    test.setTimeout(180000);
    if (!baseURL)
        throw new MiniatureObservationError('owned_base_url');
    const current = await captureMiniature(browser, baseURL, testInfo, 'current', page);
    expect(await validateMiniatureReceipt(current.receipt, current.expected, page)).toEqual(current.receipt);
    const donor = await captureMiniature(browser, baseURL, testInfo, 'other-real-capture', page);
    expect(await validateMiniatureReceipt(donor.receipt, donor.expected, page)).toEqual(donor.receipt);
    const wire=z.object({world:z.object({run:z.object({revision:z.number()}).passthrough()}).passthrough()}).passthrough().parse(JSON.parse(await readFile(current.receipt.frame.path,'utf8')));
    wire.world.run.revision+=1;
    const mixedRaw=Buffer.from(JSON.stringify(wire)),mixedPath=testInfo.outputPath('mixed-api-frame.json');
    await writeFile(mixedPath,mixedRaw);
    const {parseSceneFrame}=await readMiniatureCodec();
    expect(()=>parseSceneFrame(mixedRaw)).toThrow();
    const cases = [
        {name:'actual API bytes mixed and rehashed',value:{...current.receipt,frame:await artifact(mixedPath)}},
        { name: 'other valid trace rehashed', value: { ...current.receipt, trace: donor.receipt.trace } },
        { name: 'other valid video rehashed', value: { ...current.receipt, video: donor.receipt.video } },
        { name: 'mixed sample run', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, runId: 'foreign' })) } },
        { name: 'mixed revision', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, revision: s.revision + 1 })) } },
        { name: 'mixed time', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, confirmedSimMs: s.confirmedSimMs + 1 })) } },
        { name: 'mixed bundle', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, bundleHash: '0'.repeat(64) })) } },
        { name: 'mixed material version', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, material: { ...s.material, versionId: 'other' } })) } },
        { name: 'mixed attachment', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, material: { ...s.material, attachmentId: 'other' } })) } },
        { name: 'full clip peak instead of half stroke', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, part: s.part.map((v, i) => i === 13 ? 1.32 : v) })) } },
        { name: 'rest instead of held stroke', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, part: s.part.map((v, i) => i === 13 ? 1.8 : v) })) } },
        { name: 'wrong frame authority digest', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, frameSha256: '0'.repeat(64) })) } },
        { name: 'forged finite part', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, part: s.part.map((v, i) => i === 13 ? v + .1 : v) })) } },
        { name: 'wrong source seal', value: { ...current.receipt, sourceSeal: { ...current.receipt.sourceSeal, sha256: '0'.repeat(64) } } },
        { name: 'wrong GLB bytes digest', value: { ...current.receipt, glb: { ...current.receipt.glb, sha256: '0'.repeat(64) } } },
        { name: 'metadata-only visibility', value: { ...current.receipt, samples: current.receipt.samples.map(s => ({ ...s, effectiveVisible: true })) } },
        { name: 'invented pixel pass', value: { ...current.receipt, images: current.receipt.images.map(() => current.receipt.images[0]), pixels: { ...current.receipt.pixels, changedPixels: 9999 } } },
        { name: 'reordered samples', value: { ...current.receipt, samples: [...current.receipt.samples].reverse() } },
    ];
    for (const row of cases)
        await expect(validateMiniatureReceipt(row.value, current.expected, page), row.name).rejects.toThrow();
    await expect(validateMiniatureReceipt(current.receipt, { ...current.expected, admission: 'canonical' }, page)).rejects.toThrow('canonical_receipt_refuses_fixture');
    await recordJson(testInfo, 'rejected-evidence-cases', { cases: cases.map(c => c.name), canonical_rejected: true, donor_video: donor.receipt.video, current_video: current.receipt.video });
});
