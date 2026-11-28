import { Box3, BufferAttribute, InstancedMesh, Matrix4, Mesh, Ray, Triangle, Vector3 } from 'three';
import type { Object3D } from 'three';
import { routeMeshKind } from './routeSceneSemantics';
import { CAST_MOLD_DESIGN as d, CastMoldGeometryError } from './castMoldDesign';
import { castStrandMotionExpected } from './castStrandNative';

function triangles(mesh: Mesh) {
  const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.index, result: Triangle[] = [];
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    const vertex = (j: number) => new Vector3().fromBufferAttribute(p, index ? index.getX(i + j) : i + j).applyMatrix4(mesh.matrixWorld);
    result.push(new Triangle(vertex(0), vertex(1), vertex(2)));
  }
  return result;
}
function boxInSolid(box: Box3, faces: readonly Triangle[]) {
  if (box.isEmpty()) return false;
  if (faces.some(face => box.intersectsTriangle(face))) return true;
  const center = box.getCenter(new Vector3()), hit = new Vector3();
  return [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].every(axis => [1, -1].every(sign => {
    const direction = axis.clone().multiplyScalar(sign), ray = new Ray(center, direction); let distance = Infinity, normal: Vector3 | null = null;
    for (const face of faces) if (ray.intersectTriangle(face.a, face.b, face.c, false, hit)) { const current = hit.distanceTo(center); if (current < distance) { distance = current; normal = face.getNormal(new Vector3()); } }
    return normal !== null && normal.dot(direction) > 0;
  }));
}
export function createCastMoldGuard(world: Object3D, own: Object3D, sourcePool: Mesh, replacedSen: Mesh, sampleUuid: string, predecessorLiquid: readonly Mesh[]) {
  world.updateWorldMatrix(true, true);
  const region = new Box3(new Vector3(538.25, 4.7, 9.8), new Vector3(538.85, 6.1, 10.2));
  const version = (a: ReturnType<Mesh['geometry']['getAttribute']>) => a instanceof BufferAttribute ? a.version : a.data.version;
  type Row = { source: Mesh; mesh: Mesh; instance: number | null; moving: boolean; geometry: Mesh['geometry']; position: ReturnType<Mesh['geometry']['getAttribute']>; version: number; index: Mesh['geometry']['index']; indexVersion: number; matrix: Matrix4; bounds: Box3; faces: Triangle[] };
  const rows: Row[] = [], retiredMaterial = new Set(predecessorLiquid);
  const add = (source: Mesh, mesh: Mesh, instance: number | null, moving: boolean) => {
    const bounds = new Box3().setFromObject(mesh, true); if (!bounds.intersectsBox(region)) return;
    const position = source.geometry.getAttribute('position'); rows.push({ source, mesh, instance, moving, geometry: source.geometry, position, version: version(position), index: source.geometry.index, indexVersion: source.geometry.index?.version ?? 0, matrix: mesh.matrixWorld.clone(), bounds, faces: triangles(mesh) });
  };
  world.traverse(object => {
    if (!(object instanceof Mesh) || object === sourcePool || retiredMaterial.has(object)) return;
    for (let parent: Object3D | null = object; parent; parent = parent.parent) if (parent === own) return;
    const kind = routeMeshKind(object, sampleUuid); if (kind === 'annotation' || kind === 'material') return;
    if (object instanceof InstancedMesh) {
      for (let i = 0; i < object.count; i++) { const matrix = new Matrix4(); object.getMatrixAt(i, matrix); matrix.premultiply(object.matrixWorld); const proxy = new Mesh(object.geometry, object.material); proxy.name = object.userData.designPrimitiveIds?.[i] ?? `${object.name}:${i}`; proxy.matrixAutoUpdate = false; proxy.matrix.copy(matrix); proxy.matrixWorld.copy(matrix); add(object, proxy, i, kind === 'moving-solid'); }
    } else add(object, object, null, kind === 'moving-solid');
  });
  const assertPreserved = () => {
    if (predecessorLiquid.some(mesh => mesh.visible)) throw new CastMoldGeometryError('선행 LF 유체가 아직 활성 상태입니다.');
    for (const row of rows) {
      row.source.updateWorldMatrix(true, false);
      let matrix = row.source.matrixWorld;
      if (row.instance !== null && row.source instanceof InstancedMesh) { matrix = new Matrix4(); row.source.getMatrixAt(row.instance, matrix); matrix.premultiply(row.source.matrixWorld); }
      if (row.source.geometry !== row.geometry || row.source.geometry.getAttribute('position') !== row.position || version(row.position) !== row.version || row.source.geometry.index !== row.index || (row.index?.version ?? 0) !== row.indexVersion || !row.moving && !matrix.equals(row.matrix) && !castStrandMotionExpected(row.source, matrix)) throw new CastMoldGeometryError(`기존 고정 형상 변경 ${row.mesh.name}`);
      if (!matrix.equals(row.matrix)) { if (row.instance !== null) { row.mesh.matrix.copy(matrix); row.mesh.matrixWorld.copy(matrix); } row.matrix.copy(matrix); row.bounds.setFromObject(row.mesh, true); row.faces = triangles(row.mesh); }
    }
  };
  const testBox = (bounds: Box3, name: string, local: readonly Mesh[] = []) => {
    const box = bounds.clone().expandByScalar(-1e-7);
    for (const row of rows) if (row.source !== replacedSen && box.intersectsBox(row.bounds) && boxInSolid(box, row.faces)) throw new CastMoldGeometryError(`고정 간섭 ${name} ↔ ${row.mesh.name} at ${box.min.toArray()}–${box.max.toArray()}; surface=${row.faces.some(face => box.intersectsTriangle(face))}`);
    for (const mesh of local) { mesh.updateWorldMatrix(true, false); if (box.intersectsBox(new Box3().setFromObject(mesh, true)) && boxInSolid(box, triangles(mesh))) throw new CastMoldGeometryError(`새 장치 간섭 ${name} ↔ ${mesh.name}`); }
  };
  const check = (liquid: readonly Mesh[], walls: readonly Mesh[]) => {
    assertPreserved();
    for (const mesh of liquid) if (mesh.visible) testBox(new Box3().setFromObject(mesh, true), mesh.name, walls);
    return { valid: true, static_meshes: rows.filter(row => !row.moving).length, moving_solids: rows.filter(row => row.moving).length, method: 'actual transformed static/instance triangle intersections and six nearest outward-face brackets; original open aperture is not filled by parity; fixed 1e-7 contact exclusion' };
  };
  const preflight = () => {
    assertPreserved();
    testBox(new Box3(new Vector3(d.feed_edge_x, d.floor_y, d.z - .05), new Vector3(538.70, d.floor_y + .002, d.z + .05)), '연속 바닥 압송 sweep');
    testBox(new Box3(new Vector3(d.feed_edge_x - .001, d.mold_floor_y + .0008, d.z - .02), new Vector3(d.feed_edge_x, d.feed_entry_y, d.z + .02)), '연속 노즐·몰드 낙하 sweep');
  };
  return { assertPreserved, check, preflight };
}
