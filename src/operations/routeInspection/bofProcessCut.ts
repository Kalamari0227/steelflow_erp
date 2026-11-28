import { Box3, BufferGeometry, Float32BufferAttribute, Matrix4, Mesh, Vector3 } from 'three';
import { BOF_PROCESS_DESIGN as d, BofProcessGeometryError } from './bofProcessDesign';

type Polygon = readonly Vector3[];
type Plane = { readonly axis: 'x' | 'y' | 'z'; readonly value: number; readonly sign: number };
function split(polygon: Polygon, plane: Plane) {
  const inside: Vector3[] = [], outside: Vector3[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    if (!a || !b) continue;
    const da = (a[plane.axis] - plane.value) * plane.sign, db = (b[plane.axis] - plane.value) * plane.sign;
    (da <= 0 ? inside : outside).push(a);
    if (da * db < 0) { const p = a.clone().lerp(b, da / (da - db)); inside.push(p); outside.push(p.clone()); }
  }
  return { inside, outside };
}
function subtract(polygon: Polygon, box: Box3): { readonly fragments: readonly Polygon[]; readonly cut: boolean } {
  let remaining = polygon;
  const fragments: Polygon[] = [];
  const planes: readonly Plane[] = [
    { axis: 'x', value: box.min.x, sign: -1 }, { axis: 'x', value: box.max.x, sign: 1 },
    { axis: 'y', value: box.min.y, sign: -1 }, { axis: 'y', value: box.max.y, sign: 1 },
    { axis: 'z', value: box.min.z, sign: -1 }, { axis: 'z', value: box.max.z, sign: 1 },
  ];
  for (const plane of planes) {
    if (remaining.length < 3) break;
    const parts = split(remaining, plane); if (parts.outside.length >= 3) fragments.push(parts.outside); remaining = parts.inside;
  }
  return { fragments, cut: remaining.length >= 3 };
}

/** Cuts both finite cavities; retains all exterior triangle fragments in the original local coordinates. */
export function cutBofProcessBottom(source: Mesh, floorY: number, outerY: number) {
  source.updateWorldMatrix(true, false);
  const position = source.geometry.getAttribute('position'), index = source.geometry.index;
  if (!position) throw new BofProcessGeometryError('원본 position 누락');
  const bore = new Box3(new Vector3(d.x - .004, outerY - .001, d.z - .004), new Vector3(d.x + .004, floorY + .001, d.z + .004));
  const slot = new Box3(new Vector3(d.x + d.slot.x_min, floorY - d.slot.depth, d.z - d.slot.z_half), new Vector3(d.x + d.slot.x_max, floorY + .001, d.z + d.slot.z_half));
  const inverse = source.matrixWorld.clone().invert(), output: number[] = [], changed: number[] = [];
  const emit = (poly: Polygon) => {
    const a = poly[0]; if (!a) return;
    for (let i = 1; i + 1 < poly.length; i++) {
      const b = poly[i], c = poly[i + 1];
      if (!b || !c || b.clone().sub(a).cross(c.clone().sub(a)).lengthSq() < 1e-24) continue;
      for (const p of [a, b, c]) output.push(...p.clone().applyMatrix4(inverse).toArray());
    }
  };
  for (let i = 0; i < (index?.count ?? position.count); i += 3) {
    const triangle = [0, 1, 2].map(delta => new Vector3().fromBufferAttribute(position, index ? index.getX(i + delta) : i + delta).applyMatrix4(source.matrixWorld));
    const main = subtract(triangle, bore); let cut = main.cut;
    for (const fragment of main.fragments) { const part = subtract(fragment, slot); cut ||= part.cut; part.fragments.forEach(emit); }
    if (cut) changed.push(i / 3);
  }
  const capStart = output.length;
  // The verified source bottom is a flat slab. Lining is its coincident inner surface, not another solid slab.
  if (source.name === 'refractory_vessel') {
    const quad = (a: Vector3, b: Vector3, c: Vector3, e: Vector3) => emit([a, b, c, e]);
    const walls = (box: Box3, bottom: number, top: number) => {
      for (const x of [box.min.x, box.max.x]) quad(new Vector3(x, bottom, box.min.z), new Vector3(x, top, box.min.z), new Vector3(x, top, box.max.z), new Vector3(x, bottom, box.max.z));
      for (const z of [box.min.z, box.max.z]) quad(new Vector3(box.min.x, bottom, z), new Vector3(box.max.x, bottom, z), new Vector3(box.max.x, top, z), new Vector3(box.min.x, top, z));
    };
    walls(bore, outerY, slot.min.y); walls(slot, slot.min.y, floorY);
    const shelf = [
      [slot.min.x, bore.min.x, slot.min.z, slot.max.z], [bore.max.x, slot.max.x, slot.min.z, slot.max.z],
      [bore.min.x, bore.max.x, slot.min.z, bore.min.z], [bore.min.x, bore.max.x, bore.max.z, slot.max.z],
    ];
    for (const [x0, x1, z0, z1] of shelf) if (x0 !== undefined && x1 !== undefined && z0 !== undefined && z1 !== undefined) quad(new Vector3(x0, slot.min.y, z0), new Vector3(x1, slot.min.y, z0), new Vector3(x1, slot.min.y, z1), new Vector3(x0, slot.min.y, z1));
  }
  const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(output, 3)); geometry.computeVertexNormals(); geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  if (!changed.length) { geometry.dispose(); throw new BofProcessGeometryError(`${source.name} 절단 삼각형 없음`); }
  return { geometry, source_geometry_uuid: source.geometry.uuid, cut_source_triangle_ids: changed, cap_triangles: (output.length - capStart) / 9, cutters: { bore, slot }, original_matrix: new Matrix4().copy(source.matrixWorld).toArray() };
}
