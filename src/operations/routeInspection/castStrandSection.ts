import { Box3, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineLoop, Mesh, MeshBasicMaterial, ShapeUtils, Vector2, Vector3 } from 'three';
import { castStrandTriangles } from './castStrandGeometry';

export function castStrandSectionVertices(meshes: readonly Mesh[], z: number) {
  meshes.forEach(mesh => mesh.updateWorldMatrix(true, false));
  const points: Vector3[] = [], edges = new Map<number, Set<number>>();
  const index = (point: Vector3) => { const found = points.findIndex(other => other.distanceTo(point) < 1e-7); if (found >= 0) return found; points.push(point); return points.length - 1; };
  for (const face of meshes.flatMap(castStrandTriangles)) {
    const vertices = [face.a, face.b, face.c], hits: Vector3[] = [];
    const add = (point: Vector3) => { if (!hits.some(other => other.distanceTo(point) < 1e-9)) hits.push(point); };
    vertices.forEach((a, i) => {
      const b = vertices[(i + 1) % 3]; if (!b) return;
      if (Math.abs(a.z - z) < 1e-9) add(a.clone().setZ(z));
      if ((a.z - z) * (b.z - z) < 0) add(a.clone().lerp(b, (z - a.z) / (b.z - a.z)).setZ(z));
    });
    if (hits.length === 2 && hits[0] && hits[1]) {
      const a = index(hits[0]), b = index(hits[1]);
      if (a !== b) { edges.set(a, (edges.get(a) ?? new Set()).add(b)); edges.set(b, (edges.get(b) ?? new Set()).add(a)); }
    } else if (hits.length > 2) throw new Error('단면 평면과 겹친 실제 삼각형: 경계 연결 필요');
  }
  if (edges.size < 3 || [...edges.values()].some(neighbors => neighbors.size !== 2)) throw new Error(`실제 삼각형 단면의 닫힌 경계를 확인할 수 없습니다: ${meshes.map(mesh => mesh.name).join(', ')}`);
  const result: Vector3[] = []; let previous = -1, current = 0;
  do {
    const point = points[current], next = [...(edges.get(current) ?? [])].find(value => value !== previous);
    if (!point || next === undefined || result.length >= edges.size) throw new Error('실제 단면 경계 연결 실패');
    result.push(point); previous = current; current = next;
  } while (current !== 0);
  if (result.length !== edges.size) throw new Error('여러 단면 경계는 이 표시에 지원되지 않습니다.');
  return result;
}

function displayBody(name: string, fill: string, stroke: string, order: number) {
  const mesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ color: fill, side: DoubleSide, depthTest: false, depthWrite: false, toneMapped: false }));
  const edge = new LineLoop(new BufferGeometry(), new LineBasicMaterial({ color: stroke, depthTest: false, depthWrite: false, toneMapped: false }));
  mesh.name = `${name}:actualSectionFill`; edge.name = `${name}:derivedEdgeOutline`;
  mesh.userData = edge.userData = { annotation: true, routeSceneKind: 'annotation', display_only: true };
  mesh.renderOrder = order; edge.renderOrder = order + 1;
  const update = (points: readonly Vector3[], origin: Vector3) => {
    const positions = points.flatMap(point => point.clone().sub(origin).toArray()), geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setIndex(ShapeUtils.triangulateShape(points.map(point => new Vector2(point.x - origin.x, point.y - origin.y)), []).flat());
    mesh.geometry.dispose(); mesh.geometry = geometry;
    const line = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(positions, 3)); edge.geometry.dispose(); edge.geometry = line;
  };
  return { mesh, edge, update, dispose: () => { mesh.geometry.dispose(); edge.geometry.dispose(); mesh.material.dispose(); edge.material.dispose(); } };
}

export function createCastStrandSection(surfaces: readonly Mesh[], sample: Mesh, origin: Vector3) {
  const group = new Group(), roll = displayBody('originalSupportRoll', '#183b47', '#5ee4e8', 1000), sheet = displayBody('same8mLSample', '#e16a0a', '#b94700', 1002);
  group.name = 'castStrandActualVertexSectionZ10'; group.userData = { annotation: true, routeSceneKind: 'annotation', display_only: true };
  group.position.copy(origin); group.add(roll.mesh, roll.edge, sheet.mesh, sheet.edge); group.visible = false;
  const apply = (enabled: boolean) => {
    group.visible = enabled; if (!enabled) return null;
    const rollVertices = castStrandSectionVertices(surfaces, origin.z), sampleVertices = castStrandSectionVertices([sample], origin.z);
    roll.update(rollVertices, origin); sheet.update(sampleVertices, origin); group.updateMatrixWorld(true);
    const radius = Math.max(...rollVertices.map(point => Math.hypot(point.x - origin.x, point.y - origin.y)));
    const bounds = new Box3(origin.clone().add(new Vector3(-radius, -radius, 0)), origin.clone().add(new Vector3(radius + .035, radius, 0)));
    for (const point of sampleVertices) bounds.expandByPoint(point);
    const fact = (meshes: readonly Mesh[], vertices: readonly Vector3[]) => ({ source_mesh_uuid: meshes[0]?.uuid, source_geometry_uuid: meshes[0]?.geometry.uuid, source_mesh_uuids: meshes.map(mesh => mesh.uuid), source_geometry_uuids: meshes.map(mesh => mesh.geometry.uuid), vertices_m: vertices.map(point => point.toArray()), area_m2: Math.abs(vertices.reduce((sum, point, i) => { const next = vertices[(i + 1) % vertices.length]; return next ? sum + (point.x - origin.x) * (next.y - origin.y) - (next.x - origin.x) * (point.y - origin.y) : sum; }, 0)) / 2 });
    return { bounds, observation: { display_only: true, authority: 'closed loop stitched from actual transformed triangle / Z plane intersection segments; no convex hull', endpoint_weld_tolerance_m: 1e-7, plane_z_m: origin.z, label: '원본 지지 롤 · 실제 꼭짓점 기반 표시 단면 Z=10m', outline: 'derived boundary, one display pixel; physical thickness unchanged', front_hardware: 'camera clipping slab excludes foreground; all solids retained in collision', root_uuid: group.uuid, roll: fact(surfaces, rollVertices), sample: fact([sample], sampleVertices) } };
  };
  return { group, apply, dispose: () => { group.removeFromParent(); roll.dispose(); sheet.dispose(); } };
}
