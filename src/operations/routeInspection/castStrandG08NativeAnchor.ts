import { Box3, BufferGeometry, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, Triangle, Vector3 } from 'three';
import type { Object3D } from 'three';
import { G08_NATIVE_ANCHOR_DATA as data } from './castStrandG08NativeAnchorData';

type Triple = readonly [number, number, number];
export type G08NativeSourceHandle = { readonly semantic: string; readonly mesh: Mesh; readonly instanceIndex?: number };
export type G08NativeAnchorBinding = {
  readonly sourceRoot: Object3D; readonly sources: readonly G08NativeSourceHandle[]; readonly asset_sha256: string;
  readonly oldCaps: { readonly root: Object3D; readonly sources: readonly G08NativeSourceHandle[] };
};
const tolerance = 1e-8, tuple = (p: Vector3): Triple => [p.x, p.y, p.z];
export class G08NativeAnchorGeometryError extends Error {
  readonly code = 'G08_NATIVE_ANCHOR_GEOMETRY';
  constructor(message: string) { super(message); this.name = 'G08NativeAnchorGeometryError'; }
}
function lineage(mesh: Object3D): string {
  const out: string[] = []; for (let p: Object3D | null = mesh; p; p = p.parent) out.push(p.uuid); return out.join('/');
}
function within(mesh: Object3D, root: Object3D): boolean {
  for (let p: Object3D | null = mesh; p; p = p.parent) if (p === root) return true; return false;
}
function world(handle: G08NativeSourceHandle): Matrix4 {
  handle.mesh.updateWorldMatrix(true, false); const matrix = handle.mesh.matrixWorld.clone();
  if (handle.mesh instanceof InstancedMesh) {
    const i = handle.instanceIndex;
    if (i === undefined || !Number.isSafeInteger(i) || i < 0 || i >= handle.mesh.count) throw new G08NativeAnchorGeometryError('Actual instance identity required');
    const instance = new Matrix4(); handle.mesh.getMatrixAt(i, instance); matrix.multiply(instance);
  } else if (handle.instanceIndex !== undefined) throw new G08NativeAnchorGeometryError('Instance identity supplied for plain mesh');
  if (!matrix.elements.every(Number.isFinite) || matrix.determinant() <= 0) throw new G08NativeAnchorGeometryError('Invalid actual source transform');
  return matrix;
}
function geometry(handle: G08NativeSourceHandle) {
  const matrix = world(handle), p = handle.mesh.geometry.getAttribute('position'), index = handle.mesh.geometry.index;
  if (!p || p.itemSize !== 3) throw new G08NativeAnchorGeometryError('Actual position triples required');
  const vertices = Array.from({ length: p.count }, (_, i) => new Vector3().fromBufferAttribute(p, i));
  const order = index ? Array.from({ length: index.count }, (_, i) => index.getX(i)) : vertices.map((_, i) => i);
  if (!order.length || order.length % 3 || handle.mesh.geometry.drawRange.start !== 0 || handle.mesh.geometry.drawRange.count < order.length)
    throw new G08NativeAnchorGeometryError('Incomplete actual triangle range');
  const points = vertices.map(v => v.clone().applyMatrix4(matrix)), triangles: Triangle[] = [];
  for (let i = 0; i < order.length; i += 3) {
    const at = (k: number) => { const j = order[k], v = j === undefined ? undefined : points[j];
      if (!v || !Number.isSafeInteger(j) || !v.toArray().every(Number.isFinite)) throw new G08NativeAnchorGeometryError('Invalid actual source index'); return v; };
    const triangle = new Triangle(at(i), at(i + 1), at(i + 2));
    if (triangle.getArea() <= 0) throw new G08NativeAnchorGeometryError('Degenerate actual source face'); triangles.push(triangle);
  }
  const bound = new Box3().setFromPoints(points);
  return { matrix, vertices, points, triangles, order, bounds_m: [tuple(bound.min), tuple(bound.max)] as const,
    key: JSON.stringify([handle.mesh.uuid, handle.mesh.geometry.uuid, handle.instanceIndex,
      vertices.map(tuple), order, handle.mesh.geometry.drawRange, matrix.elements]) };
}
/** Face-edge connectivity excludes bodies meeting only at a point or a vertex. */
export function inspectG08NativeAnchorTopology(mesh: Mesh) {
  const actual = geometry({ semantic: mesh.name, mesh }), welded = new Map<string, number>();
  const vertexIds = actual.vertices.map(p => { const key = p.toArray().join('/'), existing = welded.get(key);
    if (existing !== undefined) return existing; const id = welded.size; welded.set(key,id); return id; });
  const edges = new Map<string, { faces: number[]; orientation: number }>(), adjacent = new Map<number, Set<number>>();
  let volume = 0; const centroid = new Vector3();
  for (let i = 0; i < actual.order.length; i += 3) {
    const face = i / 3, vertices = actual.order.slice(i,i+3).map(j => vertexIds[j]);
    for (let k = 0; k < 3; k++) {
      const a = vertices[k], b = vertices[(k+1)%3];
      if (a === undefined || b === undefined || a === b) throw new G08NativeAnchorGeometryError('Degenerate welded fixture face');
      const key = `${Math.min(a,b)}/${Math.max(a,b)}`, edge = edges.get(key) ?? { faces: [], orientation: 0 };
      edge.faces.push(face); edge.orientation += a < b ? 1 : -1; edges.set(key,edge);
    }
    const a = actual.vertices[actual.order[i] ?? -1], b = actual.vertices[actual.order[i+1] ?? -1], c = actual.vertices[actual.order[i+2] ?? -1];
    if (!a || !b || !c) throw new G08NativeAnchorGeometryError('Fixture volume index');
    const tetrahedron = a.dot(b.clone().cross(c)) / 6; volume += tetrahedron;
    centroid.add(a.clone().add(b).add(c).multiplyScalar(tetrahedron/4));
  }
  for (const edge of edges.values()) for (const a of edge.faces) for (const b of edge.faces) if (a !== b) {
    const neighbors = adjacent.get(a) ?? new Set<number>(); neighbors.add(b); adjacent.set(a,neighbors);
  }
  const reached = new Set<number>(), queue = [0];
  for (const face of queue) if (!reached.has(face)) { reached.add(face); queue.push(...(adjacent.get(face) ?? [])); }
  return { closed: [...edges.values()].every(e => e.faces.length === 2 && e.orientation === 0),
    connected: reached.size === actual.triangles.length, indexed: mesh.geometry.index !== null,
    vertices: welded.size, triangles: actual.triangles.length, volume_m3: volume * actual.matrix.determinant(),
    center_of_mass_m:tuple(centroid.divideScalar(volume).applyMatrix4(actual.matrix)),bounds_m: actual.bounds_m };
}
function nearest(shape: ReturnType<typeof geometry>, point: Vector3, normal: Vector3) {
  let hit: { triangle: number; point: Vector3; normal: Vector3; distance: number; vertices_m: readonly Triple[] } | null = null;
  for (const [i, tri] of shape.triangles.entries()) {
    const n = tri.getNormal(new Vector3()); if (n.dot(normal) < 1 - 1e-10) continue;
    const p = tri.closestPointToPoint(point, new Vector3()), distance = p.distanceTo(point);
    if (!hit || distance < hit.distance) hit = { triangle: i, point: p, normal: n, distance, vertices_m: [tuple(tri.a), tuple(tri.b), tuple(tri.c)] };
  }
  return hit;
}
function matches(handle: G08NativeSourceHandle, reference: { readonly positions: readonly Triple[]; readonly indices: readonly number[] | null; readonly world_matrix: readonly number[] }) {
  const actual = geometry(handle), order = reference.indices ?? reference.positions.map((_, i) => i);
  return actual.vertices.length === reference.positions.length && actual.order.length === order.length
    && actual.vertices.every((p, i) => p.toArray().every((v, k) => v === reference.positions[i]?.[k]))
    && actual.order.every((v, i) => v === order[i]) && actual.matrix.elements.every((v, i) => Math.abs(v - (reference.world_matrix[i] ?? Infinity)) < tolerance);
}
type BodySpec = {
  readonly id: string; readonly side: number; readonly origin_m: Triple; readonly vertices_m: readonly Triple[]; readonly triangles: readonly Triple[];
  readonly components: readonly { readonly name: string; readonly bounds: readonly Triple[] }[];
  readonly stem: { readonly name: string; readonly bounds: readonly Triple[] };
};
function unionMesh(spec: BodySpec, material: MeshStandardMaterial) {
  const g = new BufferGeometry(); g.setAttribute('position',new Float32BufferAttribute(spec.vertices_m.flat(),3));
  g.setIndex(spec.triangles.flat()); g.computeVertexNormals(); g.computeBoundingBox();
  const mesh = new Mesh(g,material); mesh.name = `castStrandG08:${spec.id}`; mesh.position.set(...spec.origin_m);
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.userData = { authority: 'local_design', routeSceneKind: 'moving-solid', native_revision: data.revision,
    physical_role: 'one continuous native positive-bearing body with integral guide stem and old-cap cage', collision_kind: 'nonconvex-triangle-union' };
  return mesh;
}
function contains(shape: ReturnType<typeof geometry>, point: Vector3): boolean {
  let angle = 0;
  for (const t of shape.triangles) {
    const a = t.a.clone().sub(point), b = t.b.clone().sub(point), c = t.c.clone().sub(point);
    const denominator = a.length()*b.length()*c.length()+a.dot(b)*c.length()+b.dot(c)*a.length()+c.dot(a)*b.length();
    angle += 2*Math.atan2(a.dot(b.clone().cross(c)),denominator);
  }
  return Math.abs(angle) > 2*Math.PI;
}
function directStem(shape: ReturnType<typeof geometry>, spec: BodySpec) {
  const [lo,hi] = spec.stem.bounds;
  if (!lo || !hi) throw new G08NativeAnchorGeometryError('Actual direct stem bounds missing');
  const candidates = spec.components.filter(c => c.name !== spec.stem.name).flatMap(component => {
    const [a,b] = component.bounds; if (!a || !b) return [];
    const low = lo.map((v,k) => Math.max(v,a[k] ?? Infinity)), high = hi.map((v,k) => Math.min(v,b[k] ?? -Infinity));
    const size = low.map((v,k) => (high[k] ?? -Infinity)-v), center = new Vector3().fromArray(low).add(new Vector3().fromArray(high)).multiplyScalar(.5);
    return size.every(v => v > 1e-6) ? [{component:component.name,low,high,volume:size.reduce((v,n) => v*n,1),center}] : [];
  }).sort((a,b) => b.volume-a.volume);
  const neck = candidates.find(c => contains(shape,c.center));
  const rail = [.02,.40,.80].map(u => new Vector3(lo[0],lo[1]+(Math.min(hi[1],4.60)-lo[1])*u,(lo[2]+hi[2])/2));
  const railFaces = rail.map(p => nearest(shape,p,new Vector3(-1,0,0)));
  const centerline = Array.from({length:12},(_,i) => new Vector3((lo[0]+hi[0])/2,lo[1]+(hi[1]-lo[1])*(i+.5)/12,(lo[2]+hi[2])/2));
  const centerlineInside = centerline.every(p => contains(shape,p));
  return {component:spec.stem.name,bounds_m:spec.stem.bounds,neck_component:neck?.component ?? null,
    neck_bounds_m:neck ? [neck.low,neck.high] : null,neck_volume_m3:neck?.volume ?? 0,
    neck_inside_actual_body:Boolean(neck),continuous_centerline_inside:centerlineInside,
    rail_face_triangles:railFaces.map(h => h?.triangle ?? null),rail_signed_distances_m:railFaces.map(h => h?.distance ?? Infinity),
    valid:Boolean(neck) && centerlineInside && railFaces.every(h => h !== null && h.distance <= tolerance)};
}

export function buildG08NativeAnchorBodies(binding: G08NativeAnchorBinding) {
  if (binding.asset_sha256 !== data.asset_sha256 || !binding.sourceRoot.parent || !binding.oldCaps?.root.parent)
    throw new G08NativeAnchorGeometryError('Mounted original source and actual old-guide cap roots required');
  const sourceReferences = [...data.sources,...data.old_cap_sources], handles = [...binding.sources,...binding.oldCaps.sources].map(h => ({...h}));
  const sources = sourceReferences.map(reference => {
    const rows = handles.filter(h => h.semantic === reference.semantic), handle = rows[0];
    const original = data.sources.some(s => s.semantic === reference.semantic), root = original ? binding.sourceRoot : binding.oldCaps?.root;
    if (rows.length !== 1 || !handle || !root || !within(handle.mesh,root) || !matches(handle,reference))
      throw new G08NativeAnchorGeometryError(`Actual authenticated source mismatch: ${reference.semantic}`);
    let semanticNode = false; for (let n: Object3D | null = handle.mesh; n; n = n.parent) semanticNode ||= n.name === reference.semantic;
    if (!semanticNode) throw new G08NativeAnchorGeometryError(`Actual semantic node absent: ${reference.semantic}`);
    return {handle,root,reference,boundary:original ? 'original-native' as const : 'retained-old-cap' as const,ancestry:lineage(handle.mesh),key:geometry(handle).key};
  });
  const group = new Group(); group.name = 'castStrandG08:native:anchorage';
  const material = new MeshStandardMaterial({color:'#427f9b',metalness:.72,roughness:.32,flatShading:true});
  const records = data.bodies.map(spec => {const mesh = unionMesh(spec,material);group.add(mesh);return{spec,mesh,key:geometry({semantic:spec.id,mesh}).key};});
  const parts = records.map(r => r.mesh), stems = records.map(r => ({side:r.spec.side,mesh:r.mesh,stem:r.mesh,component:r.spec.stem.name,bounds_m:r.spec.stem.bounds}));
  let installedPath: string | undefined;
  const observe = () => {
    group.updateWorldMatrix(true,true);if(group.parent)installedPath ??= lineage(group);
    const currentSources = sources.map(s => {const actual = geometry(s.handle);return{...s,actual,
      valid:within(s.handle.mesh,s.root) && lineage(s.handle.mesh) === s.ancestry && s.handle.mesh.visible && actual.key === s.key && matches(s.handle,s.reference)};});
    const bodies = records.map(r => {const actual = geometry({semantic:r.spec.id,mesh:r.mesh}), topology = inspectG08NativeAnchorTopology(r.mesh), stem = directStem(actual,r.spec);
      return{...r,actual,topology,stem,valid:r.mesh.parent === group && r.mesh.visible && actual.key === r.key && topology.indexed && topology.closed && topology.connected && topology.volume_m3 > 0 && stem.valid};});
    const contacts = data.contacts.map(spec => {
      const body = bodies.find(b => b.spec.id === spec.body_id), source = currentSources.find(s => s.handle.semantic === spec.source);
      if(!body || !source)throw new G08NativeAnchorGeometryError(`Actual native bearing missing: ${spec.name}`);
      const normal = new Vector3(...spec.normal), opposite = normal.clone().negate();
      const bodyFace = nearest(body.actual,new Vector3(...spec.point),opposite), point = bodyFace?.point ?? new Vector3(...spec.point), sourceFace = nearest(source.actual,point,normal);
      const bodyCorners = spec.face_corners_world_m.map(p => nearest(body.actual,new Vector3(...p),opposite));
      const sourceCorners = bodyCorners.map(p => p ? nearest(source.actual,p.point,normal) : null);
      const signedGap = sourceFace ? point.clone().sub(sourceFace.point).dot(sourceFace.normal) : null;
      const valid = source.valid && body.valid && Boolean(bodyFace && sourceFace && bodyFace.normal.dot(sourceFace.normal) < -1+1e-10)
        && signedGap !== null && Math.abs(signedGap) <= tolerance && bodyCorners.every(h => h !== null && h.distance <= tolerance)
        && sourceCorners.every(h => h !== null && h.distance <= tolerance);
      return{name:spec.name,key:spec.name,boundary:source.boundary,recipient:source.boundary === 'original-native' ? 'receiver-frame' as const : 'old-guide-frame' as const,
        source_semantic:spec.source,source_mesh_uuid:source.handle.mesh.uuid,source_geometry_uuid:source.handle.mesh.geometry.uuid,source_parent_uuid:source.handle.mesh.parent?.uuid ?? null,
        source_instance_index:source.handle.instanceIndex ?? null,source_world_matrix:source.actual.matrix.toArray(),source_triangle:sourceFace?.triangle ?? null,
        source_triangle_vertices_m:sourceFace?.vertices_m ?? null,source_normal:sourceFace ? tuple(sourceFace.normal) : null,
        body_mesh_uuid:body.mesh.uuid,body_geometry_uuid:body.mesh.geometry.uuid,body_triangle:bodyFace?.triangle ?? null,body_triangle_vertices_m:bodyFace?.vertices_m ?? null,
        body_normal:bodyFace ? tuple(bodyFace.normal) : null,body_world_matrix:body.actual.matrix.toArray(),point_m:sourceFace ? tuple(sourceFace.point) : tuple(point),
        body_point_m:tuple(point),signed_gap_m:signedGap,
        normal_on_fixture:sourceFace ? tuple(sourceFace.normal) : null,normal_on_source:sourceFace ? tuple(sourceFace.normal.clone().negate()) : null,
        face_corner_distances_m:sourceCorners.map(h => h?.distance ?? Infinity),body_face_corner_distances_m:bodyCorners.map(h => h?.distance ?? Infinity),
        force_N:null,moment_Nm:null,reference_m:sourceFace ? tuple(sourceFace.point) : tuple(point),measured_force_N:null,measured:false as const,valid};
    });
    const installationValid = group.parent !== null && group.visible && lineage(group) === installedPath && bodies.length === 2 && bodies.every(b => b.valid);
    const nativeValid = contacts.filter(c => c.boundary === 'original-native').every(c => c.valid), oldValid = contacts.filter(c => c.boundary === 'retained-old-cap').every(c => c.valid);
    const valid = installationValid && nativeValid && oldValid;
    return{geometry_valid:valid,native_bearing_valid:installationValid && nativeValid,old_cap_bearing_valid:installationValid && oldValid,support_path_valid:valid,
      material_union_final:bodies.every(b => b.topology.closed && b.topology.connected),admitted:false as const,admission:'main-force-compliance-sweep-and-release-required' as const,
      installation_epoch:1,package_status:data.status,revision:data.revision,geometry_sha256:data.geometry_sha256,package_sha256:data.package_sha256,asset_sha256:data.asset_sha256,
      source_root_uuid:sources.find(s => s.boundary === 'original-native')?.root.uuid ?? null,
      old_guide_root_uuid:sources.find(s => s.boundary === 'retained-old-cap')?.root.uuid ?? null,
      source_preserved:currentSources.every(s => s.valid),mount_preserved:valid,
      contacts,source_pins:currentSources.map(s => ({semantic:s.handle.semantic,boundary:s.boundary,mesh_uuid:s.handle.mesh.uuid,geometry_uuid:s.handle.mesh.geometry.uuid,
        instance_index:s.handle.instanceIndex ?? null,ancestry:lineage(s.handle.mesh),world_matrix:s.actual.matrix.toArray(),bounds_m:s.actual.bounds_m,valid:s.valid})),
      bodies:bodies.map(b => ({id:b.spec.id,side:b.spec.side,name:b.mesh.name,mesh_uuid:b.mesh.uuid,geometry_uuid:b.mesh.geometry.uuid,...b.topology,
        mass_kg:b.topology.volume_m3*data.density_kg_m3,density_kg_m3:data.density_kg_m3,density_is_design_assumption:true,stem:b.stem,valid:b.valid,
        domain_triangle_indices:b.spec.domain_triangle_indices,precision_retriangulated:b.spec.precision_retriangulated})),
      connectivity:{source_reachable_mesh_uuids:valid ? parts.map(p => p.uuid) : [],stem_mesh_uuids:stems.map(s => s.mesh.uuid),
        semantics:'each source bearing and direct stem belongs to the same verified closed face-connected integral mesh; no inter-body weld/couple assumed'},
      force_envelope:null,measured:false as const,actual_installation_verified:data.actual_installation_verified};
  };
  const contactHandles = () => {
    const current = observe();if(!current.support_path_valid)throw new G08NativeAnchorGeometryError('Current actual native path required for force contacts');
    return current.contacts.map(c => {const source = sources.find(s => s.handle.semantic === c.source_semantic), body = records.find(r => r.mesh.uuid === c.body_mesh_uuid);
      if(!source || !body || c.source_triangle === null || c.body_triangle === null || !c.normal_on_fixture)throw new G08NativeAnchorGeometryError('Actual current force-contact identity missing');
      return{key:c.key,point:new Vector3(...c.point_m),normal:new Vector3(...c.normal_on_fixture).multiplyScalar(c.boundary === 'retained-old-cap' ? -1 : 1),
        source:source.handle.mesh,source_semantic:c.source_semantic,source_instance_index:c.source_instance_index,fixture:body.mesh,source_triangle:c.source_triangle,
        fixture_triangle:c.body_triangle,recipient:c.recipient,boundary:c.boundary,measured:false as const};});
  };
  const dynamic: readonly Mesh[] = [];
  return{group,parts,fixed:parts,dynamic,stems,source_handles:sources.map(s => ({...s.handle})),observe,contactHandles,
    decomposition:records.flatMap(r => r.spec.components.map(component => ({body_mesh:r.mesh,component}))),
    primitives:records.flatMap(r => r.spec.components.map(component => ({body_mesh:r.mesh,...component}))),
    get contacts(){return observe().contacts;}};
}
export type CastStrandG08NativeAnchorBodies = ReturnType<typeof buildG08NativeAnchorBodies>;
