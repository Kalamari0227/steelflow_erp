import { Box3, Vector3 } from 'three';
import type { Mesh, OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { OreHandoffScene } from './oreHandoffScene';
import type { PostBFRecord } from './postBFRecord';
import type { BFTappingState, BFTappingView } from './bfTappingState';
import type { BFTappingBinding } from './useBFTapping';
import { sampleBFTapping } from './bfTappingState';
import { createBFTappingScene } from './bfTappingScene';
import { createTorpedoBofViewport } from './torpedoBofViewport';
import type { TorpedoBofSnapshot, TorpedoBofViewportCallbacks } from './torpedoBofViewport';

export function createBFTappingViewport(scene: Scene, camera: OrthographicCamera, controls: OrbitControls, canvas: HTMLCanvasElement, grain: Mesh, sampleId: string, onReady: (ready: boolean, error?: string) => void, onBinding: (binding: BFTappingBinding | null) => void, transportCallbacks?: TorpedoBofViewportCallbacks) {
  let layer: ReturnType<typeof createBFTappingScene> | null = null, failed = false, lastView = '', wasActive = false;
  let binding: BFTappingBinding | null = null;
  const transport = transportCallbacks ? createTorpedoBofViewport({ scene, camera, controls, canvas }, transportCallbacks) : null;
  return {
    apply: (record: PostBFRecord | null, source: Pick<OreHandoffScene, 'bf'> | null, upstreamFinished: boolean, state: BFTappingState, view: BFTappingView, width: number, height: number, transportSnapshot?: TorpedoBofSnapshot) => {
      const active = upstreamFinished && state.status !== 'ready' && view !== 'source';
      if (!layer && !failed && upstreamFinished && record && source) {
        try {
          if (source.bf.userData.sourceSha256 !== record.bf.sha256) throw new Error('신규 출선 설계의 BF 원본 해시가 일치하지 않습니다.');
          grain.updateWorldMatrix(true, false);
          binding = { sample_uuid: grain.uuid, parent_uuid: grain.parent?.uuid ?? null, sample_id: sampleId, source_bf_sha256: record.bf.sha256, position_m: grain.getWorldPosition(new Vector3()).toArray(), original_volume_m3: .02 ** 3 };
          layer = createBFTappingScene(grain, source.bf); scene.add(layer.group); layer.setActive(false);
          onBinding(binding); onReady(true);
        } catch (reason: unknown) { failed = true; onReady(false, reason instanceof Error ? reason.message : '출선 설계 기하를 확인하지 못했습니다.'); }
      }
      if (layer) {
        if (active !== wasActive) layer.setActive(active);
        if (active) {
          const frame = sampleBFTapping(state);
          layer.apply({ conversion: frame.conversion, released: frame.released, received: frame.received, valve: state.tapOpen ? 1 : 0, quantities: frame.quantities, time_s: state.time_s, outflowAt: frame.outflowAt, cumulativeAt: frame.cumulativeAt, emissionIntervals: state.intervals });
          const designView = view;
          layer.setView(designView);
          const geometry = layer.observe();
          const moving = geometry.material.flow.filter(mesh => mesh.visible);
          const front = [...moving].sort((a, b) => (b.position_m[0] ?? 0) - (a.position_m[0] ?? 0))[0];
          const mouth = geometry.receiver_open_bounds_m;
          const receiving = designView === 'material' && moving.some(mesh => mesh.inventory === 'falling' || mouth.containsPoint(new Vector3(mesh.position_m[0], mouth.max.y, mesh.position_m[2])));
          const cameraStage = designView === 'material' ? receiving ? 'receiving-context' : 'material-closeup' : designView;
          const materialCenter = front ? front.position_m : frame.quantities.received > 0 ? geometry.material.received.position_m : frame.quantities.molten > 0 ? geometry.material.molten.position_m : geometry.material.solid.position_m;
          const bounds = designView === 'material' ? new Box3().setFromCenterAndSize(new Vector3().fromArray(materialCenter), new Vector3(.14, .14, .14)) : layer.focus[designView];
          if (receiving) {
            bounds.copy(mouth);
            const floor = layer.group.getObjectByName('descendingRunnerFloor2'), lip = layer.group.getObjectByName('runnerLining2:1');
            if (floor && lip) {
              const outlet = new Box3().setFromObject(floor), rim = new Box3().setFromObject(lip);
              bounds.expandByPoint(new Vector3(outlet.max.x, rim.max.y, mouth.getCenter(new Vector3()).z));
            }
            for (const part of moving.filter(mesh => mesh.inventory === 'falling')) {
              const actual = layer.group.getObjectByProperty('uuid', part.mesh_uuid);
              if (actual) bounds.union(new Box3().setFromObject(actual));
            }
            bounds.expandByScalar(.03);
          }
          const target = bounds.getCenter(new Vector3());
          const key = `${cameraStage}:${width}:${height}`;
          if (!wasActive || lastView !== key) {
            camera.zoom = 1; camera.up.set(0, 1, 0);
            camera.position.copy(target).add(designView === 'section' ? new Vector3(0, 0, 8) : receiving ? new Vector3(.25, .65, .45) : designView === 'material' ? new Vector3(.02, .45, .15) : new Vector3(5, 4, -3));
            camera.near = designView === 'section' ? 7.965 : .001; camera.far = designView === 'section' ? 8.5 : 10000; controls.target.copy(target); camera.lookAt(target); camera.updateMatrixWorld(true);
            let halfHeight = 0;
            for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
              const point = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
              halfHeight = Math.max(halfHeight, Math.abs(point.y), Math.abs(point.x) * height / Math.max(1, width));
            }
            camera.top = Math.max(.015, halfHeight) * 1.5; camera.bottom = -camera.top;
            camera.right = camera.top * width / Math.max(1, height); camera.left = -camera.right; camera.updateProjectionMatrix();
            lastView = key;
          } else if (designView === 'material') { camera.position.add(target.clone().sub(controls.target)); controls.target.copy(target); camera.lookAt(target); }
          if (designView === 'material' && !receiving) {
            const distance = camera.position.distanceTo(controls.target);
            camera.near = Math.max(.001, distance - .04); camera.far = distance + .08; camera.updateProjectionMatrix();
          }
          canvas.dataset.bfTappingCameraStage = cameraStage;
          canvas.dataset.bfTappingObservation = JSON.stringify({ active: true, authority: 'local_design', live_execution: false, scene_uuid: scene.uuid, epoch: state.epoch, time_s: state.time_s, binding, quantities: frame.quantities, material_form: frame.conversion === 1 ? 'HOT_METAL' : frame.conversion > 0 ? 'ORE+HOT_METAL' : 'ORE', camera: { stage: cameraStage, position_m: camera.position.toArray(), target_m: controls.target.toArray(), near_m: camera.near, far_m: camera.far, vertical_m: (camera.top - camera.bottom) / camera.zoom }, geometry });
          canvas.setAttribute('aria-label', receiving ? '실물 수신 구간 · 출구·전체 낙하·열린 입구·수신 웅덩이 함께 보기' : designView === 'material' ? '재료 관찰용 광학 단면 · 실물 크기의 원료·용탕·유로 선단·수신 웅덩이' : '신규 설계 · 같은 원료의 용해와 고로 관통 출구·하향 유로·열린 토페도 수신기');
        } else {
          canvas.dataset.bfTappingCameraStage = 'source';
          if (wasActive) { camera.near = .001; camera.far = 10000; camera.updateProjectionMatrix(); }
          canvas.dataset.bfTappingObservation = JSON.stringify({ active: false, authority: 'local_design', live_execution: false, scene_uuid: scene.uuid, epoch: state.epoch, time_s: state.time_s, binding, quantities: sampleBFTapping(state).quantities, geometry: layer.observe() });
        }
      }
      canvas.dataset.bfTappingActive = String(active && layer !== null);
      canvas.dataset.bfTappingView = view; canvas.dataset.bfTappingTimeS = String(state.time_s);
      canvas.dataset.bfTappingStatus = state.status;
      canvas.dataset.bfTappingQuantities = JSON.stringify(sampleBFTapping(state).quantities);
      if (transport && transportSnapshot) {
        transport.apply({ record, tapping: layer, tappingState: state, sampleId, snapshot: transportSnapshot, active: active && layer !== null, width, height });
        if (layer && canvas.dataset.bfTappingObservation) {
          const observation: Record<string, unknown> = JSON.parse(canvas.dataset.bfTappingObservation);
          canvas.dataset.bfTappingObservation = JSON.stringify({ ...observation, geometry: layer.observe(), transport_active: canvas.dataset.torpedoBofActive === 'true' });
        }
      }
      wasActive = active && layer !== null;
      return wasActive;
    },
    dispose: () => { transport?.dispose(); layer?.group.removeFromParent(); layer?.dispose(); layer = null; },
  };
}
