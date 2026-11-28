import type { Page, TestInfo } from '@playwright/test';
import { writeFile, readFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import type {
  FourFrame,
  FourInspector,
} from '../fixtures/miniature-preview/carbon-four/contract';
import type { QaFrame, QaGeometry } from './carbonFourAudit';
import { digest, requireFour } from './carbonFourOriginals';

export type GeometryMutation = {
  token: string;
  target: string;
  beforeHash: string;
  afterHash: string;
};
export type SpecialistInspector = FourInspector;
export const ORIGINAL_MANIFEST_SHA =
  'ad18ff9ff001fbf4d22125ad1fa536af9f743fecb8be24aa39d2762e90eac65b';
export const FAMILY_ENTRY = '/tests/fixtures/miniature-preview/carbon.html';
export const MANIFEST_URL =
  '/assets/steelworks/carbon-four/source-repair-v1/manifest.json';
export const ui = (page: Page, id: string) =>
  page.getByTestId(`carbon-four-${id}`);
export async function readyFrame(
  page: Page,
  wanted: {
    asset?: string;
    lod?: number;
    mode?: string;
    angle?: string;
    after?: number;
  },
  timeout = 12_000,
): Promise<FourFrame> {
  // The value is captured in the successful predicate, never re-read after an event boundary.
  const handle = await page.waitForFunction(
    (wanted) => {
      const snapshot = window.carbonFourInspector?.snapshot();
      // Resolve browser polling before rejecting the caller: a predicate throw can
      // reject Playwright's result before its next protocol call observes it.
      if (snapshot?.error) return { error: snapshot.error };
      const row = snapshot?.latest;
      if (snapshot?.phase !== 'ready' || !row || row.renderSequence <= 0)
        return false;
      return (!wanted.asset || row.asset === wanted.asset) &&
        (wanted.lod === undefined || row.lod === wanted.lod) &&
        (!wanted.mode || row.mode === wanted.mode) &&
        (!wanted.angle || row.angle === wanted.angle) &&
        (wanted.after === undefined || row.performanceNow > wanted.after)
        ? row
        : false;
    },
    wanted,
    { timeout, polling: 'raf' },
  );
  try {
    const result = (await handle.jsonValue()) as FourFrame | { error: string };
    if ('error' in result) throw new Error(result.error);
    return result;
  } finally {
    await handle.dispose();
  }
}
async function packedBrowserRead(page: Page, kind: 'geometry' | 'cycle') {
  const packet = await page.evaluate(async (kind) => {
    let value: unknown;
    if (kind === 'geometry') {
      const inspector = window.carbonFourInspector;
      if (!inspector?.geometry)
        throw new Error(
          'four:unsupported_geometry_export: actual loaded primitive arrays required',
        );
      value = inspector.geometry();
    } else {
      const target = window as Window & {
        __fourQaCycle?: {
          rows: FourFrame[];
          error: string | null;
          raf: number;
          done: boolean;
        };
      };
      const state = target.__fourQaCycle;
      if (!state) throw new Error('four:observer_missing');
      cancelAnimationFrame(state.raf);
      state.done = true;
      value = { rows: state.rows, error: state.error };
    }
    const raw = new TextEncoder().encode(JSON.stringify(value));
    if (raw.length > 32 * 1024 * 1024)
      throw new Error('four:bounded_packet_overflow');
    const packed = new Uint8Array(
      await new Response(
        new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),
      ).arrayBuffer(),
    );
    let binary = '';
    for (let offset = 0; offset < packed.length; offset += 8192)
      binary += String.fromCharCode(...packed.subarray(offset, offset + 8192));
    const sha256 = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', raw)),
      (n) => n.toString(16).padStart(2, '0'),
    ).join('');
    return { gzip: btoa(binary), sha256, bytes: raw.length };
  }, kind);
  const raw = gunzipSync(Buffer.from(packet.gzip, 'base64'));
  requireFour(
    raw.length === packet.bytes && digest(raw) === packet.sha256,
    'atomic_packet_integrity',
    { kind, bytes: packet.bytes, sha256: packet.sha256 },
  );
  return JSON.parse(raw.toString('utf8')) as unknown;
}
export async function geometry(page: Page) {
  return (await packedBrowserRead(page, 'geometry')) as QaGeometry[];
}

export function normalizeFour(
  row: FourFrame,
  geometries: QaGeometry[],
): QaFrame {
  requireFour(
    row.selectionId === `candidate:t8:source-requirements:${row.asset}`,
    'actual_selected_identity',
    row.selectionId,
  );
  const visibility = new Map(row.visibility.map((v) => [v.id, v]));
  return {
    cycleProof: {
      ...row.cycleProof,
      frames: [...row.cycleProof.frames],
      forbidden: [...row.cycleProof.forbidden],
    },
    collisions: [...row.collisions],
    asset: row.asset,
    lod: row.lod,
    angle: row.angle,
    mode: row.mode,
    nativeFrame: row.nativeFrame,
    elapsedSeconds: row.elapsedSeconds,
    durationSeconds: row.clip.duration,
    sequence: row.sequence,
    renderSequence: row.renderSequence,
    performanceNow: row.performanceNow,
    generation: row.generation,
    originalSourceSha256: row.identity.originalSourceSha256,
    bindingSha256: row.identity.bindingSha256,
    sourceSha256: row.identity.sourceSha256,
    candidateSha256: row.identity.candidateSha256,
    loaded: [
      { role: 'equipment', ...row.identity.equipment },
      { role: 'sample', ...row.identity.sample },
    ],
    nodes: Object.entries(row.matrices).map(([id, matrix]) => ({
      id,
      matrix: [...matrix],
      visible: visibility.get(id)?.visible === true,
    })),
    materials: row.materials.map((m) => ({ ...m, color: [...m.color] })),
    geometries,
    contacts: row.contacts.map((c) => ({
      signedSupportGapM: c.signedSupportGapM,
      machineNormal: [...c.machine.normal],
      stockNormal: [...c.stock.normal],
      active: c.active,
      id: c.id,
      role:
        c.kind === 'support'
          ? 'material-support'
          : row.asset === 'wire-shears'
            ? 'mating'
            : 'process-standoff',
      machineId: c.machine.id,
      stockId: c.stock.id,
      point: [...c.machine.point],
      stockPoint: [...c.stock.point],
      machineTriangle: c.machine.triangleIndex,
      stockTriangle: c.stock.triangleIndex,
      machineVertices: c.machine.vertices.map((v) => [...v]),
      stockVertices: c.stock.vertices.map((v) => [...v]),
      gapM: c.gapM,
    })),
  };
}
export async function savePacked(info: TestInfo, name: string, value: unknown) {
  const raw = Buffer.from(JSON.stringify(value)),
    bytes = gzipSync(raw, { level: 9 }),
    path = info.outputPath(`${name}.json.gz`);
  await writeFile(path, bytes, { flag: 'wx' });
  const disk = await readFile(path);
  requireFour(gunzipSync(disk).equals(raw), 'evidence_roundtrip', name);
  return {
    path,
    rawBytes: raw.length,
    gzipBytes: disk.length,
    rawSha256: digest(raw),
    gzipSha256: digest(disk),
  };
}
export async function canvasImage(
  page: Page,
  info: TestInfo,
  name: string,
  allowRejected = false,
) {
  const value = await page.evaluate((allowRejected) => {
    const inspector = window.carbonFourInspector,
      state = inspector?.snapshot(),
      canvas = document.querySelector('[data-testid="carbon-four-canvas"]');
    if (
      !(canvas instanceof HTMLCanvasElement) ||
      !state ||
      (allowRejected
        ? state.phase !== 'error' || !state.rejected
        : !state.latest || state.phase !== 'ready')
    )
      throw new Error('four:no_actual_draw: canvas/state unavailable');
    const before = inspector!.inspect(),
      gl = canvas.getContext('webgl2');
    if (!allowRejected && (!before.machineTriangles || !before.stockTriangles))
      throw new Error(
        'four:material_not_visible: actual machine/material draw required',
      );
    if (
      !gl ||
      gl.isContextLost() ||
      before.renderer.contextLost ||
      !before.renderer.calls ||
      !before.renderer.triangles ||
      before.renderSequence <= 0
    )
      throw new Error('four:no_actual_draw: lost/empty renderer');
    const started = performance.now(),
      png = canvas.toDataURL('image/png'),
      afterState = window.carbonFourInspector?.snapshot(),
      after = allowRejected ? afterState?.rejected : afterState?.latest;
    if (
      !after ||
      before.renderSequence !== after.renderSequence ||
      before.sequence !== after.sequence
    )
      throw new Error('four:capture_race: draw changed during readback');
    return {
      png: png.slice('data:image/png;base64,'.length),
      row: before,
      started,
      ended: performance.now(),
      width: canvas.width,
      height: canvas.height,
    };
  }, allowRejected);
  const bytes = Buffer.from(value.png, 'base64'),
    path = info.outputPath(`${name}.png`);
  requireFour(
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      value.width > 0 &&
      value.height > 0,
    'png_readback',
    name,
  );
  await writeFile(path, bytes, { flag: 'wx' });
  const { png: _, ...witness } = value;
  return { path, sha256: digest(bytes), bytes: bytes.length, witness };
}
export async function beginCycleObservation(page: Page, baseline: FourFrame) {
  await page.evaluate((baseline) => {
    type Collected = {
      rows: FourFrame[];
      error: string | null;
      raf: number;
      done: boolean;
      deadline: number;
    };
    const target = window as Window & { __fourQaCycle?: Collected };
    if (target.__fourQaCycle && !target.__fourQaCycle.done)
      throw new Error('four:observer_overlap');
    const state: Collected = {
      rows: [baseline],
      error: null,
      raf: 0,
      done: false,
      deadline: performance.now() + baseline.clip.duration * 1000 + 20_000,
    };
    target.__fourQaCycle = state;
    window.carbonFourInspector?.drain();
    const sample = () => {
      try {
        const s = window.carbonFourInspector?.snapshot();
        if (s?.error) throw new Error(s.error);
        for (const row of window.carbonFourInspector?.drain() ?? []) {
          if (
            row.asset !== baseline.asset ||
            row.lod !== baseline.lod ||
            row.generation !== baseline.generation
          )
            throw new Error('four:observer_identity_changed');
          if (row.sequence > (state.rows.at(-1)?.sequence ?? -1))
            state.rows.push(row);
        }
        // Near the source contact phase, retain genuine post-draw samples at display
        // cadence so a narrow wire contact is not lost by the 10 Hz diagnostic ring.
        if (
          s?.latest?.mode === 'running' &&
          s.latest.nativeFrame >= 23 &&
          s.latest.nativeFrame <= 41
        ) {
          const precise = window.carbonFourInspector!.inspect();
          if (
            precise.renderSequence > (state.rows.at(-1)?.renderSequence ?? -1)
          )
            state.rows.push(precise);
        }
        if ((s?.dropped ?? 0) !== 0) throw new Error('four:dropped_rows');
        if (state.rows.length > 128)
          throw new Error('four:bounded_observer_overflow');
        if (s?.latest?.mode === 'complete') {
          if ((state.rows.at(-1)?.sequence ?? -1) < s.latest.sequence)
            state.rows.push(s.latest);
          state.done = true;
          return;
        }
        if (performance.now() > state.deadline)
          throw new Error('four:cycle_deadline: no natural completion');
        state.raf = requestAnimationFrame(sample);
      } catch (error) {
        state.error = error instanceof Error ? error.message : String(error);
        state.done = true;
      }
    };
    state.raf = requestAnimationFrame(sample);
  }, baseline);
}
export async function collectCycle(page: Page) {
  return (await packedBrowserRead(page, 'cycle')) as {
    rows: FourFrame[];
    error: string | null;
  };
}

export async function sideRunningAndBlock(page: Page, baseline: FourFrame) {
  // Arm before Play. Browser notification does no input dispatch; actual input remains native page.mouse.
  const block = await ui(page, 'block').boundingBox();
  requireFour(block, 'block_target', baseline.asset);
  let armedResolve!: () => void, movingResolve!: () => void;
  const armed = new Promise<void>((resolve) => {
      armedResolve = resolve;
    }),
    moving = new Promise<void>((resolve) => {
      movingResolve = resolve;
    });
  const binding = `fourMotion${baseline.generation}_${baseline.sequence}`;
  await page.exposeBinding(binding, (_source, stage: string) => {
    if (stage === 'armed') armedResolve();
    else if (stage === 'moving') movingResolve();
  });
  const observed = page
    .evaluate(
      async ({ baseline, binding }) =>
        new Promise<FourFrame>((resolve, reject) => {
          let raf = 0,
            done = false;
          const finish = (error?: Error, row?: FourFrame) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            cancelAnimationFrame(raf);
            if (error) reject(error);
            else if (row) resolve(row);
          };
          const timer = setTimeout(
            () =>
              finish(
                new Error('four:running_deadline: actual side motion absent'),
              ),
            baseline.clip.duration * 2000 + 3000,
          );
          const signal = (
            window as unknown as Record<
              string,
              (stage: string) => Promise<void>
            >
          )[binding]!;
          const sample = () => {
            try {
              const s = window.carbonFourInspector?.snapshot(),
                row = s?.latest;
              if (s?.error) throw new Error(s.error);
              if (
                row &&
                (row.asset !== baseline.asset ||
                  row.lod !== baseline.lod ||
                  row.generation !== baseline.generation)
              )
                throw new Error('four:running_identity');
              if (row?.mode === 'complete')
                throw new Error(
                  'four:running_deadline: natural complete before motion',
                );
              const motion =
                row &&
                Object.entries(row.matrices).some(
                  ([id, m]) =>
                    baseline.matrices[id] &&
                    m.some(
                      (v, i) => Math.abs(v - baseline.matrices[id]![i]!) > 1e-5,
                    ),
                );
              if (
                row &&
                row.mode === 'running' &&
                row.angle === 'side' &&
                row.renderSequence > baseline.renderSequence &&
                motion
              ) {
                void signal('moving').catch((error) => finish(error));
                finish(undefined, row);
                return;
              }
              raf = requestAnimationFrame(sample);
            } catch (error) {
              finish(error instanceof Error ? error : new Error(String(error)));
            }
          };
          void signal('armed').catch((error) => finish(error));
          raf = requestAnimationFrame(sample);
        }),
      { baseline, binding },
    )
    .then(
      (row) => ({ row, error: null }),
      (error) => ({ row: null, error: String(error) }),
    );
  await Promise.race([
    armed,
    observed.then((result) => {
      if (result.error) throw new Error(result.error);
    }),
  ]);
  await ui(page, 'play').click();
  const outcome = await Promise.race([
    moving.then(() => ({ moving: true })),
    observed.then((result) => ({ moving: !!result.row })),
  ]);
  requireFour(outcome.moving, 'actual_motion_before_block', await observed);
  // Preserve actual running pixels before issuing the native hold; no stream serialization on this deadline.
  const image = await page.evaluate((baseline) => {
    const row = window.carbonFourInspector?.inspect(),
      c = document.querySelector('[data-testid="carbon-four-canvas"]');
    if (
      !(c instanceof HTMLCanvasElement) ||
      row?.mode !== 'running' ||
      row.angle !== 'side'
    )
      throw new Error('four:running_pixels_missing');
    if (
      !Object.entries(row.matrices).some(
        ([id, m]) =>
          baseline.matrices[id] &&
          m.some((v, i) => Math.abs(v - baseline.matrices[id]![i]!) > 1e-5),
      )
    )
      throw new Error('four:running_pixels_no_actual_motion');
    const before = row.renderSequence,
      png = c.toDataURL('image/png');
    if (
      window.carbonFourInspector?.snapshot()?.latest?.renderSequence !== before
    )
      throw new Error('four:running_readback_race');
    return { row, png: png.slice('data:image/png;base64,'.length) };
  }, baseline);
  await page.mouse.click(block.x + block.width / 2, block.y + block.height / 2);
  const result = await observed;
  requireFour(result.row && !result.error, 'motion_observer', result);
  return image;
}
