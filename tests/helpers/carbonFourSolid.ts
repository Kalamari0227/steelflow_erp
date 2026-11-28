import { Matrix4, Ray, Vector3 } from 'three';
import { requireFour, closestMeshPoint } from './carbonFourOriginals';
import type { FourOriginal, Primitive } from './carbonFourOriginals';

// Independent QA implementation. No runtime validator or displayed manifest import.
const vertices = (mesh: Primitive) => {
  const matrix = new Matrix4().fromArray(mesh.matrix);
  return Array.from({ length: mesh.positions.length / 3 }, (_, i) =>
    new Vector3().fromArray(mesh.positions, i * 3).applyMatrix4(matrix),
  );
};
function extent(mesh: Primitive) {
  const v = vertices(mesh);
  const min = [0, 1, 2].map((i) =>
    Math.min(...v.map((p) => p.getComponent(i))),
  );
  const max = [0, 1, 2].map((i) =>
    Math.max(...v.map((p) => p.getComponent(i))),
  );
  return { v, min, max };
}
export function independentIntrusions(
  original: FourOriginal,
  meshes: Primitive[],
  frame: number,
) {
  const contacts = original.contacts.get(0)!.samples[0]!.supports;
  const stockIds = new Set(contacts.map((s) => s.stock_node_id));
  const forbidden: unknown[] = [];
  let pairs = 0;
  for (const id of stockIds) {
    const stock = meshes.find((m) => m.id === id);
    requireFour(stock, 'stock_missing', id);
    const box = extent(stock);
    requireFour(
      stock.indices.length === 36 &&
        box.v.every((v) =>
          [0, 1, 2].every(
            (a) =>
              Math.min(
                Math.abs(v.getComponent(a) - box.min[a]!),
                Math.abs(v.getComponent(a) - box.max[a]!),
              ) < 1e-5,
          ),
        ),
      'actual_stock_box',
      id,
    );
    for (const mesh of meshes) {
      if (stockIds.has(mesh.id)) continue;
      pairs++;
      const member = extent(mesh);
      if (
        [0, 1, 2].some(
          (a) =>
            member.max[a]! <= box.min[a]! + 0.0001 ||
            member.min[a]! >= box.max[a]! - 0.0001,
        )
      )
        continue;
      const allowed = original.bladeWindows.some(
        (w) =>
          w.member === mesh.id &&
          w.stock === id &&
          frame >= w.entry - 1e-5 &&
          frame <= w.exit + 1e-5,
      );
      let witness: unknown;
      for (let i = 0; i < mesh.indices.length && !witness; i += 3) {
        const ids = mesh.indices.slice(i, i + 3);
        let polygon: number[][] = ids.map((n) => member.v[n]!.toArray());
        for (let axis = 0; axis < 3; axis++)
          for (const side of [0, 1]) {
            const bound = side
                ? box.max[axis]! - 0.0001
                : box.min[axis]! + 0.0001,
              sign = side ? -1 : 1,
              output: number[][] = [];
            for (let j = 0; j < polygon.length; j++) {
              const a = polygon[j]!,
                b = polygon[(j + 1) % polygon.length]!,
                da = (a[axis]! - bound) * sign,
                db = (b[axis]! - bound) * sign;
              if (da >= 0) output.push(a);
              if (da >= 0 !== db >= 0)
                output.push(
                  a.map((x, k) => x + ((b[k]! - x) * da) / (da - db)),
                );
            }
            polygon = output;
          }
        if (polygon.length)
          witness = {
            triangle: i / 3,
            indices: ids,
            vertices: ids.map((n) => member.v[n]!.toArray()),
            insideStockPolygon: polygon,
          };
      }
      if (!witness) {
        const center = new Vector3(
          ...(box.min.map((v, i) => (v + box.max[i]!) / 2) as [
            number,
            number,
            number,
          ]),
        );
        const ray = new Ray(
            center,
            new Vector3(0.83251, 0.19343, 0.51923).normalize(),
          ),
          hits: number[] = [],
          p = new Vector3();
        for (let i = 0; i < mesh.indices.length; i += 3) {
          const [a, b, c] = mesh.indices
            .slice(i, i + 3)
            .map((n) => member.v[n]!);
          if (ray.intersectTriangle(a!, b!, c!, false, p)) {
            const d = center.distanceTo(p);
            if (d > 1e-9 && hits.every((h) => Math.abs(h - d) > 1e-7))
              hits.push(d);
          }
        }
        if (hits.length % 2)
          witness = {
            enclosedStockCenter: center.toArray(),
            rayHits: hits.length,
          };
      }
      if (witness && !allowed)
        forbidden.push({ frame, member: mesh.id, stock: id, witness });
    }
  }
  return { pairs, forbidden };
}
export function auditSourceCycle(original: FourOriginal, lod: number) {
  const frames = [
    ...new Set([
      ...Array.from({ length: 145 }, (_, i) => 1 + i / 2),
      ...original.bladeWindows.flatMap((w) =>
        [w.entry, w.exit].flatMap((f) => [f - 0.001, f, f + 0.001]),
      ),
    ]),
  ]
    .filter((f) => f >= 1 && f <= 73)
    .sort((a, b) => a - b);
  const source = original.glb(lod, 'sample');
  let pairs = 0,
    supports = 0;
  for (const f of frames) {
    const meshes = source.pose(f).meshes,
      result = independentIntrusions(original, meshes, f);
    pairs += result.pairs;
    requireFour(
      !result.forbidden.length,
      'independent_noncutting_through_cycle',
      result.forbidden[0],
    );
    for (const contact of original.contacts.get(lod)!.samples[0]!.supports) {
      const machine = meshes.find((m) => m.id === contact.surface_node_id)!,
        stock = meshes.find((m) => m.id === contact.stock_node_id)!;
      requireFour(machine && stock, 'bilateral_inventory', contact.id);
      const nominal = new Vector3()
        .fromArray(contact.point_surface_local_m)
        .applyMatrix4(new Matrix4().fromArray(machine.matrix));
      const a = closestMeshPoint(machine, nominal.toArray()),
        b = closestMeshPoint(stock, a.closest);
      requireFour(
        a.distance <= 0.01 &&
          b.distance <= 0.01 &&
          a.normal[1]! >= 0.97 &&
          b.normal[1]! <= -0.99 &&
          b.closest[1]! - a.closest[1]! >= -0.0001,
        'independent_signed_bilateral_cycle',
        { frame: f, contact, a, b },
      );
      supports++;
    }
  }
  return {
    frames,
    pairs,
    supports,
    toleranceM: 0.0001,
    method:
      'independent actual raw triangles, keys/midpoints/exact native boundaries; continuous native source proof retained separately',
  };
}
