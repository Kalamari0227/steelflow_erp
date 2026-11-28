import { Mesh, OrthographicCamera, Raycaster, Scene, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { expect, it } from 'vitest';
import { lfTundishTestFixture } from './lfTundishTestFixture';
import { createLfTundishViewport } from './lfTundishViewport';
import { lfTundishBindingKey } from './lfTundishBinding';
import type { LfTundishReceipt } from './lfTundishBinding';
import { advanceLfTundish, initialLfTundishState, startLfTundish } from './lfTundishState';
import { initialLfRefiningState } from './lfRefiningState';

it('frames actual original floor liquid in normal Three camera and removes custody and receipt on upstream reset', async () => {
  const f = await lfTundishTestFixture(); f.transfer.dispose();
  const scene = new Scene(); scene.add(f.world); const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas);
  const receipts: LfTundishReceipt[] = [], errors: string[] = [];
  const viewport = createLfTundishViewport({ scene, camera, canvas, controls }, { onReceipt: (receipt, reason) => { if (receipt) receipts.push(receipt); if (reason) errors.push(reason); }, onComplete: () => undefined });
  const context = { dock: f.dock, refining: f.layer, refiningState: f.refined, active: true, width: 760, height: 440 };
  try {
    viewport.apply({ ...context, snapshot: { state: initialLfTundishState(), view: 'follow', focused: false } });
    const receipt = receipts[0]; if (!receipt) throw new Error('Actual geometry receipt required');
    const state = startLfTundish(initialLfTundishState(lfTundishBindingKey(receipt), 9), true);
    for (const time of [0, 2, 5, 8, 13, 37, 41, 44, 48, 52.2, 56]) {
      viewport.apply({ ...context, snapshot: { state: advanceLfTundish(state, time), view: time >= 44 ? 'pour' : 'follow', focused: true } });
      expect(errors).toEqual([]);
      if (time <= 13) {
        viewport.apply({ ...context, snapshot: { state: advanceLfTundish(state, time), view: 'pickup', focused: true } });
        const parts: Mesh[] = [];
        for (const name of ['lfTundishRailTrolley', 'lfTundishHoistAndCrossSlide']) scene.getObjectByName(name)?.traverse(object => { if (object instanceof Mesh) parts.push(object); });
        for (const side of [-1, 1]) { const chain = scene.getObjectByName(`lfTundish:hoistChain:${side}`); if (chain instanceof Mesh) parts.push(chain); }
        parts.push(...f.dock.vessel.children.filter((object): object is Mesh => object instanceof Mesh));
        expect(parts.length).toBeGreaterThan(20);
        for (const mesh of parts) {
          const p = mesh.geometry.getAttribute('position');
          for (let i = 0; i < p.count; i++) {
            const projected = new Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).project(camera);
            expect(Math.abs(projected.x)).toBeLessThanOrEqual(1); expect(Math.abs(projected.y)).toBeLessThanOrEqual(1); expect(Math.abs(projected.z)).toBeLessThanOrEqual(1);
          }
        }
        viewport.apply({ ...context, snapshot: { state: advanceLfTundish(state, time), view: 'follow', focused: true } });
      }
      const observation = JSON.parse(canvas.dataset.lfTundishObservation ?? '{}');
      expect(observation.total_mesh_volume_m3).toBeCloseTo(8e-6, 10);
      expect(observation.support.valid).toBe(true);
      if (time < 41) {
        const fluid = scene.getObjectByProperty('uuid', observation.material.mesh_uuid), physical: Mesh[] = [];
        scene.traverseVisible(object => { if (object instanceof Mesh && !object.userData.annotation) physical.push(object); });
        const matrix = fluid?.matrixWorld; if (!matrix) throw new Error('Same actual fluid required');
        for (const x of [-.02, 0, .02]) for (const z of [-.02, 0, .02]) {
          const point = new Vector3(x, .021250000000000005, z).applyMatrix4(f.dock.vessel.matrixWorld).project(camera), ray = new Raycaster(); ray.setFromCamera(new Vector2(point.x, point.y), camera); ray.near = camera.near; ray.far = camera.far;
          expect(ray.intersectObjects(physical, false)[0]?.object.uuid, `same fluid visible at ${time}`).toBe(fluid.uuid);
        }
      }
    }
    const final = advanceLfTundish(state, 1000);
    viewport.apply({ ...context, snapshot: { state: final, view: 'receiver', focused: true } });
    const o = JSON.parse(canvas.dataset.lfTundishObservation ?? '{}'), pool = scene.getObjectByProperty('uuid', o.receiver.pool.mesh_uuid), meshes: Mesh[] = [];
    scene.traverseVisible(object => { if (object instanceof Mesh && !object.userData.annotation) meshes.push(object); });
    for (const x of [538.62, 538.65, 538.68]) for (const z of [9.97, 10, 10.03]) {
      const p = new Vector3(x, 5.980800019073486, z).project(camera), ray = new Raycaster(); ray.setFromCamera(new Vector2(p.x, p.y), camera); ray.near = camera.near; ray.far = camera.far;
      expect(Math.abs(p.x)).toBeLessThan(1); expect(Math.abs(p.y)).toBeLessThan(1);
      expect(ray.intersectObjects(meshes, false)[0]?.object.uuid).toBe(pool?.uuid);
    }
    viewport.apply({ ...context, refiningState: initialLfRefiningState('', f.refined.epoch + 1), snapshot: { state: final, view: 'receiver', focused: true } });
    expect(canvas.dataset.lfTundishObservation).toBeUndefined(); expect(canvas.dataset.lfTundishActive).toBe('false'); expect(f.dock.observe().docking_verified).toBe(true); expect(scene.getObjectByName('lfTundishSameSampleTransfer')).toBeUndefined();
  } finally { viewport.dispose(); controls.dispose(); f.cleanup(); }
});
