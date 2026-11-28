import { Box3, InstancedMesh, Matrix4, Mesh, Ray, Triangle, Vector3 } from 'three';
import type { Object3D } from 'three';
import { routeMeshKind } from './routeSceneSemantics';
import { CastStrandGeometryError } from './castStrandDesign';

export function castStrandBounds(mesh: Mesh) {
  mesh.updateWorldMatrix(true, false); if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  return (mesh.geometry.boundingBox ?? new Box3()).clone().applyMatrix4(mesh.matrixWorld);
}
export function castStrandTriangles(mesh: Mesh) {
  const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.index, faces: Triangle[] = [];
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    const vertex = (j: number) => new Vector3().fromBufferAttribute(p, index ? index.getX(i + j) : i + j).applyMatrix4(mesh.matrixWorld);
    faces.push(new Triangle(vertex(0), vertex(1), vertex(2)));
  }
  return faces;
}
export function castStrandPointInClosed(point: Vector3, mesh: Mesh) {
  mesh.updateWorldMatrix(true, false); const faces = castStrandTriangles(mesh), target = new Vector3();
  if (faces.some(face => face.closestPointToPoint(point, target).distanceTo(point) < 1e-7)) return true;
  return [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].every(axis => [1, -1].every(sign => {
    const direction = axis.clone().multiplyScalar(sign), ray = new Ray(point, direction); let nearest = Infinity, outward: Vector3 | null = null;
    for (const face of faces) if (ray.intersectTriangle(face.a, face.b, face.c, false, target)) { const distance = point.distanceTo(target); if (distance < nearest) { nearest = distance; outward = face.getNormal(new Vector3()); } }
    return outward !== null && outward.dot(direction) > 0;
  }));
}
export function castStrandBoxIntersects(mesh: Mesh, obstacle: Mesh) {
  if (!castStrandBounds(mesh).intersectsBox(castStrandBounds(obstacle))) return false;
  mesh.updateWorldMatrix(true, false); obstacle.updateWorldMatrix(true, false);
  const inverse = mesh.matrixWorld.clone().invert(), scale = mesh.getWorldScale(new Vector3());
  mesh.geometry.computeBoundingBox(); const box = (mesh.geometry.boundingBox ?? new Box3()).clone();
  box.min.add(new Vector3(1e-7 / scale.x, 1e-7 / scale.y, 1e-7 / scale.z)); box.max.sub(new Vector3(1e-7 / scale.x, 1e-7 / scale.y, 1e-7 / scale.z));
  if (box.isEmpty()) return false;
  const faces = castStrandTriangles(obstacle).map(face => new Triangle(face.a.applyMatrix4(inverse), face.b.applyMatrix4(inverse), face.c.applyMatrix4(inverse)));
  if (faces.some(face => box.intersectsTriangle(face))) return true;
  const center = box.getCenter(new Vector3()), hit = new Vector3();
  return [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].every(axis => [1, -1].every(sign => {
    const direction = axis.clone().multiplyScalar(sign), ray = new Ray(center, direction); let distance = Infinity, normal: Vector3 | null = null;
    for (const face of faces) if (ray.intersectTriangle(face.a, face.b, face.c, false, hit)) { const current = center.distanceTo(hit); if (current < distance) { distance = current; normal = face.getNormal(new Vector3()); } }
    return normal !== null && normal.dot(direction) > 0;
  }));
}
export function createCastStrandCollision(world: Object3D, own: Object3D, inherited: { readonly material: Mesh; readonly replacedPlate: Mesh; readonly replacedSen: Mesh; readonly tray: readonly Mesh[]; readonly sampleUuid: string; readonly region?: Box3 }) {
  const region = inherited.region ?? new Box3(new Vector3(538.05, 4.02, 8.6), new Vector3(539.55, 5.52, 11.4)), rows: Mesh[] = [], originals: Mesh[] = [];
  world.updateWorldMatrix(true, true);
  world.traverse(object => {
    if (!(object instanceof Mesh) || object === inherited.material || object === inherited.replacedPlate || object === inherited.replacedSen || inherited.tray.includes(object)) return;
    for (let parent: Object3D | null = object; parent; parent = parent.parent) if (parent === own) return;
    const kind = routeMeshKind(object, inherited.sampleUuid); if (kind === 'annotation' || kind === 'material') return;
    if (object instanceof InstancedMesh) {
      let relevant = false;
      for (let i = 0; i < object.count; i++) {
        const matrix = new Matrix4(); object.getMatrixAt(i, matrix); matrix.premultiply(object.matrixWorld);
        const proxy = new Mesh(object.geometry, object.material); proxy.name = object.userData.designPrimitiveIds?.[i] ?? `${object.name}:${i}`; proxy.matrixAutoUpdate = false; proxy.matrix.copy(matrix); proxy.matrixWorld.copy(matrix);
        if (new Box3().setFromObject(proxy, true).intersectsBox(region)) { rows.push(proxy); relevant = true; }
      }
      if (relevant) originals.push(object);
    } else if (new Box3().setFromObject(object, true).intersectsBox(region)) { rows.push(object); originals.push(object); }
  });
  const check = (material: Mesh, hardware: readonly Mesh[]) => {
    let tested = 0;
    const bounds = new Map([...rows, material, ...hardware, ...inherited.tray].map(mesh => [mesh, castStrandBounds(mesh)]));
    for (const moving of [material, ...hardware]) for (const fixed of rows) {
      tested++;
      if (bounds.get(moving)?.intersectsBox(bounds.get(fixed) ?? new Box3()) && castStrandBoxIntersects(moving, fixed)) throw new CastStrandGeometryError(`실제 원본·장면 간섭 ${moving.name} ↔ ${fixed.name}`);
    }
    for (const fixed of [...hardware, ...inherited.tray]) {
      if (bounds.get(material)?.intersectsBox(bounds.get(fixed) ?? new Box3()) && castStrandBoxIntersects(material, fixed)) throw new CastStrandGeometryError(`시편·새 지지부 간섭 ${material.name} ↔ ${fixed.name}`);
    }
    return { valid: true, actual_static_meshes: rows.length, checked_pairs: tested, method: 'actual oriented mesh bounds against transformed triangles, including hidden solids and source instances; 1e-7m contact exclusion; only replaced plate and actual inherited tray handled separately' };
  };
  return { check, rows, originals };
}
