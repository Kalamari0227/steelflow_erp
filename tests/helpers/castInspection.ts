import { z } from 'zod';
import { expect } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { artifact } from './factory';

export const CastSampleSchema = z.object({
  seconds: z.number(), duration: z.number(), playing: z.boolean(), frame: z.number(), renderedAtMs: z.number(),
  positions: z.array(z.object({ name: z.string(), worldM: z.tuple([z.number(), z.number(), z.number()]) })),
});
export type CastSample = z.infer<typeof CastSampleSchema>;
const GltfSchema = z.object({
  nodes: z.array(z.object({ name: z.string().optional() })),
  accessors: z.array(z.object({ bufferView: z.number().int(), byteOffset: z.number().default(0), componentType: z.number(), count: z.number().int(), type: z.string() })),
  bufferViews: z.array(z.object({ buffer: z.number(), byteOffset: z.number().default(0), byteStride: z.number().optional() })),
  animations: z.array(z.object({ name: z.string(), samplers: z.array(z.object({ input: z.number().int(), output: z.number().int() })), channels: z.array(z.object({ sampler: z.number().int(), target: z.object({ node: z.number().int(), path: z.string() }) })) })),
});

export async function castSample(page: Page): Promise<CastSample> {
  const text = await page.getByLabel('클립 경과 시간').getAttribute('data-cast-sample');
  if (!text) throw new Error('Rendered live model sample unavailable');
  return CastSampleSchema.parse(JSON.parse(text));
}

export async function waitForCastSample(page: Page, reached: (sample: CastSample) => boolean, observe?: (sample: CastSample) => void): Promise<CastSample> {
  const deadline = performance.now() + 60_000;
  for (;;) {
    const sample = await castSample(page);
    observe?.(sample);
    if (reached(sample)) return sample;
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new Error('Actual CAST-SLAB playback did not reach the required state within 60 seconds');
    const changed = await page.waitForFunction(previousFrame => {
      const text = document.querySelector('[data-cast-sample]')?.getAttribute('data-cast-sample');
      if (!text) throw new Error('Rendered live model sample disappeared');
      const current: unknown = JSON.parse(text);
      if (typeof current !== 'object' || current === null || !('frame' in current) || typeof current.frame !== 'number' || !Number.isFinite(current.frame)) {
        throw new Error('Invalid live model frame');
      }
      return current.frame > previousFrame;
    }, sample.frame, { polling: 'raf', timeout: remaining });
    await changed.dispose();
  }
}

export async function castStill(page: Page, info: TestInfo, name: string) {
  const canvas = page.getByLabel('CAST-SLAB 실제 GLB 메시');
  const hasCanvas = await canvas.count();
  if (hasCanvas) await centerCastStage(page);
  const before = hasCanvas ? await castSample(page) : null;
  const path = info.outputPath(`${name}.png`), startedAt = Date.now();
  const canvasPath = info.outputPath(`${name}-canvas.png`);
  if (hasCanvas) {
    await canvas.screenshot({ path: canvasPath });
    await info.attach(`${name}-canvas`, { path: canvasPath, contentType: 'image/png' });
  }
  await page.screenshot({ path, fullPage: false });
  const after = before ? await castSample(page) : null;
  await info.attach(name, { path, contentType: 'image/png' });
  const record = { screenshot: await artifact(path), canvasScreenshot: hasCanvas ? await artifact(canvasPath) : null, startedAt, completedAt: Date.now(), before, after };
  await info.attach(`${name}-clock-pose`, { body: JSON.stringify(record), contentType: 'application/json' });
  return record;
}

async function centerCastStage(page: Page) {
  const stage = page.locator('.cast-stage');
  await stage.evaluate(element => {
    const target = element.getBoundingClientRect().height <= innerHeight - 24 ? element : element.querySelector('canvas');
    if (!target) throw new Error('Actual model stage unavailable');
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  });
  const canvas = await page.getByLabel('CAST-SLAB 실제 GLB 메시').boundingBox(), viewport = page.viewportSize();
  if (!canvas || !viewport) throw new Error('Actual canvas viewport unavailable');
  expect(canvas.y).toBeGreaterThanOrEqual(0);
  expect(canvas.y + canvas.height).toBeLessThanOrEqual(viewport.height);
  const stageBounds = await stage.boundingBox();
  if (stageBounds && stageBounds.height <= viewport.height - 24) {
    await expect(page.getByRole('button', { name: /검증 경로 재생|일시정지/, exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByLabel('클립 경과 시간')).toBeInViewport({ ratio: 1 });
  }
}

export function castPlaybackPlan(bytes: Buffer, initial: CastSample) {
  const jsonLength = bytes.readUInt32LE(12), binStart = 28 + jsonLength;
  const source = GltfSchema.parse(JSON.parse(bytes.subarray(20, 20 + jsonLength).toString()));
  const clip = source.animations.find(value => value.name === 'CAST_APPROACH_RETURN');
  if (!clip || bytes.readUInt32LE(24 + jsonLength) !== 0x004e4942) throw new Error('Actual binary animation unavailable');
  const values = (index: number, type: string, components: number) => {
    const accessor = source.accessors[index], view = accessor ? source.bufferViews[accessor.bufferView] : undefined;
    if (!accessor || !view || view.buffer !== 0 || accessor.type !== type || accessor.componentType !== 5126) throw new Error('Unsupported real animation accessor');
    return Array.from({ length: accessor.count }, (_, row) => Array.from({ length: components }, (_, component) => bytes.readFloatLE(binStart + view.byteOffset + accessor.byteOffset + row * (view.byteStride ?? components * 4) + component * 4)));
  };
  const tracks = clip.channels.flatMap(channel => {
    if (channel.target.path !== 'translation') return [];
    const sampler = clip.samplers[channel.sampler], name = source.nodes[channel.target.node]?.name;
    if (!sampler || !name) throw new Error('Unnamed real animation target');
    const points = values(sampler.output, 'VEC3', 3), times = values(sampler.input, 'SCALAR', 1).map(row => row[0] ?? NaN);
    const startX = points[0]?.[0], endX = points.at(-1)?.[0];
    if (startX === undefined || endX === undefined || times.length !== points.length) throw new Error('Invalid real translation track');
    const xs = points.map(point => point[0] ?? NaN), peak = Math.max(...xs);
    return [{ name, startX, endX, peak, points, times, xs }];
  });
  const atStart = (name: string) => initial.positions.some(node => node.name === name && Math.abs(node.worldM[0] - 510) < .01);
  const car = tracks.find(track => atStart(track.name) && Math.abs(track.startX - track.endX) < .001 && Math.abs(track.peak - track.startX - 12) < .01);
  const worldPoint = (track: typeof tracks[number], point: readonly number[]) => {
    const origin = initial.positions.find(node => node.name === track.name)?.worldM, first = track.points[0];
    if (!origin || !first) throw new Error('Actual initial translation unavailable');
    return origin.map((value, index) => value + (point[index] ?? NaN) - (first[index] ?? NaN));
  };
  const near = (point: readonly number[], target: readonly number[]) => point.every((value, index) => Math.abs(value - (target[index] ?? NaN)) < .01);
  const vessel = tracks.find(track => atStart(track.name) && near(worldPoint(track, track.points.at(-1) ?? []), [538.45, 7.3, 10]));
  if (!car || !vessel || car === vessel) throw new Error('Source must identify the 510→522→510 car and the same vessel transferred to the measured stand');
  const arrivalIndex = car.xs.findIndex(x => Math.abs(x - car.peak) < .001), arrival = car.times[arrivalIndex];
  const departureIndex = car.xs.findIndex((x, index) => index > arrivalIndex && x < car.peak - .001), returnBegins = car.times[departureIndex - 1];
  const midpoint = (car.startX + car.peak) / 2;
  const returnIndex = car.xs.findIndex((x, index) => index > arrivalIndex && x <= midpoint);
  const returnStart = car.times[returnIndex - 1], returnEnd = car.times[returnIndex], returnX = car.xs[returnIndex];
  const fromX = car.xs[returnIndex - 1];
  if (arrival === undefined || returnBegins === undefined || returnStart === undefined || returnEnd === undefined || returnX === undefined || fromX === undefined) throw new Error('Actual return interval unavailable');
  const pickupIndex = vessel.times.findIndex(time => Math.abs(time - arrival) < .0001), pickupPoint = vessel.points[pickupIndex];
  const standWorldM = worldPoint(vessel, vessel.points.at(-1) ?? []);
  const standIndex = vessel.points.findIndex((point, index) => (vessel.times[index] ?? -Infinity) > arrival && near(worldPoint(vessel, point), standWorldM) && vessel.points.slice(index).every(next => near(worldPoint(vessel, next), standWorldM)));
  const standAt = vessel.times[standIndex];
  if (!pickupPoint || !near(worldPoint(vessel, pickupPoint), [522, initial.positions.find(node => node.name === vessel.name)?.worldM[1] ?? NaN, 10]) || standAt === undefined || standAt >= returnBegins) {
    throw new Error('Vessel must reach pickup with the car, then remain on the separate measured stand before the empty return');
  }
  const returning = returnStart + (returnEnd - returnStart) * (midpoint - fromX) / (returnX - fromX);
  return { car: car.name, vessel: vessel.name, arrival, standAt, standWorldM, returnBegins, returning, returnWorldX: 516 };
}

export async function completeCastPlayback(page: Page, info: TestInfo, bytes: Buffer) {
  const initial = await castSample(page), plan = castPlaybackPlan(bytes, initial);
  const position = (sample: CastSample, name: string) => {
    const node = sample.positions.find(value => value.name === name);
    if (!node) throw new Error(`Actual original target missing: ${name}`);
    return node.worldM;
  };
  const standSamples: { readonly seconds: number; readonly worldM: readonly number[] }[] = [];
  let standStayedStable = true;
  const observeStand = (sample: CastSample) => {
    if (sample.seconds < plan.standAt) return;
    const worldM = position(sample, plan.vessel);
    standStayedStable = standStayedStable && worldM.every((value, index) => Math.abs(value - (plan.standWorldM[index] ?? NaN)) < .01);
    standSamples.push({ seconds: sample.seconds, worldM });
  };
  expect(initial.seconds).toBe(0);
  expect(initial.duration).toBeCloseTo(32, 0);
  expect(position(initial, plan.car)[0]).toBeCloseTo(510, 2);
  expect(position(initial, plan.vessel)[0]).toBeCloseTo(510, 2);
  const phases = [await castStill(page, info, 'cast-phase-0-start')];
  const startedAtMs = await page.evaluate(() => performance.now());
  await page.getByRole('button', { name: '검증 경로 재생', exact: true }).click();
  await centerCastStage(page);
  const arrival = await waitForCastSample(page, sample => sample.seconds >= plan.arrival);
  expect(arrival.seconds).toBeGreaterThanOrEqual(plan.arrival);
  expect(arrival.playing).toBe(true);
  expect(position(arrival, plan.car)[0]).toBeCloseTo(522, 0);
  expect(position(arrival, plan.vessel)[0]).toBeCloseTo(522, 0);
  phases.push(await castStill(page, info, 'cast-phase-1-arrival'));
  const returning = await waitForCastSample(page, sample => sample.seconds >= plan.returning, observeStand);
  expect(returning.seconds).toBeGreaterThanOrEqual(plan.returning);
  expect(returning.playing).toBe(true);
  expect(Math.abs(position(returning, plan.car)[0] - plan.returnWorldX)).toBeLessThan(.5);
  for (const [index, value] of plan.standWorldM.entries()) expect(position(returning, plan.vessel)[index]).toBeCloseTo(value, 2);
  phases.push(await castStill(page, info, 'cast-phase-2-vessel-on-stand-empty-car-returning'));
  const final = await waitForCastSample(page, sample => !sample.playing && sample.seconds === sample.duration, observeStand);
  expect(final.playing).toBe(false);
  expect(final.seconds).toBe(final.duration);
  expect(final.duration).toBe(initial.duration);
  expect(position(final, plan.car)[0]).toBeCloseTo(510, 2);
  for (const [index, value] of plan.standWorldM.entries()) expect(position(final, plan.vessel)[index]).toBeCloseTo(value, 2);
  expect(standStayedStable).toBe(true);
  for (const [index, value] of position(returning, plan.vessel).entries()) expect(position(final, plan.vessel)[index]).toBeCloseTo(value, 2);
  const actualElapsedSeconds = (final.renderedAtMs - startedAtMs) / 1000;
  expect(actualElapsedSeconds).toBeGreaterThanOrEqual(initial.duration - .1);
  expect(actualElapsedSeconds).toBeLessThan(initial.duration + 3);
  phases.push(await castStill(page, info, 'cast-phase-3-returned-vessel-retained'));
  const retained = await waitForCastSample(page, sample => sample.frame > final.frame + 3);
  expect(retained.frame).toBeGreaterThan(final.frame + 3);
  expect(retained.seconds).toBe(final.seconds); expect(retained.positions).toEqual(final.positions);
  await info.attach('cast-full-live-playback', { body: JSON.stringify({ plan, initial, arrival, returning, final, retained, standSamples, actualElapsedSeconds, phases }), contentType: 'application/json' });
}
