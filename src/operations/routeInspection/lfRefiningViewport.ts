import { Box3, Vector3 } from 'three';
import type { OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { FirstLadleLfScene } from './firstLadleLfScene';
import type { FirstLadleLfState } from './firstLadleLfState';
import type { LfRefiningNative } from './lfRefiningNative';
import type { LfRefiningOwner, LfRefiningReceipt } from './lfRefiningBinding';
import { lfRefiningBindingKey } from './lfRefiningBinding';
import { createLfRefiningScene } from './lfRefiningScene';
import type { LfRefiningScene } from './lfRefiningScene';
import type { LfRefiningState, LfRefiningView } from './lfRefiningState';
import { createLfTundishViewport } from './lfTundishViewport';
import type { LfTundishCallbacks, LfTundishSnapshot } from './lfTundishViewport';

export type LfRefiningSnapshot = { readonly state: LfRefiningState; readonly view: LfRefiningView; readonly focused: boolean; readonly tundish?: LfTundishSnapshot };
export type LfRefiningCallbacks = {
  readonly onReceipt: (receipt: LfRefiningReceipt | null, reason: string, owner: LfRefiningOwner) => void;
  readonly onComplete: (proof: { readonly bindingKey: string; readonly epoch: number; readonly preserved: boolean }, owner: LfRefiningOwner) => void;
  readonly tundish?: LfTundishCallbacks;
};
type Surface = { readonly scene: Scene; readonly camera: OrthographicCamera; readonly controls: OrbitControls; readonly canvas: HTMLCanvasElement };
type Context = { readonly dock: FirstLadleLfScene; readonly lfState: FirstLadleLfState; readonly motion: LfRefiningNative; readonly snapshot: LfRefiningSnapshot; readonly active: boolean; readonly width: number; readonly height: number };
export function createLfRefiningViewport(surface: Surface, callbacks: LfRefiningCallbacks) {
  const { camera, controls, canvas } = surface, tundish = callbacks.tundish ? createLfTundishViewport(surface, callbacks.tundish) : null;
  let layer: LfRefiningScene | null = null, key = '', dockBinding: FirstLadleLfScene | null = null;
  const clear = () => { tundish?.invalidate(); layer?.dispose(); layer = null; dockBinding = null; key = ''; delete canvas.dataset.lfRefiningObservation; canvas.dataset.lfRefiningActive = 'false'; delete canvas.dataset.lfRefiningStage; delete canvas.dataset.lfRefiningStatus; };
  return {
    apply: ({ dock, lfState, motion, snapshot, active, width, height }: Context): boolean => {
      const owner = { lfBindingKey: lfState.bindingKey, lfEpoch: lfState.epoch };
      if (lfState.stage !== 'received' || lfState.status !== 'finished') { if (layer) { clear(); callbacks.onReceipt(null, '', owner); } return false; }
      try {
        const nextKey = `${lfState.bindingKey}:${lfState.epoch}`;
        if (key !== nextKey || dockBinding !== dock) { clear(); layer = createLfRefiningScene(dock, lfState, motion); key = nextKey; dockBinding = dock; callbacks.onReceipt(layer.receipt, '', owner); }
        if (!layer || snapshot.state.bindingKey !== lfRefiningBindingKey(layer.receipt)) return false;
        if (snapshot.state.status !== 'finished') tundish?.invalidate();
        const focused = active && snapshot.focused, visible = active && snapshot.view !== 'source';
        const observation = layer.apply(snapshot.state, visible);
        if (focused) {
          const sample = snapshot.view === 'sample';
          const bounds = sample ? new Box3().setFromObject(dock.vessel) : new Box3().setFromObject(motion.native);
          const target = bounds.getCenter(new Vector3());
          camera.zoom = 1; camera.up.set(0, 1, 0); camera.near = .001; camera.far = 10000;
          camera.position.copy(target).add(sample ? new Vector3(.025, .30, .035) : new Vector3(-7, 5, 10)); controls.target.copy(target); camera.lookAt(target); camera.updateMatrixWorld(true);
          let half = 0;
          for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
            const p = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse); half = Math.max(half, Math.abs(p.y), Math.abs(p.x) * height / Math.max(1, width));
          }
          camera.top = Math.max(.06, half) * 1.3; camera.bottom = -camera.top; camera.right = camera.top * width / Math.max(1, height); camera.left = -camera.right; camera.updateProjectionMatrix();
          canvas.setAttribute('aria-label', sample ? 'LF-A 받침에 유지한 같은 8mL 용강과 신규 국소 순환 표현 · 원본 전극 비접촉' : '원본 LF-A 전극 실제 2.2m 승강 · 같은 용강과 비접촉');
        }
        canvas.dataset.lfRefiningActive = String(visible && focused); canvas.dataset.lfRefiningStage = snapshot.state.stage; canvas.dataset.lfRefiningStatus = snapshot.state.status;
        canvas.dataset.lfRefiningObservation = JSON.stringify({ ...observation, focused, view: snapshot.view, camera: { stage: snapshot.view === 'sample' ? 'lf-refining-same-sample' : snapshot.view === 'native' ? 'lf-refining-native-electrode' : 'lf-refining-source-comparison', position_m: camera.position.toArray(), target_m: controls.target.toArray(), vertical_m: camera.top - camera.bottom, near_m: camera.near, far_m: camera.far } });
        if (focused && visible && snapshot.state.status === 'verifying') callbacks.onComplete({ bindingKey: snapshot.state.bindingKey, epoch: snapshot.state.epoch, preserved: observation.completion_verified }, owner);
        const tundishFocused = tundish && snapshot.tundish ? tundish.apply({ dock, refining: layer, refiningState: snapshot.state, snapshot: snapshot.tundish, active: visible, width, height }) : false;
        return focused || tundishFocused;
      } catch (error: unknown) {
        layer?.prepare(false); canvas.dataset.lfRefiningActive = 'false'; delete canvas.dataset.lfRefiningObservation;
        callbacks.onReceipt(null, error instanceof Error ? error.message : '동일 LF 시료·원본 운동 확인 실패', owner); return false;
      }
    },
    invalidate: clear,
    dispose: clear,
  };
}
