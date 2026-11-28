import { Box3, Mesh, Ray, Triangle, Vector3 } from 'three';
import type { Group, Object3D } from 'three';
import { FIRST_LADLE_LF_DESIGN as d, FIRST_LADLE_LF_PHASES, FirstLadleLfGeometryError } from './firstLadleLfDesign';
import { initialFirstLadleLfState, sampleFirstLadleLf } from './firstLadleLfState';
import type { buildFirstLadleLfHardware } from './firstLadleLfHardware';

export const firstLadleLfBounds = (mesh: Mesh) => new Box3().setFromObject(mesh, mesh.userData.physical_role === 'wheel' || mesh.userData.physical_role === 'bearing' || mesh.userData.physical_role === 'axle');
export const firstLadleLfActual = (mesh: Mesh) => {
  mesh.updateWorldMatrix(true, false); let visible = mesh.visible;
  for (let p = mesh.parent; p; p = p.parent) visible &&= p.visible;
  return { name: mesh.name, mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null, visible, local_matrix: mesh.matrix.toArray(), world_matrix: mesh.matrixWorld.toArray(), position_m: mesh.getWorldPosition(new Vector3()).toArray(), scale_m: mesh.getWorldScale(new Vector3()).toArray(), bounds_m: firstLadleLfBounds(mesh), origin: mesh.userData.origin ?? 'EXISTING' };
};
const interior = (box: Box3) => box.clone().expandByScalar(-1e-7);
function triangles(mesh: Mesh) {
  const p = mesh.geometry.getAttribute('position'), index = mesh.geometry.index, faces: Triangle[] = [];
  for (let i = 0; i < (index?.count ?? p.count); i += 3) {
    const vertex = (offset: number) => new Vector3().fromBufferAttribute(p, index ? index.getX(i + offset) : i + offset).applyMatrix4(mesh.matrixWorld);
    faces.push(new Triangle(vertex(0), vertex(1), vertex(2)));
  }
  return faces;
}
function intersectsSolid(box: Box3, faces: readonly Triangle[]) {
  if (faces.some(face => box.intersectsTriangle(face))) return true;
  const ray = new Ray(box.getCenter(new Vector3()), new Vector3(1, .173, .327).normalize()), target = new Vector3(), distances: number[] = [];
  for (const face of faces) if (ray.intersectTriangle(face.a, face.b, face.c, false, target)) {
    const distance = target.distanceTo(ray.origin);
    if (!distances.some(value => Math.abs(value - distance) < 1e-7)) distances.push(distance);
  }
  return distances.length % 2 === 1;
}
export function validateFirstLadleLfSelfSweeps(hardware: ReturnType<typeof buildFirstLadleLfHardware>, bowl: readonly Mesh[]) {
  const curved: Mesh[] = [], boxes: Mesh[] = [];
  hardware.cart.traverse(object => { if (object instanceof Mesh) (['wheel', 'axle', 'bearing'].includes(String(object.userData.physical_role)) ? curved : boxes).push(object); });
  const floor = bowl[0]; if (!floor) throw new FirstLadleLfGeometryError('같은 래들 바닥 필요');
  const floorBounds = firstLadleLfBounds(floor), origin = floorBounds.getCenter(new Vector3()); origin.y = floorBounds.min.y;
  const bowlBounds = bowl.map(mesh => firstLadleLfBounds(mesh).translate(new Vector3(d.start_x, d.underside_y, d.z).sub(origin)));
  const base = initialFirstLadleLfState('self-sweep'); let elapsed = 0, checkedPairs = 0;
  const matingPairs = hardware.axles.flatMap(axle => [...hardware.wheels, ...hardware.bearings].filter(ring => Math.abs(ring.position.x - axle.position.x) < 1e-9).map(ring => {
    const positions = ring.geometry.getAttribute('position'); let inner = Infinity;
    for (let i = 0; i < positions.count; i++) inner = Math.min(inner, Math.hypot(positions.getX(i), positions.getY(i)));
    const shaft = axle.geometry.getAttribute('position'); let radius = 0;
    for (let i = 0; i < shaft.count; i++) radius = Math.max(radius, Math.hypot(shaft.getX(i), shaft.getZ(i)));
    if (Math.abs(ring.position.y - axle.position.y) > 1e-9 || radius > inner + 1e-7 || Math.abs(radius - inner) > 1e-6) throw new FirstLadleLfGeometryError('자체 axle·유한 ring bore 접촉 불일치');
    return { axle_uuid: axle.uuid, ring_uuid: ring.uuid, radial_residual_m: inner - radius, authority: 'finite_mesh_vertices' };
  }));
  try {
    for (const phase of FIRST_LADLE_LF_PHASES) {
      const a = sampleFirstLadleLf({ ...base, elapsed_s: elapsed }, hardware.dockTop), b = sampleFirstLadleLf({ ...base, elapsed_s: elapsed + phase.duration_s }, hardware.dockTop);
      hardware.apply(a);
      const curvedStart = curved.map(mesh => ({ mesh, box: firstLadleLfBounds(mesh), faces: triangles(mesh) }));
      const atBowl = (pose: typeof a) => bowlBounds.map(box => box.clone().translate(new Vector3(pose.bowl_position_m[0] - d.start_x, pose.bowl_position_m[1] - d.underside_y, 0)));
      const starts = [...boxes.map(firstLadleLfBounds), ...atBowl(a)]; hardware.apply(b);
      const ends = [...boxes.map(firstLadleLfBounds), ...atBowl(b)], names = [...boxes, ...bowl].map(mesh => mesh.name);
      for (let i = 0; i < starts.length; i++) {
        const start = starts[i], end = ends[i]; if (!start || !end) continue;
        const delta = end.getCenter(new Vector3()).sub(start.getCenter(new Vector3()));
        for (let j = i + 1; j < starts.length; j++) {
          const other = starts[j], otherEnd = ends[j]; if (!other || !otherEnd) continue;
          const relative = delta.clone().sub(otherEnd.getCenter(new Vector3()).sub(other.getCenter(new Vector3()))), sweep = interior(start.clone().union(start.clone().translate(relative)));
          if (sweep.intersectsBox(interior(other))) throw new FirstLadleLfGeometryError(`자체 연속 간섭 ${phase.id}: ${names[i]} ↔ ${names[j]}`);
          checkedPairs++;
        }
        curvedStart.forEach(row => {
          const curvedEnd = firstLadleLfBounds(row.mesh), relative = delta.clone().sub(curvedEnd.getCenter(new Vector3()).sub(row.box.getCenter(new Vector3()))), sweep = interior(start.clone().union(start.clone().translate(relative)));
          if (sweep.intersectsBox(interior(row.box)) && intersectsSolid(sweep, row.faces)) throw new FirstLadleLfGeometryError(`자체 유한 축/바퀴 간섭 ${phase.id}: ${names[i]} ↔ ${row.mesh.name}`);
          checkedPairs++;
        });
      }
      elapsed += phase.duration_s;
    }
    const fixed: Mesh[] = []; hardware.fixed.traverse(mesh => { if (mesh instanceof Mesh) fixed.push(mesh); });
    for (let i = 0; i < fixed.length; i++) for (const other of fixed.slice(i + 1)) {
      const mesh = fixed[i]; if (!mesh) continue;
      if (interior(firstLadleLfBounds(mesh)).intersectsBox(interior(firstLadleLfBounds(other)))) throw new FirstLadleLfGeometryError(`자체 고정 지지 간섭 ${mesh.name} ↔ ${other.name}`);
      checkedPairs++;
    }
  } finally { hardware.apply(sampleFirstLadleLf(base, hardware.dockTop)); }
  return { checked_pairs: checkedPairs, method: 'continuous relative axis-translation slabs; finite curved mesh candidates; named coaxial ring/shaft contact', mating_pairs: matingPairs, wheel_polygon_radial_error_bound_m: .03 * (1 - Math.cos(Math.PI / 512)) };
}
export function validateFirstLadleLfSweeps(hardware: ReturnType<typeof buildFirstLadleLfHardware>, bowl: readonly Mesh[], obstacles: Object3D, ownGroup: Group) {
  obstacles.updateWorldMatrix(true, true); ownGroup.updateWorldMatrix(true, true);
  const excluded = new Set(bowl), staticMeshes: Mesh[] = [], annotations: string[] = [];
  obstacles.traverse(object => {
    if (!(object instanceof Mesh) || excluded.has(object)) return;
    for (let parent: Object3D | null = object; parent; parent = parent.parent) if (parent === ownGroup) return;
    if (object.userData.footprintId || object.name.startsWith('sameTracer') || object.name.endsWith('_contact') || object.name.startsWith('axis_')) { annotations.push(object.name || String(object.userData.footprintId)); return; }
    staticMeshes.push(object);
  });
  const fixed: Mesh[] = [], moving: Mesh[] = []; hardware.fixed.traverse(o => { if (o instanceof Mesh) fixed.push(o); }); hardware.cart.traverse(o => { if (o instanceof Mesh) moving.push(o); });
  const rows = [...staticMeshes, ...fixed].map(mesh => ({ mesh, bounds: firstLadleLfBounds(mesh), matrix: mesh.matrixWorld.clone(), geometry: mesh.geometry, faces: null as Triangle[] | null }));
  let triangleCandidates = 0, checkedSweeps = 0; const corridor = new Box3();
  const check = (name: string, sweep: Box3, movingMesh?: Mesh) => {
    const inside = interior(sweep);
    corridor.union(sweep);
    for (const row of rows) {
      if (!inside.intersectsBox(interior(row.bounds))) continue;
      if (movingMesh?.userData.physical_role === 'wheel' && row.mesh.userData.physical_role === 'rail') continue;
      triangleCandidates++; row.faces ??= triangles(row.mesh);
      if (intersectsSolid(inside, row.faces)) throw new FirstLadleLfGeometryError(`${name} 연속 sweep ↔ ${row.mesh.name} 간섭`);
    }
    checkedSweeps++;
  };
  const bowlStart = bowl.map(mesh => firstLadleLfBounds(mesh)), base = initialFirstLadleLfState('sweep-proof');
  let elapsed = 0;
  for (const phase of FIRST_LADLE_LF_PHASES) {
    const a = sampleFirstLadleLf({ ...base, elapsed_s: elapsed }, hardware.dockTop), b = sampleFirstLadleLf({ ...base, elapsed_s: elapsed + phase.duration_s }, hardware.dockTop);
    hardware.apply(a); const starts = moving.map(mesh => firstLadleLfBounds(mesh)); hardware.apply(b);
    moving.forEach((mesh, index) => { const start = starts[index]; if (start) check(`${phase.id}:${mesh.name}`, start.clone().union(firstLadleLfBounds(mesh)), mesh); });
    bowl.forEach((mesh, index) => {
      const start = bowlStart[index]; if (!start) return;
      const translated = (pose: typeof a) => start.clone().translate(new Vector3(pose.bowl_position_m[0] - d.start_x, pose.bowl_position_m[1] - d.underside_y, 0));
      check(`${phase.id}:${mesh.name}`, translated(a).union(translated(b)));
    });
    elapsed += phase.duration_s;
  }
  for (const mesh of fixed) {
    const inside = interior(firstLadleLfBounds(mesh));
    for (const row of rows.filter(row => staticMeshes.includes(row.mesh))) {
      if (!inside.intersectsBox(interior(row.bounds))) continue;
      triangleCandidates++; row.faces ??= triangles(row.mesh);
      if (intersectsSolid(inside, row.faces)) throw new FirstLadleLfGeometryError(`신규 ${mesh.name} ↔ 원본/기존 ${row.mesh.name} 간섭`);
    }
  }
  hardware.apply(sampleFirstLadleLf(base, hardware.dockTop));
  const relevant = rows.filter(row => corridor.intersectsBox(row.bounds));
  const self = validateFirstLadleLfSelfSweeps(hardware, bowl);
  return { method: 'axis-translation swept solid bounds; candidate static triangles plus solid containment', checked_sweeps: checkedSweeps, checked_static_meshes: staticMeshes.length, triangle_candidates: triangleCandidates, excluded_annotations: annotations, local_ground_datum_y_m: 0, self,
    assertPreserved: () => { for (const row of relevant) { row.mesh.updateWorldMatrix(true, false); if (row.mesh.geometry !== row.geometry || !row.mesh.matrixWorld.equals(row.matrix)) throw new FirstLadleLfGeometryError(`검증 후 경로 장애물 변경: ${row.mesh.name}`); } },
  };
}
