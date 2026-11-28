import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Box3, Mesh, OrthographicCamera, Raycaster, Scene, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { afterEach, expect, it, vi } from 'vitest';
import { firstLadleLfTestFixture } from './firstLadleLfTestFixture';
import { createFirstLadleLfViewport } from './firstLadleLfViewport';
import type { FirstLadleLfReceipt } from './firstLadleLfBinding';
import { firstLadleLfBindingKey } from './firstLadleLfBinding';
import { advanceFirstLadleLf, confirmFirstLadleLf, initialFirstLadleLfState, startFirstLadleLf } from './firstLadleLfState';
import type { LfRefiningReceipt } from './lfRefiningBinding';
import { lfRefiningBindingKey } from './lfRefiningBinding';
import { advanceLfRefining, confirmLfRefining, initialLfRefiningState, pauseLfRefining, startLfRefining } from './lfRefiningState';

afterEach(() => vi.unstubAllGlobals());
it('connects the normal LF viewport to source animation, frames real fluid and clears refining after an upstream reset', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const bytes = readFileSync('public/assets/steelworks/steelmaking/LF-A-lod0.glb'), data = new ArrayBuffer(bytes.byteLength); new Uint8Array(data).set(bytes);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(data)));
  const f = await firstLadleLfTestFixture(); f.lf.removeFromParent(); const scene = new Scene(); scene.add(f.world);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas);
  const onReceipt = vi.fn<(receipt: FirstLadleLfReceipt | null, reason: string) => void>(), onRefiningReceipt = vi.fn<(receipt: LfRefiningReceipt | null, reason: string) => void>();
  const viewport = createFirstLadleLfViewport({ scene, camera, canvas, controls }, { onReceipt, onDocked: () => undefined, refining: { onReceipt: onRefiningReceipt, onComplete: () => undefined } }, () => undefined);
  const context = { process: f.process, bofState: f.received, active: true, width: 760, height: 440 };
  try {
    viewport.apply({ ...context, snapshot: { state: initialFirstLadleLfState(), view: 'follow', focused: false } });
    await vi.waitFor(() => expect(onReceipt.mock.calls.some(([r]) => r !== null)).toBe(true), { timeout: 4000 });
    const receipt = onReceipt.mock.calls.find(([r]) => r !== null)?.[0]; if (!receipt) throw new Error('Actual source docking receipt required');
    const arrival = advanceFirstLadleLf(startFirstLadleLf(initialFirstLadleLfState(firstLadleLfBindingKey(receipt), 2), true), 100);
    viewport.apply({ ...context, snapshot: { state: arrival, view: 'dock', focused: true } });
    const lfState = confirmFirstLadleLf(arrival, { bindingKey: arrival.bindingKey, epoch: arrival.epoch, docked: JSON.parse(canvas.dataset.firstLadleLfObservation ?? '{}').docking_verified });
    const lf = { state: lfState, view: 'dock' as const, focused: true };
    viewport.apply({ ...context, snapshot: { ...lf, refining: { state: initialLfRefiningState(), view: 'sample', focused: false } } });
    const refiningReceipt = onRefiningReceipt.mock.calls.find(([r]) => r !== null)?.[0]; if (!refiningReceipt) throw new Error('Actual source refining receipt required');
    const ready = initialLfRefiningState(lfRefiningBindingKey(refiningReceipt), 7), running = startLfRefining(ready, true), pool = f.process.receiverPool;
    const poolAtDock = pool.matrixWorld.clone(), parent = pool.parent;
    for (const elapsed of [0, .75, 1.5, 4, 7.5, 8.25, 11]) {
      const state = advanceLfRefining(running, elapsed);
      for (const view of ['native', 'sample', 'source', 'sample'] as const) {
        const stable = view === 'source' ? pauseLfRefining(state) : state;
        viewport.apply({ ...context, snapshot: { ...lf, refining: { state: stable, view, focused: true } } });
        const o = JSON.parse(canvas.dataset.lfRefiningObservation ?? '{}');
        expect(o.material.mesh_uuid).toBe(pool.uuid); expect(o.native.preserved).toBe(true); expect(o.in_place_preserved).toBe(true);
        expect(pool.matrixWorld.equals(poolAtDock)).toBe(true); expect(pool.parent).toBe(parent);
        if (view !== 'sample') continue;
        const b = new Box3().setFromObject(pool), visible: Mesh[] = [];
        scene.traverseVisible(object => { if (object instanceof Mesh && !object.userData.annotation) visible.push(object); });
        for (const fx of [.1, .5, .9]) for (const fz of [.1, .5, .9]) {
          const point = new Vector3(b.min.x + fx * (b.max.x - b.min.x), b.max.y, b.min.z + fz * (b.max.z - b.min.z)), ndc = point.project(camera), ray = new Raycaster();
          ray.setFromCamera(new Vector2(ndc.x, ndc.y), camera); ray.near = camera.near; ray.far = camera.far;
          expect(Math.abs(ndc.x)).toBeLessThan(1); expect(Math.abs(ndc.y)).toBeLessThan(1); expect(Math.abs(ndc.z)).toBeLessThan(1);
          const hit = ray.intersectObjects(visible, false)[0]?.object;
          expect(hit?.uuid, `same-fluid visibility at ${elapsed}s ${fx}/${fz}: ${hit?.name}`).toBe(pool.uuid);
        }
        const projectedMin = new Vector3(b.min.x, b.max.y, b.min.z).project(camera), projectedMax = new Vector3(b.max.x, b.max.y, b.max.z).project(camera);
        expect(Math.abs((projectedMax.x - projectedMin.x) * 380 * (projectedMax.y - projectedMin.y) * 220)).toBeGreaterThan(4);
      }
    }
    const verifying = advanceLfRefining(running, 11), done = confirmLfRefining(verifying, { bindingKey: verifying.bindingKey, epoch: verifying.epoch, preserved: true });
    viewport.apply({ ...context, snapshot: { ...lf, refining: { state: done, view: 'sample', focused: true } } });
    expect(JSON.parse(canvas.dataset.lfRefiningObservation ?? '{}')).toMatchObject({ next_equipment_id: 'CAST-SLAB', physical_handoff: 'PENDING', quantities: { lf: 1, transit: 0, cast: 0 } });
    viewport.apply({ ...context, bofState: f.initial, snapshot: { ...lf, refining: { state: done, view: 'sample', focused: true } } });
    expect(canvas.dataset.lfRefiningObservation).toBeUndefined(); expect(canvas.dataset.lfRefiningActive).toBe('false');
    expect(scene.getObjectByName('lfRefiningLocalCirculation')).toBeUndefined(); expect(pool.parent).toBe(f.process.group);
    expect(onReceipt.mock.calls.filter(([, reason]) => reason)).toEqual([]); expect(onRefiningReceipt.mock.calls.filter(([, reason]) => reason)).toEqual([]);
  } finally { viewport.dispose(); controls.dispose(); f.process.dispose(); }
});
