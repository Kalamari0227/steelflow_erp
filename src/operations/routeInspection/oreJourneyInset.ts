import { Color, OrthographicCamera, Vector2, Vector3, Vector4 } from 'three';
import type { Scene, WebGLRenderer } from 'three';
import type { OreJourneyScene } from './oreJourneyScene';

export function createOreJourneyInset(scene: Scene, journey: OreJourneyScene) {
  const camera = new OrthographicCamera(-.06, .06, .06, -.06, .95, 1.2);
  const direction = new Vector3(.35, 1, .25).normalize(), background = new Color('#f5f7fb');
  const viewport = new Vector4(), scissor = new Vector4(), point = new Vector3(), dimensions = new Vector2();
  const positions = journey.sample.geometry.getAttribute('position');
  const vertices = Array.from({ length: positions.count }, (_, index) => new Vector3().fromBufferAttribute(positions, index));
  return {
    render: (renderer: WebGLRenderer, surface: HTMLElement) => {
      const canvas = renderer.domElement, outer = canvas.getBoundingClientRect(), inner = surface.getBoundingClientRect();
      if (inner.width <= 0 || inner.height <= 0 || outer.width <= 0 || outer.height <= 0) return;
      renderer.getSize(dimensions);
      const scaleX = dimensions.x / outer.width, scaleY = dimensions.y / outer.height;
      const x = (inner.left - outer.left) * scaleX, y = (outer.bottom - inner.bottom) * scaleY, width = inner.width * scaleX, height = inner.height * scaleY;
      const target = journey.sample.getWorldPosition(new Vector3());
      camera.position.copy(target).add(direction); camera.up.set(0, 1, 0); camera.lookAt(target);
      camera.left = -.06 * width / height; camera.right = -camera.left; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
      const project = (world: Vector3) => {
        const ndc = world.project(camera);
        return { x: x + (ndc.x + 1) * width / 2, y: dimensions.y - y - (ndc.y + 1) * height / 2 };
      };
      const center = project(target.clone()), corners = vertices.map(vertex => project(vertex.clone().applyMatrix4(journey.sample.matrixWorld)));
      const previousBackground = scene.background, previousAutoClear = renderer.autoClear, previousScissor = renderer.getScissorTest(), locatorVisible = journey.locator.visible;
      renderer.getViewport(viewport); renderer.getScissor(scissor);
      try {
        journey.locator.visible = false; scene.background = background; renderer.autoClear = true;
        renderer.setScissorTest(true); renderer.setScissor(x, y, width, height); renderer.setViewport(x, y, width, height);
        renderer.clear(true, true, true); renderer.render(scene, camera);
        canvas.dataset.oreJourneyInsetSampleUuid = journey.sample.uuid;
        canvas.dataset.oreJourneyInsetSceneUuid = scene.uuid;
        canvas.dataset.oreJourneyInsetScreen = JSON.stringify({ ...center, pixels: journey.sample.getWorldScale(point).y * height / .12, box_px: { x, y: dimensions.y - y - height, width, height }, sample_bounds_px: { minX: Math.min(...corners.map(corner => corner.x)), maxX: Math.max(...corners.map(corner => corner.x)), minY: Math.min(...corners.map(corner => corner.y)), maxY: Math.max(...corners.map(corner => corner.y)) } });
        canvas.dataset.oreJourneyInsetCamera = JSON.stringify({ position_m: camera.position.toArray(), target_m: target.toArray(), near_m: camera.near, far_m: camera.far, vertical_m: camera.top - camera.bottom });
        canvas.dataset.oreJourneyInsetVisible = 'true';
      } finally {
        journey.locator.visible = locatorVisible; scene.background = previousBackground; renderer.autoClear = previousAutoClear;
        renderer.setViewport(viewport); renderer.setScissor(scissor); renderer.setScissorTest(previousScissor);
      }
    },
  };
}
