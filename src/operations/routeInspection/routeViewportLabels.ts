import type { Camera, Vector3 } from 'three';

export type RouteSceneLabel = { id: string; text: string; x: number; y: number; endpoint: boolean };
export type RouteSceneMarker = { id: string; text: string; position: Vector3; endpoint: boolean };
export function placeRouteLabels(camera: Camera, markers: readonly RouteSceneMarker[], width: number, height: number): RouteSceneLabel[] {
  const placed: RouteSceneLabel[] = [];
  for (const marker of markers) {
    const projected = marker.position.clone().project(camera);
    const x = (projected.x + 1) * width / 2, y = (1 - projected.y) * height / 2;
    if (projected.z < -1 || projected.z > 1 || x < 16 || x > width - 16 || y < 22 || y > height - 22) continue;
    if (!marker.endpoint && placed.some(label => Math.abs(label.x - x) < 150 && Math.abs(label.y - y) < 34)) continue;
    placed.push({ id: marker.id, text: marker.text, x, y, endpoint: marker.endpoint });
  }
  return placed;
}
export const sameRouteLabels = (a: readonly RouteSceneLabel[], b: readonly RouteSceneLabel[]) => a.length === b.length && a.every((row, i) => {
  const other = b[i];
  return other && row.id === other.id && row.text === other.text && row.x === other.x && row.y === other.y && row.endpoint === other.endpoint;
});
