import { Box3, Mesh, Vector3 } from 'three';
import type { Group, OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BofProcessScene } from './bofProcessScene';
import type { BofProcessState } from './bofProcessState';
import type { FirstLadleLfOwner, FirstLadleLfReceipt } from './firstLadleLfBinding';
import { firstLadleLfBindingKey } from './firstLadleLfBinding';
import type { FirstLadleLfState, FirstLadleLfView } from './firstLadleLfState';
import { createFirstLadleLfScene } from './firstLadleLfScene';
import type { FirstLadleLfScene } from './firstLadleLfScene';
import { loadFirstLadleLfSource } from './firstLadleLfSource';
import type { FirstLadleLfSource } from './firstLadleLfSource';
import { disposeRouteGroup } from './routeScene';
import { createLfRefiningNative } from './lfRefiningNative';
import type { LfRefiningNative } from './lfRefiningNative';
import { createLfRefiningViewport } from './lfRefiningViewport';
import type { LfRefiningCallbacks, LfRefiningSnapshot } from './lfRefiningViewport';

export type FirstLadleLfSnapshot = { readonly state: FirstLadleLfState; readonly view: FirstLadleLfView; readonly focused: boolean; readonly refining?: LfRefiningSnapshot };
export type FirstLadleLfCallbacks = {
  readonly onReceipt: (receipt: FirstLadleLfReceipt | null, reason: string, owner: FirstLadleLfOwner) => void;
  readonly onDocked: (proof: { readonly bindingKey: string; readonly epoch: number; readonly docked: boolean }, owner: FirstLadleLfOwner) => void;
  readonly refining?: LfRefiningCallbacks;
};
type Surface = { readonly scene: Scene; readonly camera: OrthographicCamera; readonly controls: OrbitControls; readonly canvas: HTMLCanvasElement };
type Context = { readonly process: BofProcessScene; readonly bofState: BofProcessState; readonly snapshot: FirstLadleLfSnapshot; readonly active: boolean; readonly width: number; readonly height: number };
export function createFirstLadleLfViewport(surface: Surface, callbacks: FirstLadleLfCallbacks, render: () => void) {
  const { scene, camera, controls, canvas } = surface;
  const refining = callbacks.refining ? createLfRefiningViewport(surface, callbacks.refining) : null;
  let motion: LfRefiningNative | null = null;
  let layer: FirstLadleLfScene | null = null, native: Group | null = null, source: FirstLadleLfSource | null = null, key = '', generation = 0, closed = false, abort = new AbortController(), boundProcess: BofProcessScene | null = null, pending: (() => boolean) | null = null;
  const clear = () => { refining?.invalidate(); layer?.dispose(); layer = null; motion?.dispose(); motion = null; if (native) { native.removeFromParent(); disposeRouteGroup(native); native = null; } source = null; boundProcess = null; delete canvas.dataset.firstLadleLfObservation; canvas.dataset.firstLadleLfActive = 'false'; };
  return {
    apply: (context: Context): boolean => {
      const { process, bofState, snapshot, active, width, height } = context, owner = { processBindingKey: bofState.bindingKey, bofEpoch: bofState.epoch }, nextKey = `${bofState.bindingKey}:${bofState.epoch}`;
      if (bofState.stage !== 'received' || bofState.status !== 'finished') {
        if (key) { generation++; abort.abort(); key = ''; clear(); callbacks.onReceipt(null, '', owner); }
        return false;
      }
      const update = () => {
        if (closed || !source || !native) return false;
        try {
          if (!layer) { layer = createFirstLadleLfScene(process, bofState, native, scene, motion ?? undefined); scene.add(layer.group); boundProcess = process; callbacks.onReceipt(layer.receipt, '', owner); }
          const bound = snapshot.state.bindingKey === firstLadleLfBindingKey(layer.receipt), focused = bound && active && snapshot.focused;
          const visible = bound && active && snapshot.view !== 'source'; layer.prepare(visible);
          if (!bound) return false;
          const observation = layer.apply(snapshot.state, visible);
          let stage = 'unfocused';
          if (focused) {
            const p = layer.vessel.position, view = snapshot.view;
            const bounds = view === 'source' ? new Box3().setFromObject(native) : view === 'route' ? new Box3(new Vector3(173, 0, 6), new Vector3(235, 10.5, 14)) : view === 'dock' ? new Box3(new Vector3(230.1, .15, 8.75), new Vector3(231.1, 1.15, 11.2)) : view === 'pickup' ? new Box3(new Vector3(178.20, .15, 8.70), new Vector3(178.85, .90, 9.73)) : new Box3().setFromObject(layer.hardware.cart).union(new Box3().setFromObject(layer.vessel));
            const target = view === 'follow' ? new Vector3(p.x + .10, p.y + .025, p.z - .20) : bounds.getCenter(new Vector3());
            const offset = view === 'source' ? new Vector3(-7, 4, 10) : view === 'route' ? new Vector3(0, 12, 24) : view === 'dock' ? new Vector3(.08, .60, .12) : new Vector3(.04, .30, .06);
            camera.zoom = 1; camera.up.set(0, 1, 0); camera.near = .001; camera.far = 10000; camera.position.copy(target).add(offset); controls.target.copy(target); camera.lookAt(target); camera.updateMatrixWorld(true);
            let half = 0;
            for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
              const point = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse); half = Math.max(half, Math.abs(point.y), Math.abs(point.x) * height / Math.max(1, width));
            }
            camera.top = Math.max(.07, half) * 1.2; camera.bottom = -camera.top; camera.right = camera.top * width / Math.max(1, height); camera.left = -camera.right; camera.updateProjectionMatrix();
            stage = view === 'source' ? 'lf-original-context' : view === 'route' ? 'first-ladle-route' : view === 'dock' ? 'lf-dock-contact' : view === 'pickup' ? 'first-ladle-pickup' : 'first-ladle-follow';
            canvas.setAttribute('aria-label', view === 'source' ? '원본 LF-A 외형·전극·cradle 비교' : '같은 첫 래들·8mL 용강의 연속 지지 이송과 원본 LF-A 신규 받침 안착');
          }
          canvas.dataset.firstLadleLfActive = String(visible); canvas.dataset.firstLadleLfStage = snapshot.state.stage; canvas.dataset.firstLadleLfStatus = snapshot.state.status;
          canvas.dataset.firstLadleLfObservation = JSON.stringify({ ...observation, source, focused, view: snapshot.view, can_start: snapshot.state.status === 'ready' || snapshot.state.status === 'paused', camera: { stage, position_m: camera.position.toArray(), target_m: controls.target.toArray(), vertical_m: camera.top - camera.bottom, near_m: camera.near, far_m: camera.far } });
          if (visible && snapshot.state.status === 'verifying') callbacks.onDocked({ bindingKey: snapshot.state.bindingKey, epoch: snapshot.state.epoch, docked: observation.docking_verified }, owner);
          const refiningFocused = refining && snapshot.refining && motion && source.refining_next?.equipment_id === 'CAST-SLAB' ? refining.apply({ dock: layer, lfState: snapshot.state, motion, snapshot: snapshot.refining, active: visible, width, height }) : false;
          return focused || refiningFocused;
        } catch (error: unknown) {
          layer?.prepare(false); callbacks.onReceipt(null, error instanceof Error ? error.message : 'LF 실제 기하·지지를 확인하지 못했습니다.', owner); canvas.dataset.firstLadleLfActive = 'false'; return false;
        }
      };
      pending = update;
      if (key !== nextKey || boundProcess && boundProcess !== process) {
        key = nextKey; const run = ++generation; abort.abort(); abort = new AbortController(); clear(); callbacks.onReceipt(null, '', owner);
        void loadFirstLadleLfSource(process.receipt.binding.product_id, abort.signal).then(loaded => {
          if (closed || run !== generation) { disposeRouteGroup(loaded.native); return; }
          source = loaded.source; native = loaded.native; scene.add(native); motion = createLfRefiningNative(native, loaded.animations); pending?.(); render();
        }).catch((error: unknown) => { if (!closed && run === generation) callbacks.onReceipt(null, error instanceof Error ? error.message : 'LF 원본 자료 확인 실패', owner); });
      }
      return update();
    },
    invalidate: () => { generation++; abort.abort(); key = ''; clear(); },
    dispose: () => { closed = true; generation++; abort.abort(); clear(); },
  };
}
export function syncFirstLadleLfProxy(context: Group, scene: Scene) {
  const native = scene.getObjectByName('firstLadleLfOriginalLF'), visible = native?.visible ?? false;
  for (const child of context.children) if (child instanceof Mesh && child.userData.footprintId === 'fp:LF-A') child.visible = !visible;
}
