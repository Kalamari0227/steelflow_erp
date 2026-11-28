import { Box3, Vector3 } from 'three';
import type { Mesh, OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { OreHandoffScene } from './oreHandoffScene';
import type { PostBFRecord } from './postBFRecord';
import { samplePostBF } from './postBFPlayback';
import type { PostBFState } from './postBFPlayback';
import { loadPostBFScene } from './postBFScene';
import type { PostBFScene } from './postBFScene';
import { observePostBFNode } from './postBFNative';

export function createPostBFViewport(scene: Scene, camera: OrthographicCamera, controls: OrbitControls, canvas: HTMLCanvasElement, grain: Mesh, render: () => void, onReady: (ready: boolean, error?: string) => void) {
  let layer: PostBFScene | null = null, loading = false, closed = false, lastPhase = '', wasActive = false;
  let pending: (() => void) | null = null;
  let attemptedRecord: PostBFRecord | null = null;
  let dimensions = '';
  const abort = new AbortController();
  return {
    apply: (record: PostBFRecord | null, source: OreHandoffScene | null, state: PostBFState, width: number, height: number) => {
      const active = state.status !== 'ready', phase = samplePostBF(state.time_s, record);
      if (record !== attemptedRecord && !layer) loading = false;
      const update = () => {
        if (!layer) return;
        layer.group.visible = active;
        const observation = layer.sample(active ? phase.id : 'landed', active ? phase.elapsed_s : 0);
        canvas.dataset.postBfObservation = JSON.stringify({ ...observation, active, scene_uuid: scene.uuid, grain: { ...observePostBFNode(grain), size_m: new Box3().setFromObject(grain).getSize(new Vector3()).toArray(), material_form: 'ORE', representative_only: true } });
        canvas.dataset.postBfStatus = state.status; canvas.dataset.postBfPhase = phase.id; canvas.dataset.postBfTimeS = String(state.time_s);
        if (active) {
          if (!wasActive || lastPhase !== phase.id || dimensions !== `${width}:${height}`) controls.target.copy(layer.focus(camera, phase.id, width, height));
          lastPhase = phase.id;
          dimensions = `${width}:${height}`;
        } else if (wasActive) { camera.near = .001; camera.far = 10000; camera.updateProjectionMatrix(); lastPhase = ''; }
        wasActive = active;
      };
      pending = update;
      if (record && source && !loading && !layer) {
        loading = true; attemptedRecord = record; onReady(false);
        void loadPostBFScene(record, source, abort.signal).then(loaded => {
          if (closed) { loaded.dispose(); return; }
          layer = loaded; scene.add(layer.group); pending?.(); onReady(true); render();
        }).catch((error: unknown) => {
          if (!closed) onReady(false, error instanceof Error ? error.message : '고로 후속 원본을 확인하지 못했습니다.');
        });
      }
      update();
      return active;
    },
    dispose: () => { closed = true; abort.abort(); layer?.dispose(); },
  };
}
