import { Vector3 } from 'three';
import type { Mesh } from 'three';
import { castStrandTriangles } from './castStrandGeometry';

export type CastStrandPlaneSection = {
  readonly kind: 'polygon' | 'coplanar' | 'tangent' | 'empty' | 'unsupported';
  readonly vertices: readonly Vector3[];
  readonly segments: readonly (readonly [Vector3, Vector3])[];
  readonly area_m2: number;
  readonly endpoint_weld_error_m: number;
  readonly diagnostic: string;
};

export function sliceCastStrandMesh(mesh: Mesh, z: number): CastStrandPlaneSection {
  mesh.updateWorldMatrix(true, false);
  const points: Vector3[] = [], crossing = new Map<string, readonly [number, number]>(), coplanar = new Map<string, { readonly edge: readonly [number, number]; count: number }>();
  let coplanarFaces = 0, weldError = 0;
  const index = (point: Vector3) => {
    const found = points.findIndex(other => other.distanceTo(point) < 1e-7);
    if (found >= 0) { weldError = Math.max(weldError, points[found]?.distanceTo(point) ?? 0); return found; }
    points.push(point); return points.length - 1;
  };
  const key = (a: number, b: number) => a < b ? `${a}:${b}` : `${b}:${a}`;
  for (const face of castStrandTriangles(mesh)) {
    const vertices = [face.a, face.b, face.c], on = vertices.map(point => Math.abs(point.z - z) <= 1e-9);
    if (on.every(Boolean)) {
      coplanarFaces++;
      vertices.forEach((point, i) => {
        const next = vertices[(i + 1) % 3]; if (!next) return;
        const a = index(point.clone().setZ(z)), b = index(next.clone().setZ(z)); if (a === b) return;
        const id = key(a, b), prior = coplanar.get(id); coplanar.set(id, { edge: [a, b], count: (prior?.count ?? 0) + 1 });
      });
      continue;
    }
    const hits: Vector3[] = [], add = (point: Vector3) => { if (!hits.some(other => other.distanceTo(point) < 1e-9)) hits.push(point); };
    vertices.forEach((a, i) => {
      const b = vertices[(i + 1) % 3]; if (!b) return;
      if (on[i]) add(a.clone().setZ(z));
      if (!on[i] && !on[(i + 1) % 3] && (a.z - z) * (b.z - z) < 0) add(a.clone().lerp(b, (z - a.z) / (b.z - a.z)).setZ(z));
    });
    const ids = hits.map(index);
    if (ids.length === 2 && ids[0] !== undefined && ids[1] !== undefined && ids[0] !== ids[1]) crossing.set(key(ids[0], ids[1]), [ids[0], ids[1]]);
  }
  for (const [id, row] of coplanar) if (row.count % 2 === 1) crossing.set(id, row.edge);
  const segments: (readonly [Vector3, Vector3])[] = [], adjacency = new Map<number, Set<number>>();
  for (const [a, b] of crossing.values()) {
    const p = points[a], q = points[b]; if (!p || !q) continue;
    segments.push([p, q]); adjacency.set(a, (adjacency.get(a) ?? new Set()).add(b)); adjacency.set(b, (adjacency.get(b) ?? new Set()).add(a));
  }
  const result = (kind: CastStrandPlaneSection['kind'], vertices: readonly Vector3[], area = 0, diagnostic = ''): CastStrandPlaneSection => ({ kind, vertices, segments, area_m2: area, endpoint_weld_error_m: weldError, diagnostic });
  if (points.length === 0) return result('empty', []);
  const first = points[0], second = points.find(point => first && point.distanceTo(first) > 1e-9);
  if (!first || !second || points.every(point => point.clone().sub(first).cross(second.clone().sub(first)).length() < 1e-12)) return result('tangent', points);
  if ([...adjacency.values()].some(neighbors => neighbors.size !== 2) || adjacency.size < 3) return result('unsupported', [], 0, '실제 교차 선분의 닫힌 경계가 아닙니다.');
  const ordered: Vector3[] = [], startIndex = adjacency.keys().next().value;
  if (startIndex === undefined) return result('unsupported', [], 0, '실제 단면 경계가 없습니다.');
  let previous: number = -1, current: number = startIndex;
  do {
    const point = points[current];
    const next: number | undefined = [...(adjacency.get(current) ?? [])].find(value => value !== previous);
    if (!point || next === undefined || ordered.length >= adjacency.size) return result('unsupported', [], 0, '실제 단면 경계 연결 실패');
    ordered.push(point); previous = current; current = next;
  } while (current !== startIndex);
  if (ordered.length !== adjacency.size) return result('unsupported', [], 0, '여러 경계는 이 선택 부품 단면 범위 밖입니다.');
  const origin = ordered[0] ?? new Vector3();
  const area = Math.abs(ordered.reduce((sum, point, i) => { const next = ordered[(i + 1) % ordered.length]; return next ? sum + (point.x - origin.x) * (next.y - origin.y) - (next.x - origin.x) * (point.y - origin.y) : sum; }, 0)) / 2;
  return result(area > 1e-14 ? coplanarFaces > 0 ? 'coplanar' : 'polygon' : 'tangent', ordered, area);
}
