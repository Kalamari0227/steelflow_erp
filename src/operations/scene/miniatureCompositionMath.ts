import { Box3, OrthographicCamera, Vector3 } from 'three';
import type { Object3D } from 'three';

export type MiniatureView = 'overview' | 'stage' | 'detail';
export type ScreenRect = { x: number; y: number; width: number; height: number };
export type SceneTarget = {
  role: 'zone' | 'selected_marker' | 'actor' | 'material' | 'next_target' | 'contact';
  id: string;
  box: Box3;
  object?: Object3D;
};

export function boxCorners(box: Box3): Vector3[] {
  return [box.min.x, box.max.x].flatMap(x => [box.min.y, box.max.y].flatMap(y =>
    [box.min.z, box.max.z].map(z => new Vector3(x, y, z))));
}

export function fitMiniatureCamera(camera: OrthographicCamera, bounds: Box3, width: number, height: number, view: MiniatureView, boxes: readonly Box3[] = [bounds]) {
  const center = bounds.getCenter(new Vector3());
  const radius = Math.max(2, bounds.getSize(new Vector3()).length());
  const direction = view === 'overview' ? new Vector3(-0.5, 1, 0.7)
    : view === 'stage' ? new Vector3(-0.6, 0.85, 1.5) : new Vector3(-0.6, 0.55, 1.5);
  camera.position.copy(center).add(direction.normalize().multiplyScalar(radius * 2));
  camera.near = 0.01;
  camera.far = radius * 8;
  camera.lookAt(center);
  camera.updateMatrixWorld(true);
  const projected = boxes.flatMap(boxCorners).map(point => point.applyMatrix4(camera.matrixWorldInverse));
  const xs = projected.map(point => point.x), ys = projected.map(point => point.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const top = 16, bottom = 24;
  const halfHeight = Math.max((maxY - minY) / 2 * height / (height - top - bottom), (maxX - minX) / 2 * height / (width - 32)) * 1.15;
  const right = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0), up = new Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const shift = right.multiplyScalar((minX + maxX) / 2).add(up.multiplyScalar((minY + maxY) / 2 + halfHeight * (top - bottom) / height));
  camera.position.add(shift); camera.lookAt(center.add(shift));
  camera.left = -halfHeight * width / height;
  camera.right = -camera.left;
  camera.top = halfHeight;
  camera.bottom = -halfHeight;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

export function projectMiniatureBox(box: Box3, camera: OrthographicCamera, width: number, height: number): ScreenRect {
  const points = boxCorners(box).map(point => point.project(camera));
  const x = points.map(point => (point.x + 1) * width / 2);
  const y = points.map(point => (1 - point.y) * height / 2);
  return { x: Math.min(...x), y: Math.min(...y), width: Math.max(...x) - Math.min(...x), height: Math.max(...y) - Math.min(...y) };
}

export function rectanglesOverlap(a: ScreenRect, b: ScreenRect) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}
