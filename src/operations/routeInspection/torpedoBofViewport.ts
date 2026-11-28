import type { Group, OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BFTappingScene } from './bfTappingScene';
import type { BFTappingState } from './bfTappingState';
import { sampleBFTapping } from './bfTappingState';
import type { PostBFRecord } from './postBFRecord';
import { createTorpedoBofScene, torpedoBofBindingKey } from './torpedoBofScene';
import type { TorpedoBofBinding, TorpedoBofScene } from './torpedoBofScene';
import type { TorpedoBofOwner } from './torpedoBofBinding';
import type { TorpedoBofState, TorpedoBofView } from './torpedoBofState';
import { frameTorpedoBofCamera } from './torpedoBofCamera';
import type { TorpedoBofDetail } from './torpedoBofCamera';
import { loadTorpedoBofSource } from './torpedoBofSource';
import { disposeRouteGroup } from './routeScene';
import { createBofProcessViewport } from './bofProcessViewport';
import type { BofProcessReceiptCallback, BofProcessSnapshot } from './bofProcessViewport';
import type { FirstLadleLfCallbacks } from './firstLadleLfViewport';

export type TorpedoBofSnapshot = { readonly state: TorpedoBofState; readonly view: TorpedoBofView; readonly detail?: TorpedoBofDetail; readonly process?: BofProcessSnapshot };
export type TorpedoBofViewportCallbacks = {
  readonly onReady: (ready: boolean, reason: string, owner: TorpedoBofOwner) => void;
  readonly onBinding: (binding: TorpedoBofBinding | null, owner: TorpedoBofOwner) => void;
  readonly render: () => void;
  readonly onBofReceipt?: BofProcessReceiptCallback;
  readonly firstLadleLf?: FirstLadleLfCallbacks;
};
export function createTorpedoBofViewport(surface: { readonly scene: Scene; readonly camera: OrthographicCamera; readonly controls: OrbitControls; readonly canvas: HTMLCanvasElement }, callbacks: TorpedoBofViewportCallbacks) {
  let source: Group | null = null, layer: TorpedoBofScene | null = null, epoch = -1, closed = false, generation = 0;
  let boundTapping: BFTappingScene | null = null;
  let attempted = '', pending: (() => void) | null = null, abort = new AbortController();
  const { scene, camera, controls, canvas } = surface;
  const process = callbacks.onBofReceipt ? createBofProcessViewport(surface, callbacks.onBofReceipt, callbacks.render, callbacks.firstLadleLf) : null;
  return {
    apply: (context: { readonly record: PostBFRecord | null; readonly tapping: BFTappingScene | null; readonly tappingState: BFTappingState; readonly sampleId: string; readonly snapshot: TorpedoBofSnapshot; readonly active: boolean; readonly width: number; readonly height: number }) => {
      const { record, tapping, tappingState, snapshot, active, width, height } = context;
      const contextKey = record ? `${record.product_id}:${record.route_id}:${record.branch_id}:${record.bf.sha256}:${record.bof.sha256}` : '';
      const owner = { contextKey, tappingEpoch: tappingState.epoch };
      const processOwner = { ...owner, torpedoEpoch: snapshot.state.epoch };
      canvas.dataset.torpedoBofSourceVisible = 'false'; canvas.dataset.torpedoBofActive = 'false';
      if (!record || !tapping || tapping.observe().original_source.sha256 !== record.bf.sha256) {
        process?.invalidate(processOwner);
        layer?.setActive(false); callbacks.onReady(false, record && tapping ? 'BF 원본 바인딩이 달라 이송을 보류합니다.' : '', owner); return false;
      }
      const update = () => {
        if (closed || !tapping || !source || !record) return;
        if (layer && (epoch !== tappingState.epoch || boundTapping !== tapping)) { process?.invalidate(processOwner); layer.dispose(); layer = null; callbacks.onReady(false, '', owner); }
        if (!layer) {
          try {
            const original = tapping.observe();
            const binding: TorpedoBofBinding = { sample_uuid: original.sample_uuid, parent_uuid: original.original_sample_parent_uuid, sample_id: context.sampleId, product_id: record.product_id, route_id: record.route_id, branch_id: record.branch_id, tapping_epoch: tappingState.epoch, source_bf_sha256: record.bf.sha256, source_bof_sha256: record.bof.sha256 };
            layer = createTorpedoBofScene(tapping, source, binding); epoch = tappingState.epoch; boundTapping = tapping; scene.add(layer.group);
            callbacks.onBinding(binding, owner); callbacks.onReady(true, '', owner);
          } catch (error: unknown) { callbacks.onReady(false, error instanceof Error ? error.message : '이송 장치를 확인하지 못했습니다.', owner); return; }
        }
        const bound = snapshot.state.bindingKey === torpedoBofBindingKey(layer.binding), visible = active && snapshot.view !== 'source';
        layer.setActive(visible && bound);
        canvas.dataset.torpedoBofSourceVisible = String(visible && bound);
        if (!bound) { process?.invalidate(processOwner); canvas.dataset.torpedoBofActive = 'false'; return; }
        const processActive = snapshot.process && process ? process.apply({ transport: layer, torpedo: snapshot.state, owner: processOwner, snapshot: snapshot.process, active: visible && bound, width, height }) : false;
        const geometry = layer.apply(snapshot.state, sampleBFTapping(tappingState).received);
        const focus = visible && snapshot.state.stage !== 'waiting-load';
        const cameraObservation = focus && !processActive ? frameTorpedoBofCamera(camera, controls, { layer, state: snapshot.state, view: snapshot.view, detail: snapshot.detail, width, height }) : null;
        canvas.dataset.torpedoBofActive = String(focus);
        canvas.dataset.torpedoBofStage = snapshot.state.stage;
        canvas.dataset.torpedoBofCarUuid = geometry.car_uuid; canvas.dataset.torpedoBofBindingKey = geometry.binding_key;
        canvas.dataset.torpedoBofQuantities = JSON.stringify(geometry.quantities);
        canvas.dataset.torpedoBofObservation = JSON.stringify({ ...geometry, camera: cameraObservation });
        if (focus && !processActive) canvas.setAttribute('aria-label', snapshot.view === 'discharge' ? '실제 원본 BOF 개구·내부 바닥으로 같은 용탕 배출 · 출구·낙하·웅덩이 관찰단면' : '동일 토페도 수신 대차의 지지된 BF-A→BOF-A 이동과 같은 빈 차 복귀');
      };
      pending = update;
      const key = `${contextKey}:${tappingState.epoch}`;
      if (record && tapping && attempted !== key) {
        attempted = key; const run = ++generation; abort.abort(); abort = new AbortController(); callbacks.onReady(false, '', owner);
        process?.invalidate(processOwner); layer?.dispose(); layer = null;
        if (source) { source.removeFromParent(); disposeRouteGroup(source); source = null; }
        void loadTorpedoBofSource(record, abort.signal).then(loaded => {
          if (closed || run !== generation) { disposeRouteGroup(loaded); return; }
          source = loaded; scene.add(loaded); pending?.(); callbacks.render();
        }).catch((error: unknown) => { if (!closed && run === generation) callbacks.onReady(false, error instanceof Error ? error.message : 'BOF 원본을 읽지 못했습니다.', owner); });
      }
      update();
      return canvas.dataset.torpedoBofActive === 'true';
    },
    dispose: () => { closed = true; generation++; abort.abort(); process?.dispose(); layer?.dispose(); if (source) { source.removeFromParent(); disposeRouteGroup(source); } },
  };
}
