import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Box3, Mesh, OrthographicCamera, Raycaster, Scene, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { afterEach, expect, it, vi } from 'vitest';
import { firstLadleLfTestFixture } from './firstLadleLfTestFixture';
import { createFirstLadleLfViewport } from './firstLadleLfViewport';
import type { FirstLadleLfReceipt } from './firstLadleLfBinding';
import { firstLadleLfBindingKey } from './firstLadleLfBinding';
import { advanceFirstLadleLf, initialFirstLadleLfState, pauseFirstLadleLf, startFirstLadleLf } from './firstLadleLfState';

afterEach(() => vi.unstubAllGlobals());
it('loads the pinned LF into the same scene, frames visible real liquid and clears ownership on upstream reset', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const bytes = readFileSync('public/assets/steelworks/steelmaking/LF-A-lod0.glb'), data = new ArrayBuffer(bytes.byteLength); new Uint8Array(data).set(bytes);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(data)));
  const f = await firstLadleLfTestFixture(); f.lf.removeFromParent(); const scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas), onReceipt = vi.fn<(receipt: FirstLadleLfReceipt | null, reason: string) => void>();
  const viewport = createFirstLadleLfViewport({ scene, camera, canvas, controls }, { onReceipt, onDocked: () => undefined }, () => undefined);
  const context = { process: f.process, bofState: f.received, active: true, width: 760, height: 440 };
  try {
    viewport.apply({ ...context, snapshot: { state: initialFirstLadleLfState(), view: 'follow', focused: false } });
    await vi.waitFor(() => { expect(onReceipt.mock.calls.filter(([, reason]) => reason)).toEqual([]); expect(onReceipt.mock.calls.some(([receipt]) => receipt !== null)).toBe(true); }, { timeout: 4000 });
    const receipt = onReceipt.mock.calls.find(([receipt]) => receipt !== null)?.[0]; if (!receipt) throw new Error('LF geometry receipt required');
    const start = startFirstLadleLf(initialFirstLadleLfState(firstLadleLfBindingKey(receipt)), true);
    const checkpoints = [0, .5, 1.5, 2.5, 3.5, 14, 27.5, 29, 30.5, 33, 35.5, 36, 37.5, 38, 39.5];
    const cases = checkpoints.flatMap(elapsed => [
      { elapsed, view: 'follow' as const },
      ...elapsed <= 3.5 ? [{ elapsed, view: 'pickup' as const }] : [],
      ...elapsed >= 35.5 ? [{ elapsed, view: 'dock' as const }] : [],
    ]);
    for (const { elapsed, view } of cases) {
      const state = advanceFirstLadleLf(start, elapsed);
      expect(viewport.apply({ ...context, snapshot: { state, view, focused: true } })).toBe(true);
      const o = JSON.parse(canvas.dataset.firstLadleLfObservation ?? '{}');
      expect(o.material.mesh_uuid).toBe(f.process.receiverPool.uuid); expect(o.support.valid).toBe(true);
      const pool = f.process.receiverPool, b = new Box3().setFromObject(pool), projected = new Box3();
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) projected.expandByPoint(new Vector3(x, y, z).project(camera));
      expect((projected.max.x - projected.min.x) * 380 * (projected.max.y - projected.min.y) * 220).toBeGreaterThan(4);
      const visible: Mesh[] = []; scene.traverseVisible(object => { if (object instanceof Mesh) visible.push(object); });
      const checkPixel = (point: Vector3, mesh: Mesh, label: string) => {
        const ndc = point.clone().project(camera), ray = new Raycaster();
        ray.setFromCamera(new Vector2(ndc.x, ndc.y), camera); ray.near = camera.near; ray.far = camera.far;
        expect(Math.abs(ndc.x), `${view} ${label} frame X at ${elapsed}`).toBeLessThan(1);
        expect(Math.abs(ndc.y), `${view} ${label} frame Y at ${elapsed}`).toBeLessThan(1);
        expect(Math.abs(ndc.z), `${view} ${label} depth at ${elapsed}`).toBeLessThan(1);
        expect(ray.intersectObjects(visible, false)[0]?.object.uuid, `${view} orthographic ${label} visibility at ${elapsed}`).toBe(mesh.uuid);
      };
      for (const fx of [.05, .275, .5, .725, .95]) for (const fz of [.05, .275, .5, .725, .95]) checkPixel(new Vector3(b.min.x + fx * (b.max.x - b.min.x), b.max.y, b.min.z + fz * (b.max.z - b.min.z)), pool, `liquid ${fx}/${fz}`);
      for (const name of ['firstLadleLf:fork:-1', 'firstLadleLf:fork:1', 'firstLadleLf:body']) {
        const mesh = scene.getObjectByName(name); if (!(mesh instanceof Mesh)) throw new Error(`Actual transport mesh required: ${name}`);
        const box = new Box3().setFromObject(mesh), point = box.getCenter(new Vector3()); point.y = box.max.y;
        if (name.endsWith('body')) { point.x = box.max.x - .04; point.z = box.max.z - .03; } else point.x = box.max.x - .05;
        checkPixel(point, mesh, name);
      }
      if (view === 'dock') for (const side of [-1, 1]) {
        const beam = scene.getObjectByName(`firstLadleLf:dockBeam:${side}`); if (!(beam instanceof Mesh)) throw new Error('Actual LF dock beam required');
        const box = new Box3().setFromObject(beam);
        for (const z of [9.05, 10.95]) checkPixel(new Vector3(box.getCenter(new Vector3()).x, box.max.y, z), beam, `native-cradle beam ${side}/${z}`);
        const crossbar = scene.getObjectByName(`firstLadleLf:dockCrossbar:${side}`); if (!(crossbar instanceof Mesh)) throw new Error('Actual LF crossbar required');
        const bar = new Box3().setFromObject(crossbar); checkPixel(new Vector3(bar.max.x - .03, bar.max.y, bar.getCenter(new Vector3()).z), crossbar, `bowl support crossbar ${side}`);
      }
      if (view === 'dock') for (const [name, z] of [['ladle_cradle_-095', 9.05], ['ladle_cradle_095', 10.95]] as const) {
        const cradle = scene.getObjectByName(name); if (!(cradle instanceof Mesh)) throw new Error('Actual native LF cradle required');
        checkPixel(new Vector3(230.65, new Box3().setFromObject(cradle).max.y, z), cradle, `native cradle ${z}`);
      }
      for (const row of o.bowl as { mesh_uuid: string }[]) {
        const mesh = scene.getObjectByProperty('uuid', row.mesh_uuid); if (!(mesh instanceof Mesh)) throw new Error('Same physical bowl required');
        const box = new Box3().setFromObject(mesh);
        for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) expect(Math.abs(new Vector3(x, y, z).project(camera).z), `${view} preserves complete bowl depth at ${elapsed}`).toBeLessThan(1);
      }
    }
    const paused = pauseFirstLadleLf(advanceFirstLadleLf(start, 14));
    viewport.apply({ ...context, snapshot: { state: paused, view: 'follow', focused: true } }); const matrix = f.process.receiverPool.matrixWorld.clone();
    for (const view of ['source', 'route'] as const) {
      viewport.apply({ ...context, snapshot: { state: paused, view, focused: true } });
      expect(f.process.receiverPool.matrixWorld.equals(matrix)).toBe(true);
      expect(JSON.parse(canvas.dataset.firstLadleLfObservation ?? '{}').camera.stage).toBe(view === 'source' ? 'lf-original-context' : 'first-ladle-route');
    }
    const sourcePose = f.process.receiverPool.matrixWorld.clone(); viewport.apply({ ...context, snapshot: { state: paused, view: 'follow', focused: true } }); expect(f.process.receiverPool.matrixWorld.equals(sourcePose)).toBe(true);
    viewport.apply({ ...context, bofState: f.initial, snapshot: { state: paused, view: 'follow', focused: true } });
    expect(canvas.dataset.firstLadleLfObservation).toBeUndefined(); expect(scene.getObjectByName('firstLadleLfOriginalLF')).toBeUndefined();
    expect(f.process.receiverPool.parent).toBe(f.process.group);
  } finally { viewport.dispose(); controls.dispose(); f.process.dispose(); }
});

it('aborts a pending LF load and ignores the stale source failure after upstream invalidation', async () => {
  vi.stubGlobal('crypto', webcrypto); let aborted = false;
  const fetchSource = vi.fn((_url: RequestInfo | URL, options?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    options?.signal?.addEventListener('abort', () => { aborted = true; reject(new DOMException('cancelled', 'AbortError')); }, { once: true });
  }));
  vi.stubGlobal('fetch', fetchSource);
  const f = await firstLadleLfTestFixture(); f.lf.removeFromParent(); const scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas), onReceipt = vi.fn<(receipt: FirstLadleLfReceipt | null, reason: string) => void>();
  const viewport = createFirstLadleLfViewport({ scene, camera, canvas, controls }, { onReceipt, onDocked: () => undefined }, () => undefined);
  try {
    viewport.apply({ process: f.process, bofState: f.received, snapshot: { state: initialFirstLadleLfState(), view: 'follow', focused: false }, active: true, width: 760, height: 440 });
    await vi.waitFor(() => expect(fetchSource).toHaveBeenCalledTimes(1), { timeout: 4000 });
    viewport.invalidate(); await vi.waitFor(() => expect(aborted).toBe(true));
    expect(onReceipt.mock.calls.some(([receipt, reason]) => receipt !== null || reason !== '')).toBe(false);
    expect(canvas.dataset.firstLadleLfObservation).toBeUndefined(); expect(scene.getObjectByName('firstLadleLfOriginalLF')).toBeUndefined();
  } finally { viewport.dispose(); controls.dispose(); f.process.dispose(); }
});
