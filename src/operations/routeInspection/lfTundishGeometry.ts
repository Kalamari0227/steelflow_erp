import { Box3, BufferAttribute, InstancedMesh, Matrix4, Mesh, Ray, Triangle, Vector3 } from 'three';
import type { Object3D } from 'three';
import { OBB } from 'three/addons/math/OBB.js';
import { LfTundishGeometryError } from './lfTundishDesign';
import { routeMeshKind } from './routeSceneSemantics';
import { castStrandMatrixPreserved } from './castStrandNative';

const attributeVersion = (attribute: ReturnType<Mesh['geometry']['getAttribute']>) => attribute instanceof BufferAttribute ? attribute.version : attribute.data.version;

export function lfTundishMeshVolume(mesh: Mesh) {
  mesh.updateWorldMatrix(true, false);
  const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.index, matrix = mesh.matrixWorld.clone().setPosition(0, 0, 0);
  let volume = 0;
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    const vertex = (j: number) => new Vector3().fromBufferAttribute(p, index ? index.getX(i + j) : i + j).applyMatrix4(matrix);
    volume += vertex(0).dot(vertex(1).cross(vertex(2))) / 6;
  }
  return Math.abs(volume);
}
export function lfTundishMeshFact(mesh: Mesh) {
  mesh.updateWorldMatrix(true, false); let visible = mesh.visible; for (let p = mesh.parent; p; p = p.parent) visible &&= p.visible;
  return { name: mesh.name, mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null, visible, world_matrix: mesh.matrixWorld.toArray(), position_m: mesh.getWorldPosition(new Vector3()).toArray(), bounds_m: new Box3().setFromObject(mesh, true), volume_m3: mesh.visible ? lfTundishMeshVolume(mesh) : 0, source_sample_uuid: mesh.userData.source_sample_uuid ?? null };
}
function obb(mesh: Mesh) {
  mesh.geometry.computeBoundingBox();
  const shape = new OBB().fromBox3(mesh.geometry.boundingBox ?? new Box3()).applyMatrix4(mesh.matrixWorld); shape.halfSize.addScalar(-1e-7); return shape;
}
function faces(mesh: Mesh) {
  const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.index, result: Triangle[] = [];
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    const v = (j: number) => new Vector3().fromBufferAttribute(p, index ? index.getX(i + j) : i + j).applyMatrix4(mesh.matrixWorld); result.push(new Triangle(v(0), v(1), v(2)));
  }
  return result;
}
function solidBox(box: Box3, triangles: readonly Triangle[]) {
  if (triangles.some(triangle => box.intersectsTriangle(triangle))) return true;
  const ray = new Ray(box.getCenter(new Vector3()), new Vector3(1, .173, .327).normalize()), target = new Vector3(), hits: number[] = [];
  for (const triangle of triangles) if (ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, target)) { const distance = target.distanceTo(ray.origin); if (!hits.some(value => Math.abs(value - distance) < 1e-7)) hits.push(distance); }
  return hits.length % 2 === 1;
}
export function createLfTundishCollisionCheck(world: Object3D, own: Object3D, bowl: readonly Mesh[], liquid: Mesh, dynamic: readonly Object3D[] = [], sameSampleUuid?: string) {
  world.updateWorldMatrix(true, true);
  type Obstacle = { mesh: Mesh; source: Mesh; instance: number | null; moving: boolean; bounds: Box3; triangles: Triangle[] | null; readonly rest: Matrix4; matrix: Matrix4; geometry: Mesh['geometry']; position: ReturnType<Mesh['geometry']['getAttribute']>; positionVersion: number; index: Mesh['geometry']['index']; indexVersion: number };
  const excluded = new Set<Object3D>([...bowl, liquid]), staticRows: Obstacle[] = [];
  const classification = { annotations: [] as string[], materials: [] as string[], moving_solids: [] as string[], static_solids: 0 };
  const register = (mesh: Mesh, source = mesh, instance: number | null = null, moving = false) => {
    const position = source.geometry.getAttribute('position'), index = source.geometry.index;
    staticRows.push({ mesh, source, instance, moving, bounds: new Box3().setFromObject(mesh, true), triangles: null, rest: mesh.matrixWorld.clone(), matrix: mesh.matrixWorld.clone(), geometry: source.geometry, position, positionVersion: attributeVersion(position), index, indexVersion: index?.version ?? 0 });
    if (moving) classification.moving_solids.push(mesh.name); else classification.static_solids++;
  };
  world.traverse(object => {
    if (!(object instanceof Mesh) || excluded.has(object)) return;
    for (let p: Object3D | null = object; p; p = p.parent) if (p === own || dynamic.includes(p)) return;
    const kind = routeMeshKind(object, sameSampleUuid);
    if (kind === 'annotation') { classification.annotations.push(object.name); return; }
    if (kind === 'material') { classification.materials.push(object.name); return; }
    if (object instanceof InstancedMesh) {
      for (let i = 0; i < object.count; i++) {
        const matrix = new Matrix4(); object.getMatrixAt(i, matrix); matrix.premultiply(object.matrixWorld);
        const mesh = new Mesh(object.geometry, object.material); mesh.name = object.userData.designPrimitiveIds?.[i] ?? `${object.name}:${i}`; mesh.matrixAutoUpdate = false; mesh.matrix.copy(matrix); mesh.matrixWorld.copy(matrix);
        const bounds = new Box3().setFromObject(mesh, true);
        if (bounds.max.x < 227.4 || bounds.min.x > 539 || bounds.max.z < 9.15 || bounds.min.z > 10.5 || bounds.min.y > 7.25 || bounds.max.y < -.01) continue;
        register(mesh, object, i, kind === 'moving-solid');
      }
      return;
    }
    register(object, object, null, kind === 'moving-solid');
  });
  const hardware: Mesh[] = []; [own, ...dynamic].forEach(root => root.traverse(object => { if (object instanceof Mesh) hardware.push(object); }));
  const inheritedSets = dynamic.map(root => { const set = new Set<Object3D>(); root.traverse(object => set.add(object)); return set; });
  let checkedPairs = 0, staticCandidates = 0;
  const assertPreserved = () => {
    for (const row of staticRows) {
      row.source.updateWorldMatrix(true, false);
      const position = row.source.geometry.getAttribute('position'), index = row.source.geometry.index;
      if (row.source.geometry !== row.geometry || position !== row.position || attributeVersion(position) !== row.positionVersion || index !== row.index || (index?.version ?? 0) !== row.indexVersion) throw new LfTundishGeometryError(`기존 고정 형상 변경 ${row.mesh.name}`);
      let current = row.source.matrixWorld;
      if (row.instance !== null && row.source instanceof InstancedMesh) { current = new Matrix4(); row.source.getMatrixAt(row.instance, current); current.premultiply(row.source.matrixWorld); }
      if (!row.moving && !(row.instance === null ? castStrandMatrixPreserved(row.source, row.rest) : current.equals(row.rest))) throw new LfTundishGeometryError(`기존 고정 형상 변경 ${row.mesh.name}`);
      if (current.equals(row.matrix)) continue;
      if (row.instance !== null) { row.mesh.matrix.copy(current); row.mesh.matrixWorld.copy(current); }
      row.matrix.copy(current); row.bounds.setFromObject(row.mesh, true); row.triangles = null;
    }
  };
  const mating = (a: Mesh, b: Mesh) => {
    const roleA = String(a.userData.physical_role), roleB = String(b.userData.physical_role);
    const pair = [roleA, roleB];
    if (pair.includes('tilt-shaft') && pair.includes('trunnion-arm')) return Math.sign(a.position.z) === Math.sign(b.position.z);
    const shaft = typeof a.userData.shaft_radius_m === 'number' ? a : typeof b.userData.shaft_radius_m === 'number' ? b : null;
    const ring = typeof a.userData.bore_radius_m === 'number' ? a : typeof b.userData.bore_radius_m === 'number' ? b : null;
    if (!shaft || !ring) return false;
    const delta = shaft.getWorldPosition(new Vector3()).sub(ring.getWorldPosition(new Vector3())), axis = new Vector3(0, 0, 1).transformDirection(ring.matrixWorld);
    return delta.addScaledVector(axis, -delta.dot(axis)).length() < 1e-7 && shaft.userData.shaft_radius_m <= ring.userData.bore_radius_m + 1e-9;
  };
  const check = () => {
    assertPreserved();
    own.updateWorldMatrix(true, true); bowl.forEach(mesh => mesh.updateWorldMatrix(true, false));
    const moving = [...hardware, ...bowl], boxes = moving.map(mesh => new Box3().setFromObject(mesh, true).expandByScalar(-1e-7)), obbs = moving.map(obb);
    for (let i = 0; i < moving.length; i++) {
      const mesh = moving[i], box = boxes[i], local = obbs[i]; if (!mesh || !box || !local) continue;
      for (const row of staticRows) {
        if (!box.intersectsBox(row.bounds)) continue;
        staticCandidates++; row.triangles ??= faces(row.mesh);
        if (solidBox(box, row.triangles)) throw new LfTundishGeometryError(`고정 간섭 ${mesh.name} ↔ ${row.mesh.name}`);
      }
      for (let j = i + 1; j < moving.length; j++) {
        const other = moving[j], otherBox = boxes[j], otherObb = obbs[j]; if (!other || !otherBox || !otherObb) continue;
        if (inheritedSets.some(set => set.has(mesh) && set.has(other))) continue;
        checkedPairs++;
        if (!box.intersectsBox(otherBox) || !local.intersectsOBB(otherObb) || mating(mesh, other)) continue;
        throw new LfTundishGeometryError(`자체 간섭 ${mesh.name} ↔ ${other.name}`);
      }
    }
    return { valid: true, checked_pairs: checkedPairs, static_candidates: staticCandidates, static_meshes: staticRows.length, classification, method: 'actual static and current moving-solid triangles including design instances; rigid OBB self separation; finite named shaft bores; existing carrier internal proof inherited' };
  };
  const capture = () => { own.updateWorldMatrix(true, true); return [...hardware, ...bowl].map(mesh => { mesh.updateWorldMatrix(true, false); return { mesh, box: new Box3().setFromObject(mesh, true) }; }); };
  const checkSweep = (start: ReturnType<typeof capture>, end: ReturnType<typeof capture>, rotation?: { readonly meshes: ReadonlySet<Mesh>; readonly pivot: Vector3 }) => {
    assertPreserved();
    const radial = (mesh: Mesh) => {
      const p = mesh.geometry.getAttribute('position'); let radius = 0, minZ = Infinity, maxZ = -Infinity;
      for (let i = 0; i < p.count; i++) { const v = new Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).sub(rotation?.pivot ?? new Vector3()); radius = Math.max(radius, Math.hypot(v.x, v.y)); minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z); }
      const pivot = rotation?.pivot ?? new Vector3(); return new Box3(new Vector3(pivot.x - radius, pivot.y - radius, pivot.z + minZ), new Vector3(pivot.x + radius, pivot.y + radius, pivot.z + maxZ));
    };
    const starts = start.map(row => rotation?.meshes.has(row.mesh) ? radial(row.mesh) : row.box), ends = end.map(row => rotation?.meshes.has(row.mesh) ? radial(row.mesh) : row.box);
    for (let i = 0; i < start.length; i++) {
      const a = starts[i], b = ends[i], row = start[i]; if (!a || !b || !row) continue;
      const sweep = a.clone().union(b).expandByScalar(-1e-7);
      for (const fixed of staticRows) {
        if (!sweep.intersectsBox(fixed.bounds)) continue;
        fixed.triangles ??= faces(fixed.mesh);
        if (solidBox(sweep, fixed.triangles)) throw new LfTundishGeometryError(`연속 고정 sweep ${row.mesh.name} ↔ ${fixed.mesh.name}`);
      }
      for (let j = i + 1; j < start.length; j++) {
        const other = start[j], c = starts[j], e = ends[j]; if (!other || !c || !e || inheritedSets.some(set => set.has(row.mesh) && set.has(other.mesh)) || rotation?.meshes.has(row.mesh) && rotation.meshes.has(other.mesh) || mating(row.mesh, other.mesh)) continue;
        let low = 0, high = 1, separated = false;
        for (const axis of ['x', 'y', 'z'] as const) for (const [g0, g1] of [[a.max[axis] - c.min[axis] - 2e-7, b.max[axis] - e.min[axis] - 2e-7], [c.max[axis] - a.min[axis] - 2e-7, e.max[axis] - b.min[axis] - 2e-7]]) {
          if (g0 === undefined || g1 === undefined) continue;
          if (g0 <= 0 && g1 <= 0) { separated = true; break; }
          if (g0 <= 0 && g1 > 0) low = Math.max(low, -g0 / (g1 - g0));
          if (g0 > 0 && g1 <= 0) high = Math.min(high, g0 / (g0 - g1));
        }
        if (!separated && low < high) throw new LfTundishGeometryError(`연속 자체 sweep ${row.mesh.name} ↔ ${other.mesh.name}`);
      }
    }
    return { checked_mesh_sweeps: start.length, static_meshes: staticRows.length };
  };
  return { check, capture, checkSweep, assertPreserved, classification };
}
