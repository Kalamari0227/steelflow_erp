import { Box3, Mesh, Ray, Vector3 } from 'three';
import type { Object3D } from 'three';
import { FourError } from './schema';
import type { FourCase } from './schema';

export interface BodyCollision {
  member: string;
  stock: string;
  triangle: number | null;
  vertexIndices: number[];
  vertices: number[][];
  point: number[];
  signedClearanceM: number;
  classification: 'forbidden-body' | 'allowed-blade';
}
export interface CycleProof {
  frames: number[];
  forbidden: BodyCollision[];
  testedPairs: number;
  maximumInterpolationStep: number;
  method: string;
}
const tolerance = 0.0001;

function clipped(vertices: Vector3[], box: Box3): Vector3[] {
  let polygon = vertices;
  for (const axis of ['x', 'y', 'z'] as const) {
    for (const [bound, sign] of [
      [box.min[axis], 1],
      [box.max[axis], -1],
    ] as const) {
      const next: Vector3[] = [];
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i]!,
          b = polygon[(i + 1) % polygon.length]!;
        const da = (a[axis] - bound) * sign,
          db = (b[axis] - bound) * sign;
        if (da >= 0) next.push(a);
        if (da >= 0 !== db >= 0) next.push(a.clone().lerp(b, da / (da - db)));
      }
      polygon = next;
      if (!polygon.length) return [];
    }
  }
  return polygon;
}
function triangles(mesh: Mesh) {
  const p = mesh.geometry.getAttribute('position'),
    index = mesh.geometry.index;
  const count = index?.count ?? p.count;
  const vertex = (id: number) =>
    new Vector3().fromBufferAttribute(p, id).applyMatrix4(mesh.matrixWorld);
  return {
    count,
    get(offset: number) {
      const ids = [0, 1, 2].map((d) =>
        index ? index.getX(offset + d) : offset + d,
      );
      return { ids, points: ids.map(vertex) };
    },
  };
}
function actualStock(mesh: Mesh) {
  const data = triangles(mesh),
    box = new Box3().setFromObject(mesh);
  if (data.count !== 36) throw new FourError('stock_topology', mesh.name);
  for (let i = 0; i < data.count; i += 3)
    for (const p of data.get(i).points)
      for (const axis of ['x', 'y', 'z'] as const)
        if (
          Math.min(
            Math.abs(p[axis] - box.min[axis]),
            Math.abs(p[axis] - box.max[axis]),
          ) > 1e-5
        )
          throw new FourError('stock_fixture_orientation', mesh.name);
  return box;
}
function inside(point: Vector3, member: Mesh) {
  const ray = new Ray(
    point,
    new Vector3(0.943456, 0.279151, 0.175317).normalize(),
  );
  const data = triangles(member),
    hits: number[] = [],
    target = new Vector3();
  for (let i = 0; i < data.count; i += 3) {
    const [a, b, c] = data.get(i).points;
    if (ray.intersectTriangle(a!, b!, c!, false, target)) {
      const distance = point.distanceTo(target);
      if (distance > 1e-9 && hits.every((d) => Math.abs(d - distance) > 1e-7))
        hits.push(distance);
    }
  }
  return hits.length % 2 === 1;
}
export function bodyCollisions(
  asset: FourCase,
  ids: ReadonlyMap<string, Object3D>,
  frame: number,
) {
  const stocks = new Set(asset.contacts.map((c) => c.stock));
  const collisions: BodyCollision[] = [];
  let testedPairs = 0;
  for (const stockId of stocks) {
    const stock = ids.get(stockId);
    if (!(stock instanceof Mesh)) throw new FourError('stock_missing', stockId);
    const box = actualStock(stock),
      inner = box.clone().expandByScalar(-tolerance);
    for (const [id, node] of ids) {
      if (!(node instanceof Mesh) || stocks.has(id)) continue;
      testedPairs++;
      const bounds = new Box3().setFromObject(node);
      if (!bounds.intersectsBox(inner)) continue;
      const permission = asset.evidence?.bladeWindows.find(
        (w) =>
          w.member === id &&
          w.stock === stockId &&
          frame >= w.entry - 1e-5 &&
          frame <= w.exit + 1e-5,
      );
      const data = triangles(node);
      let hit = false;
      for (let i = 0; i < data.count; i += 3) {
        const { ids: vertexIndices, points } = data.get(i);
        const polygon = clipped(points, inner);
        if (!polygon.length) continue;
        const p = polygon
          .reduce((a, v) => a.add(v), new Vector3())
          .multiplyScalar(1 / polygon.length);
        collisions.push({
          member: id,
          stock: stockId,
          triangle: i / 3,
          vertexIndices,
          vertices: points.map((v) => v.toArray()),
          point: p.toArray(),
          signedClearanceM: -Math.min(
            p.x - box.min.x,
            box.max.x - p.x,
            p.y - box.min.y,
            box.max.y - p.y,
            p.z - box.min.z,
            box.max.z - p.z,
          ),
          classification: permission ? 'allowed-blade' : 'forbidden-body',
        });
        hit = true;
        break;
      }
      if (!hit && inside(box.getCenter(new Vector3()), node))
        collisions.push({
          member: id,
          stock: stockId,
          triangle: null,
          vertexIndices: [],
          vertices: [],
          point: box.getCenter(new Vector3()).toArray(),
          signedClearanceM:
            -Math.min(...box.getSize(new Vector3()).toArray()) / 2,
          classification: permission ? 'allowed-blade' : 'forbidden-body',
        });
    }
  }
  return { collisions, testedPairs };
}
export function assertBodies(collisions: readonly BodyCollision[]) {
  const hit = collisions.find((c) => c.classification === 'forbidden-body');
  if (hit)
    throw new FourError('noncutting_body_intrusion', JSON.stringify(hit));
}

// A discrete runtime check complements, and never replaces, the pinned native
// continuous outboard/sweep proof. Every key, midpoint and exact entry/exit is required.
export function cycleFrames(asset: FourCase) {
  return [
    ...new Set([
      ...Array.from({ length: 145 }, (_, i) => 1 + i / 2),
      ...(asset.evidence?.bladeWindows.flatMap((w) =>
        [w.entry, w.exit].flatMap((f) => [f - 0.001, f, f + 0.001]),
      ) ?? []),
    ]),
  ]
    .filter((f) => f >= 1 && f <= 73)
    .sort((a, b) => a - b);
}
