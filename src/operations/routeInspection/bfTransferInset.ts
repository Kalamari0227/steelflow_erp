import { Color, OrthographicCamera, Vector2, Vector3, Vector4 } from 'three';
import type { Mesh, Scene, WebGLRenderer } from 'three';

export function createBFTransferInset(scene: Scene, sample: Mesh) {
  const target = new Vector3(114.35, 4.9, 10.11), camera = new OrthographicCamera(-4, 4, 5.3, -5.3, 19.55, 22);
  camera.position.copy(target).add(new Vector3(0, 0, 20)); camera.lookAt(target);
  const background = new Color('#f5f7fb'), viewport = new Vector4(), scissor = new Vector4(), dimensions = new Vector2();
  return {
    render: (renderer: WebGLRenderer, surface: HTMLElement) => {
      const canvas = renderer.domElement, outer = canvas.getBoundingClientRect(), inner = surface.getBoundingClientRect();
      if (inner.width <= 0 || inner.height <= 0 || outer.width <= 0 || outer.height <= 0) return;
      renderer.getSize(dimensions);
      const x = (inner.left - outer.left) * dimensions.x / outer.width, y = (outer.bottom - inner.bottom) * dimensions.y / outer.height;
      const width = inner.width * dimensions.x / outer.width, height = inner.height * dimensions.y / outer.height;
      camera.left = -5.3 * width / height; camera.right = -camera.left; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
      const previousBackground = scene.background, previousAutoClear = renderer.autoClear, previousScissor = renderer.getScissorTest();
      renderer.getViewport(viewport); renderer.getScissor(scissor);
      try {
        scene.background = background; renderer.autoClear = true;
        renderer.setScissorTest(true); renderer.setScissor(x, y, width, height); renderer.setViewport(x, y, width, height);
        renderer.clear(true, true, true); renderer.render(scene, camera);
        const position = sample.getWorldPosition(new Vector3()), projected = position.clone().project(camera);
        canvas.dataset.bfTransferInsetVisible = 'true'; canvas.dataset.bfTransferInsetSceneUuid = scene.uuid; canvas.dataset.bfTransferInsetSampleUuid = sample.uuid;
        canvas.dataset.bfTransferInsetCamera = JSON.stringify({ position_m: camera.position.toArray(), target_m: target.toArray(), near_m: camera.near, far_m: camera.far, vertical_m: 10.6 });
        canvas.dataset.bfTransferInsetScreen = JSON.stringify({ x: x + (projected.x + 1) * width / 2, y: dimensions.y - y - (projected.y + 1) * height / 2, pixels: .02 * height / 10.6, box_px: { x, y: dimensions.y - y - height, width, height }, position_m: position.toArray(), in_frustum: Math.abs(projected.x) <= 1 && Math.abs(projected.y) <= 1 && Math.abs(projected.z) <= 1 });
      } finally {
        scene.background = previousBackground; renderer.autoClear = previousAutoClear;
        renderer.setViewport(viewport); renderer.setScissor(scissor); renderer.setScissorTest(previousScissor);
      }
    },
  };
}
