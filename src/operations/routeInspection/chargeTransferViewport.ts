import { Box3, Vector3 } from 'three';
import type { Group, OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createTransferScene } from './chargeTransferScene';
import type { TransferSceneInput, TransferSceneLayer } from './chargeTransferScene';
import type { TransferPlaybackSnapshot } from './ChargeTransferControls';
import type { InspectionView, RouteTopology } from './routeTopology';
import type { ChargeIntake, ChargeView } from './routeCharge';
import { chargeBounds, sampleChargeSource } from './routeChargeScene';

export function createTransferViewport(scene: Scene, data: RouteTopology, context: Group, camera: OrthographicCamera, controls: OrbitControls, canvas: HTMLCanvasElement) {
  let layer: TransferSceneLayer | null = null, snapshot: TransferPlaybackSnapshot | null = null, input: TransferSceneInput | undefined, width = 1, height = 1;
  const sourceTime = (view?: ChargeView) => input && snapshot?.planId === input.motion.id ? snapshot.state.gate === 'open' ? 1.5 : 0 : view === 'open' ? 1.5 : 0;
  return {
    sourceTime,
    select: (next: TransferSceneInput | undefined) => {
      input = next;
      const key = next ? `${next.sha256}|${next.motion.id}|${next.qualified}` : '';
      if (layer?.key !== key) {
        if (layer) { scene.remove(layer.group); layer.dispose(); layer = null; }
        if (next) { layer = createTransferScene(next, data); layer.resize(width, height); scene.add(layer.group); layer.sample(snapshot); }
      }
      canvas.dataset.transferSourceSha256 = next?.sha256 ?? '';
      canvas.dataset.transferPartCount = String(next?.design.geometry.length ?? 0);
      canvas.dataset.transferQualified = String(next?.qualified ?? false);
    },
    fit: (fallback: Box3, charge: ChargeIntake | null, scope: InspectionView): Box3 => {
      if (!input || !layer || scope !== 'focus') return fallback;
      if (input.focus === 'hopper' && charge) return chargeBounds(charge, 'closed');
      if (input.focus === 'sample' && snapshot?.planId === input.motion.id) return new Box3().setFromCenterAndSize(new Vector3(...snapshot.sample.position_m), new Vector3(1.2, 1.2, 1.2));
      return layer.bounds.clone();
    },
    resize: (w: number, h: number) => { width = w; height = h; layer?.resize(w, h); },
    marker: () => layer?.orientMarker(camera, height),
    sample: (value: TransferPlaybackSnapshot | null, scope: InspectionView, chargeView?: ChargeView) => {
      snapshot = value;
      const applied = layer?.sample(value);
      canvas.dataset.transferSamplePosition = applied ? JSON.stringify(applied.position_m) : '';
      canvas.dataset.transferSampleSizeM = applied ? JSON.stringify(applied.size_m) : '';
      canvas.dataset.transferMovingParts = applied ? JSON.stringify(applied.moving_parts) : '';
      canvas.dataset.transferSampleStatus = applied ? value?.state.status ?? '' : '';
      canvas.dataset.transferSampleTimeS = applied ? String(value?.state.time_s ?? 0) : '';
      canvas.dataset.chargeGateWorldPosition = JSON.stringify(sampleChargeSource(context, sourceTime(chargeView)));
      canvas.dataset.chargeSourceTimeS = String(sourceTime(chargeView));
      if (applied && input?.focus === 'sample' && scope === 'focus') {
        const target = new Vector3(...applied.position_m), delta = target.clone().sub(controls.target);
        camera.position.add(delta); controls.target.copy(target); controls.update();
      }
    },
    dispose: () => layer?.dispose(),
  };
}
