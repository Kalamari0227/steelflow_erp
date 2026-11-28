import type { Group, OrthographicCamera, Scene } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { RouteTopology } from './routeTopology';
import { createTransferViewport } from './chargeTransferViewport';
import type { TransferSceneInput } from './chargeTransferScene';
import { createOreLoaderViewport } from './oreLoaderViewport';
import type { OreLoaderSceneInput } from './oreLoaderVisual';

export function createInspectionLayers(scene: Scene, data: RouteTopology, context: Group, camera: OrthographicCamera, controls: OrbitControls, canvas: HTMLCanvasElement) {
  const charge = createTransferViewport(scene, data, context, camera, controls, canvas);
  const ore = createOreLoaderViewport(scene, context, camera, controls, canvas);
  return {
    sourceTime: charge.sourceTime,
    select: (transfer: TransferSceneInput | undefined, loader: OreLoaderSceneInput | undefined) => { charge.select(transfer); ore.select(loader); },
    fit: (...args: Parameters<typeof charge.fit>) => ore.fit(charge.fit(...args), args[2]),
    marker: () => { charge.marker(); ore.marker(); },
    resize: (width: number, height: number) => { charge.resize(width, height); ore.resize(width, height); },
    sample: (...args: Parameters<typeof charge.sample>) => { charge.sample(...args); ore.sample(args[0], args[1]); },
    dispose: () => { charge.dispose(); ore.dispose(); },
  };
}
