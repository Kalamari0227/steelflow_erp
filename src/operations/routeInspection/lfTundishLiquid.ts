import { BufferGeometry, Float32BufferAttribute } from 'three';
import { LfTundishGeometryError } from './lfTundishDesign';

type Point = readonly [number, number];
const rectangle: readonly Point[] = [[-.04, -.03], [.04, -.03], [.04, .05], [-.04, .05]];
const area = (polygon: readonly Point[]) => Math.abs(polygon.reduce((sum, a, i) => {
  const b = polygon[(i + 1) % polygon.length]; return sum + (b ? a[0] * b[1] - b[0] * a[1] : 0);
}, 0)) / 2;
function clipped(angle: number, level: number): Point[] {
  const nx = -Math.sin(angle), ny = Math.cos(angle), result: Point[] = [];
  for (let i = 0; i < rectangle.length; i++) {
    const a = rectangle[i], b = rectangle[(i + 1) % rectangle.length]; if (!a || !b) continue;
    const da = nx * a[0] + ny * a[1] - level, db = nx * b[0] + ny * b[1] - level;
    if (da <= 0) result.push(a);
    if ((da <= 0) !== (db <= 0)) { const t = da / (da - db); result.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return result;
}
export function lfTundishLiquidShape(angle: number, volume: number) {
  if (!Number.isFinite(angle) || angle < 0 || angle > Math.PI / 2 + 1e-9 || !Number.isFinite(volume) || volume < 0) throw new LfTundishGeometryError('기울임·용강량 범위');
  const lipLevel = -.04 * Math.sin(angle) + .05 * Math.cos(angle), capacity = area(clipped(angle, lipLevel)) * .08;
  if (volume > capacity + 1e-12) throw new LfTundishGeometryError('낮은 열린 입술보다 많은 잔류량');
  let low = Math.min(...rectangle.map(p => -Math.sin(angle) * p[0] + Math.cos(angle) * p[1])), high = lipLevel;
  for (let i = 0; i < 64; i++) { const middle = (low + high) / 2; if (area(clipped(angle, middle)) * .08 < volume) low = middle; else high = middle; }
  const level = (low + high) / 2, polygon = clipped(angle, level), positions: number[] = [];
  const origin: Point = polygon.length ? [polygon.reduce((sum, p) => sum + p[0], 0) / polygon.length, polygon.reduce((sum, p) => sum + p[1], 0) / polygon.length] : [0, 0];
  const triangle = (a: Point, az: number, b: Point, bz: number, c: Point, cz: number) => positions.push(a[0] - origin[0], a[1] - origin[1], az, b[0] - origin[0], b[1] - origin[1], bz, c[0] - origin[0], c[1] - origin[1], cz);
  const first = polygon[0];
  if (first) for (let i = 1; i + 1 < polygon.length; i++) {
    const a = polygon[i], b = polygon[i + 1]; if (!a || !b) continue;
    triangle(first, -.04, b, -.04, a, -.04); triangle(first, .04, a, .04, b, .04);
  }
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length]; if (!a || !b) continue;
    triangle(a, -.04, b, -.04, b, .04); triangle(a, -.04, b, .04, a, .04);
  }
  const geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute(positions, 3)); geometry.computeVertexNormals();
  const surface = polygon.filter(p => Math.abs(-Math.sin(angle) * p[0] + Math.cos(angle) * p[1] - level) < 1e-9).map(p => [p[0], p[1], 0] as const);
  return { geometry, polygon, surface, origin, level, capacity_m3: capacity, volume_m3: area(polygon) * .08 };
}
