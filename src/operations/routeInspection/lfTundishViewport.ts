import { Box3, Vector3 } from 'three';
import type { OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { FirstLadleLfScene } from './firstLadleLfScene';
import type { LfRefiningScene } from './lfRefiningScene';
import type { LfRefiningState } from './lfRefiningState';
import type { LfTundishOwner, LfTundishReceipt } from './lfTundishBinding';
import { lfTundishBindingKey } from './lfTundishBinding';
import { createLfTundishScene } from './lfTundishScene';
import type { LfTundishScene } from './lfTundishScene';
import type { LfTundishState, LfTundishView } from './lfTundishState';
import { createCastMoldViewport } from './castMoldViewport';
import type { CastMoldCallbacks, CastMoldSnapshot } from './castMoldViewport';

export type LfTundishSnapshot = { readonly state: LfTundishState; readonly view: LfTundishView; readonly focused: boolean; readonly castMold?: CastMoldSnapshot };
export type LfTundishCallbacks = {
  readonly onReceipt: (receipt: LfTundishReceipt | null, reason: string, owner: LfTundishOwner) => void;
  readonly onComplete: (proof: { readonly bindingKey: string; readonly epoch: number; readonly received: boolean }, owner: LfTundishOwner) => void;
  readonly castMold?: CastMoldCallbacks;
};
type Surface = { readonly scene: Scene; readonly camera: OrthographicCamera; readonly controls: OrbitControls; readonly canvas: HTMLCanvasElement };
type Context = { readonly dock: FirstLadleLfScene; readonly refining: LfRefiningScene; readonly refiningState: LfRefiningState; readonly snapshot: LfTundishSnapshot; readonly active: boolean; readonly width: number; readonly height: number };
export function createLfTundishViewport(surface: Surface, callbacks: LfTundishCallbacks) {
  const { scene, camera, controls, canvas } = surface, mold = callbacks.castMold ? createCastMoldViewport(surface, callbacks.castMold) : null;
  let layer: LfTundishScene | null = null, key = '', binding: LfRefiningScene | null = null, epoch = -1;
  const clear = () => { mold?.invalidate(); layer?.dispose(); layer = null; binding = null; key = ''; epoch = -1; delete canvas.dataset.lfTundishObservation; canvas.dataset.lfTundishActive = 'false'; delete canvas.dataset.lfTundishStage; delete canvas.dataset.lfTundishStatus; };
  return {
    apply: ({ dock, refining, refiningState, snapshot, active, width, height }: Context): boolean => {
      const owner = { refiningBindingKey: refiningState.bindingKey, refiningEpoch: refiningState.epoch };
      if (refiningState.stage !== 'refined' || refiningState.status !== 'finished') { if (layer) { clear(); callbacks.onReceipt(null, '', owner); } return false; }
      try {
        const nextKey = `${refiningState.bindingKey}:${refiningState.epoch}`;
        if (key !== nextKey || binding !== refining) { clear(); layer = createLfTundishScene(dock, refining, refiningState, scene); layer.prepare(false); scene.add(layer.group); key = nextKey; binding = refining; callbacks.onReceipt(layer.receipt, '', owner); }
        if (!layer || snapshot.state.bindingKey !== lfTundishBindingKey(layer.receipt)) return false;
        if (snapshot.state.status !== 'finished') mold?.invalidate();
        if (epoch !== -1 && epoch !== snapshot.state.epoch) { mold?.invalidate(); layer.reset(); } epoch = snapshot.state.epoch;
        const focused = active && snapshot.focused, visible = active && snapshot.view !== 'source';
        const observation = layer.apply(snapshot.state, visible);
        if (focused) {
          const view = snapshot.view, vessel = new Box3().setFromObject(dock.vessel), receiver = layer.source.contacts[12]?.point_m ?? [538.65, 5.980000019, 10];
          const bounds = view === 'source' ? new Box3().setFromObject(layer.source.root) : view === 'route' ? new Box3().setFromObject(layer.hardware.group) : view === 'pickup' ? new Box3(new Vector3(227.50, .15, 9.15), new Vector3(231, 7.18, 10.35)) : view === 'receiver' ? new Box3(new Vector3(receiver[0] - .065, receiver[1] - .002, receiver[2] - .065), new Vector3(receiver[0] + .065, receiver[1] + .01, receiver[2] + .065)) : view === 'pour' ? new Box3(new Vector3(538.36, 5.975, 9.87), new Vector3(538.83, 7.16, 10.17)) : vessel.union(new Box3().setFromObject(layer.hardware.cradle));
          const target = bounds.getCenter(new Vector3()), offset = view === 'source' ? new Vector3(-8, 6, 10) : view === 'route' ? new Vector3(0, 18, 40) : view === 'pickup' ? new Vector3(4, 7, 10) : view === 'receiver' ? new Vector3(.008, .5, .012) : view === 'pour' ? new Vector3(.22, 2.2, .45) : new Vector3(.035, .60, .045);
          camera.zoom = 1; camera.up.set(0, 1, 0); camera.near = .001; camera.far = view === 'route' ? 1000 : view === 'source' ? 100 : view === 'receiver' ? 5 : 30; camera.position.copy(target).add(offset); controls.target.copy(target); camera.lookAt(target); camera.updateMatrixWorld(true);
          let half = 0;
          for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) { const p = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse); half = Math.max(half, Math.abs(p.y), Math.abs(p.x) * height / Math.max(1, width)); }
          camera.top = Math.max(.035, half) * 1.15; camera.bottom = -camera.top; camera.right = camera.top * width / Math.max(1, height); camera.left = -camera.right; camera.updateProjectionMatrix();
          canvas.setAttribute('aria-label', view === 'receiver' ? '원본 턴디시 내부 바닥 위 같은 8mL · 최대 깊이 0.8mm 실제 액면' : '같은 정련 용강의 LF 인출·새 운반장치·열린 입술 주입·원본 턴디시 수신');
        }
        canvas.dataset.lfTundishActive = String(visible && focused); canvas.dataset.lfTundishStage = snapshot.state.stage; canvas.dataset.lfTundishStatus = snapshot.state.status;
        canvas.dataset.lfTundishObservation = JSON.stringify({ ...observation, focused, view: snapshot.view, camera: { stage: `lf-tundish-${snapshot.view}`, position_m: camera.position.toArray(), target_m: controls.target.toArray(), vertical_m: camera.top - camera.bottom, near_m: camera.near, far_m: camera.far } });
        if (focused && visible && snapshot.state.status === 'verifying') callbacks.onComplete({ bindingKey: snapshot.state.bindingKey, epoch: snapshot.state.epoch, received: observation.receipt_verified }, owner);
        const moldFocused = mold && snapshot.castMold ? mold.apply({ tundish: layer, tundishState: snapshot.state, snapshot: snapshot.castMold, active: visible, width, height }) : false;
        if (snapshot.castMold) canvas.dataset.lfTundishObservation = JSON.stringify({ ...layer.observe(), focused, view: snapshot.view, camera: { stage: moldFocused ? `cast-mold-${snapshot.castMold.view}` : `lf-tundish-${snapshot.view}`, position_m: camera.position.toArray(), target_m: controls.target.toArray(), vertical_m: camera.top - camera.bottom, near_m: camera.near, far_m: camera.far } });
        return focused || moldFocused;
      } catch (error: unknown) {
        layer?.prepare(false); canvas.dataset.lfTundishActive = 'false'; delete canvas.dataset.lfTundishObservation;
        callbacks.onReceipt(null, error instanceof Error ? error.message : '원본 턴디시·같은 용강 인계 확인 실패', owner); return false;
      }
    },
    invalidate: clear,
    dispose: clear,
  };
}
