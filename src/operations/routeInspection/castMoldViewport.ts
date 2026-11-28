import { Box3, Vector3 } from 'three';
import type { OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { LfTundishScene } from './lfTundishScene';
import type { LfTundishState } from './lfTundishState';
import { castMoldBindingKey } from './castMoldBinding';
import type { CastMoldOwner, CastMoldReceipt } from './castMoldBinding';
import { createCastMoldScene } from './castMoldScene';
import type { CastMoldScene } from './castMoldScene';
import type { CastMoldState, CastMoldView } from './castMoldState';
import { CAST_MOLD_DESIGN as d } from './castMoldDesign';
import { createCastStrandViewport } from './castStrandViewport';
import type { CastStrandCallbacks, CastStrandSnapshot } from './castStrandViewport';

export type CastMoldSnapshot = { readonly state: CastMoldState; readonly view: CastMoldView; readonly focused: boolean; readonly castStrand?: CastStrandSnapshot };
export type CastMoldCallbacks = {
  readonly onReceipt: (receipt: CastMoldReceipt | null, reason: string, owner: CastMoldOwner) => void;
  readonly onComplete: (proof: { readonly bindingKey: string; readonly epoch: number; readonly received: boolean }, owner: CastMoldOwner) => void;
  readonly castStrand?: CastStrandCallbacks;
};
type Surface = { readonly scene: Scene; readonly camera: OrthographicCamera; readonly controls: OrbitControls; readonly canvas: HTMLCanvasElement };
type Context = { readonly tundish: LfTundishScene; readonly tundishState: LfTundishState; readonly snapshot: CastMoldSnapshot; readonly active: boolean; readonly width: number; readonly height: number };
export function createCastMoldViewport({ scene, camera, controls, canvas }: Surface, callbacks: CastMoldCallbacks) {
  const strand = callbacks.castStrand ? createCastStrandViewport({ scene, camera, controls, canvas }, callbacks.castStrand) : null;
  let layer: CastMoldScene | null = null, binding: LfTundishScene | null = null, key = '', epoch = -1;
  const clear = () => { strand?.invalidate(); layer?.dispose(); layer = null; binding = null; key = ''; epoch = -1; canvas.dataset.castMoldActive = 'false'; delete canvas.dataset.castMoldObservation; delete canvas.dataset.castMoldStage; delete canvas.dataset.castMoldStatus; };
  return {
    apply: ({ tundish, tundishState, snapshot, active, width, height }: Context): boolean => {
      const owner = { tundishBindingKey: tundishState.bindingKey, tundishEpoch: tundishState.epoch };
      if (tundishState.status !== 'finished' || tundishState.stage !== 'received') { if (layer) { clear(); callbacks.onReceipt(null, '', owner); } return false; }
      try {
        const nextKey = `${tundishState.bindingKey}:${tundishState.epoch}`;
        if (key !== nextKey || binding !== tundish) { clear(); layer = createCastMoldScene(tundish, tundishState, scene); scene.add(layer.group, layer.comparison); key = nextKey; binding = tundish; callbacks.onReceipt(layer.receipt, '', owner); }
        if (!layer || snapshot.state.bindingKey !== castMoldBindingKey(layer.receipt)) return false;
        if (snapshot.state.status !== 'finished') strand?.invalidate();
        if (epoch !== -1 && epoch !== snapshot.state.epoch) { strand?.invalidate(); layer.reset(); } epoch = snapshot.state.epoch;
        const focused = active && snapshot.focused, displayView = focused ? snapshot.view : 'follow', observation = layer.apply(snapshot.state, active && snapshot.focused || active && snapshot.state.stage !== 'ready', displayView);
        if (focused) {
          const view = snapshot.view;
          const bounds = view === 'source' ? new Box3(new Vector3(537.35, 4.6, 8.9), new Vector3(539.80, 6.75, 11.1)) : view === 'nozzle' ? new Box3(new Vector3(d.nozzle_x - .055, 5.35, d.z - .055), new Vector3(d.nozzle_x + .055, 5.88, d.z + .055)) : view === 'feed' ? new Box3(new Vector3(538.40, d.floor_y - .005, 9.84), new Vector3(539.05, d.floor_y + .04, 10.16)) : view === 'receiver' ? new Box3(new Vector3(d.nozzle_x - .067, d.support_y - .002, 9.933), new Vector3(d.nozzle_x + .067, d.mold_floor_y + .045, 10.067)) : new Box3(new Vector3(538.34, d.support_y - .01, 9.84), new Vector3(539.05, d.floor_y + .05, 10.16));
          const target = bounds.getCenter(new Vector3()), offset = view === 'source' ? new Vector3(-3, 2, 5) : view === 'feed' ? new Vector3(.06, .65, .20) : view === 'receiver' ? new Vector3(.018, .15, .035) : view === 'nozzle' ? new Vector3(.25, .10, .60) : new Vector3(.07, .10, .6);
          camera.zoom = 1; camera.up.set(0, 1, 0); camera.near = view === 'nozzle' ? .48 : .001; camera.far = view === 'source' ? 100 : view === 'nozzle' ? .85 : 10; camera.position.copy(target).add(offset); controls.target.copy(target); camera.lookAt(target); camera.updateMatrixWorld(true);
          let half = 0;
          for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) { const p = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse); half = Math.max(half, Math.abs(p.y), Math.abs(p.x) * height / Math.max(1, width)); }
          camera.top = Math.max(.035, half) * 1.12; camera.bottom = -camera.top; camera.right = camera.top * width / Math.max(1, height); camera.left = -camera.right; camera.updateProjectionMatrix();
          canvas.setAttribute('aria-label', view === 'source' ? '원본 CAST-SLAB 고체 SEN 보존 비교 · 금색 별도 중공 설계 +1.15m · 일시정지' : view === 'nozzle' ? '중앙 bore·실제 유한 용강 표시 단면 · 원래 크기·물리 기하 보존' : view === 'section' ? '신규 중공 SEN 단면 표시 · 물리 기하 보존 · 바닥 압송과 같은 용강의 실제 몰드 수신' : view === 'receiver' ? '원본 주형 내부·slide frame에 지지된 새 collector의 같은 8mL LIQUID_STEEL 실제 액면' : '같은 8mL 용강 · 능동 바닥 스위퍼·실제 중공 SEN·원본 주형 내부 collector');
        }
        canvas.dataset.castMoldActive = String(focused && snapshot.view !== 'source'); canvas.dataset.castMoldStage = snapshot.state.stage; canvas.dataset.castMoldStatus = snapshot.state.status;
        canvas.dataset.castMoldObservation = JSON.stringify({ ...observation, focused, view: snapshot.view, display_view: displayView, camera: { stage: `cast-mold-${displayView}`, position_m: camera.position.toArray(), target_m: controls.target.toArray(), vertical_m: camera.top - camera.bottom, near_m: camera.near, far_m: camera.far } });
        if (focused && snapshot.view !== 'source' && snapshot.state.status === 'verifying') callbacks.onComplete({ bindingKey: snapshot.state.bindingKey, epoch: snapshot.state.epoch, received: observation.receipt_verified }, owner);
        const strandFocused = strand && snapshot.castStrand ? strand.apply({ mold: layer, moldState: snapshot.state, snapshot: snapshot.castStrand, active, width, height }) : false;
        if (snapshot.castStrand) canvas.dataset.castMoldObservation = JSON.stringify({ ...layer.observe(), focused, view: snapshot.view, camera: { stage: strandFocused ? `cast-strand-${snapshot.castStrand.view}` : `cast-mold-${displayView}`, position_m: camera.position.toArray(), target_m: controls.target.toArray(), vertical_m: camera.top - camera.bottom, near_m: camera.near, far_m: camera.far } });
        return focused || strandFocused;
      } catch (error: unknown) { layer?.prepare(false); canvas.dataset.castMoldActive = 'false'; delete canvas.dataset.castMoldObservation; callbacks.onReceipt(null, error instanceof Error ? error.message : '같은 용강·실제 몰드 수신 확인 실패', owner); return false; }
    }, invalidate: clear, dispose: clear,
  };
}
