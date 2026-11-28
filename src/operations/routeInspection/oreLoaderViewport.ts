import { Box3, Vector3 } from 'three';
import type { Group, OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { InspectionView } from './routeTopology';
import type { TransferPlaybackSnapshot } from './ChargeTransferControls';
import { createOreLoaderScene } from './oreLoaderScene';
import type { OreLoaderScene } from './oreLoaderScene';
import type { OreLoaderSceneInput } from './oreLoaderVisual';

export function createOreLoaderViewport(scene: Scene, context: Group, camera: OrthographicCamera, controls: OrbitControls, canvas: HTMLCanvasElement) {
  let input: OreLoaderSceneInput | undefined, layer: OreLoaderScene | null = null, snapshot: TransferPlaybackSnapshot | null = null, width = 1, height = 1;
  const hidden = context.children.filter(child => child.userData.footprintId === 'fp:ORE-SOURCE' || child.userData.footprintId === 'fp:facility-ore-source' || !child.userData.footprintId && Array.isArray(child.userData.ownerIds) && child.userData.ownerIds.length === 1 && child.userData.ownerIds[0] === 'facility-ore-source');
  return {
    select: (next: OreLoaderSceneInput | undefined) => {
      input = next;
      const key = next ? `${next.model.sha256}|${next.mode}` : '';
      if (key !== layer?.key) {
        if (layer) { scene.remove(layer.group); layer.dispose(); layer = null; }
        if (next) { layer = createOreLoaderScene(next); layer.resize(width, height); layer.sample(snapshot); scene.add(layer.group); }
      }
      hidden.forEach(mesh => { mesh.visible = !next; });
      canvas.dataset.oreLoaderSourceSha256 = next?.model.sha256 ?? '';
      canvas.dataset.oreLoaderMode = next?.mode ?? '';
      canvas.dataset.oreLoaderPartCount = String(next?.model.parts.length ?? 0);
      canvas.dataset.oreLoaderOriginalMeshes = layer ? JSON.stringify(layer.sourceMeshes()) : '[]';
      canvas.dataset.oreLoaderActiveMaterialMeshIds = layer ? JSON.stringify(layer.sourceMeshes().filter(row => row.visible && (row.role === 'stockpile' || row.role === 'prepared_stockpile')).map(row => row.id)) : '[]';
      canvas.dataset.oreLoaderPlanningProxySubstitutions = next ? JSON.stringify(['fp:ORE-SOURCE', 'fp:facility-ore-source']) : '[]';
    },
    fit: (fallback: Box3, scope: InspectionView): Box3 => {
      if (!input || !layer || scope !== 'focus') return fallback;
      const { focus, model } = input;
      if (focus === 'mechanism') return layer.mechanismBounds.clone();
      if (focus === 'stockpile') return layer.stockpileBounds.clone();
      if (focus === 'pickup') return layer.pickupBounds();
      if (focus === 'handoff') return layer.handoffBounds.clone();
      const position = snapshot?.sample.position_m ?? model.pickup_m;
      return new Box3().setFromCenterAndSize(new Vector3(...position), new Vector3(1, 1, 1));
    },
    resize: (w: number, h: number) => { width = w; height = h; layer?.resize(w, h); },
    marker: () => layer?.orientMarker(camera, height),
    sample: (value: TransferPlaybackSnapshot | null, scope: InspectionView) => {
      snapshot = value;
      const actual = layer?.sample(value);
      canvas.dataset.oreLoaderSamplePosition = actual ? JSON.stringify(actual.position_m) : '';
      canvas.dataset.oreLoaderSampleUuid = actual?.mesh_uuid ?? '';
      canvas.dataset.oreLoaderSampleId = actual?.sample_id ?? '';
      canvas.dataset.oreLoaderSampleWorldMatrix = actual ? JSON.stringify(actual.world_matrix) : '';
      canvas.dataset.oreLoaderSampleQuaternion = actual ? JSON.stringify(actual.quaternion_xyzw) : '';
      canvas.dataset.oreLoaderSampleSizeM = actual ? JSON.stringify(actual.size_m) : '';
      canvas.dataset.oreLoaderMovingParts = actual ? JSON.stringify(actual.moving_parts) : '';
      canvas.dataset.oreLoaderBeltDistanceM = actual ? String(actual.belt_distance_m) : '';
      canvas.dataset.oreLoaderSampleTimeS = actual ? String(value?.state.time_s ?? 0) : '';
      canvas.dataset.oreLoaderSampleStatus = actual ? value?.state.status ?? '' : '';
      canvas.dataset.oreLoaderPhase = actual ? value?.sample.phase ?? '' : '';
      canvas.dataset.oreLoaderSampleVisible = String(!!actual);
      if (actual && (input?.focus === 'sample' || input?.focus === 'pickup') && scope === 'focus') {
        const target = input.focus === 'pickup' && layer ? layer.pickupBounds().getCenter(new Vector3()) : new Vector3(...actual.position_m), delta = target.clone().sub(controls.target);
        camera.position.add(delta); controls.target.copy(target); controls.update();
      }
    },
    dispose: () => { layer?.dispose(); hidden.forEach(mesh => { mesh.visible = true; }); },
  };
}
