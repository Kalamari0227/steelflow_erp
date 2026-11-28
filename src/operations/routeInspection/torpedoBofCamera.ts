import { Box3, Vector3 } from 'three';
import type { OrthographicCamera } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { TorpedoBofScene } from './torpedoBofScene';
import type { TorpedoBofState, TorpedoBofView } from './torpedoBofState';
export type TorpedoBofDetail = 'context' | 'outlet' | 'pool';

export function frameTorpedoBofCamera(camera: OrthographicCamera, controls: OrbitControls, context: { readonly layer: TorpedoBofScene; readonly state: TorpedoBofState; readonly view: Exclude<TorpedoBofView, 'source'>; readonly detail?: TorpedoBofDetail; readonly width: number; readonly height: number }) {
  const { layer, view, width, height, state } = context, observation = layer.observe();
  const car = new Vector3().fromArray(observation.car_position_m);
  const dock = state.stage === 'docked' || state.stage === 'transfer';
  const discharge = view === 'discharge' && dock;
  const outlet = discharge && context.detail === 'outlet', pool = view === 'discharge' && context.detail === 'pool' && observation.quantities.bof > 0;
  const bounds = outlet ? new Box3().setFromCenterAndSize(new Vector3(car.x - .25, car.y - .023, car.z), new Vector3(.14, .16, .14)) : pool ? new Box3().setFromCenterAndSize(new Vector3().fromArray(observation.material.bof.position_m), new Vector3(.14, .14, .14)) : view === 'overview' ? new Box3(new Vector3(108, 0, 6), new Vector3(183, 13, 14)) : discharge
    ? new Box3(new Vector3(177.1, 1.10, 9.55), new Vector3(179.0, 5.40, 10.85))
    : new Box3().setFromCenterAndSize(car, new Vector3(1.6, 1.05, 1.1));
  const target = outlet || pool ? bounds.getCenter(new Vector3()) : discharge ? new Vector3(178.25, 3.25, 9.6) : bounds.getCenter(new Vector3());
  camera.zoom = 1; camera.up.set(0, pool ? 0 : 1, pool ? -1 : 0);
  camera.position.copy(target).add(pool ? new Vector3(0, .4, 0) : outlet ? new Vector3(0, 0, -.3) : discharge ? new Vector3(0, 0, -8) : view === 'overview' ? new Vector3(15, 22, -35) : new Vector3(.5, .75, -.85));
  controls.target.copy(target); camera.lookAt(target); camera.updateMatrixWorld(true);
  let halfHeight = 0;
  for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
    const point = new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse);
    halfHeight = Math.max(halfHeight, Math.abs(point.y), Math.abs(point.x) * height / Math.max(1, width));
  }
  camera.top = Math.max(.10, halfHeight) * 1.16; camera.bottom = -camera.top; camera.right = camera.top * width / Math.max(1, height); camera.left = -camera.right;
  camera.near = pool ? .001 : outlet ? .295 : discharge ? 7.985 : .001; camera.far = pool ? 10000 : outlet ? .5 : discharge ? 9.5 : 10000; camera.updateProjectionMatrix();
  return { stage: pool ? 'original-bof-pool-closeup' : outlet ? 'bottom-outlet-optical-closeup' : discharge ? 'discharge-optical-section' : view === 'discharge' ? 'car-follow-before-dock' : view, position_m: camera.position.toArray(), target_m: target.toArray(), near_m: camera.near, far_m: camera.far, vertical_m: (camera.top - camera.bottom) / camera.zoom, original_bof_geometry_cut: false };
}
