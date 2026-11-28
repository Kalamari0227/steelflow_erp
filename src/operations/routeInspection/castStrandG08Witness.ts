import { Box3, InstancedMesh, Line3, Matrix4, Vector3 } from 'three';
import type { Mesh } from 'three';
import type { CastStrandReceiverGuideHardware } from './castStrandReceiverGuideHardware';
import { castStrandTriangles } from './castStrandGeometry';
import { castStrandG08Contact, castStrandG08Mass, castStrandG08WrenchColumns, solveCastStrandG08Wrench } from './castStrandG08Solver';
import type { CastStrandG08Contact } from './castStrandG08Solver';
import { observeCastStrandGuideTarget, castStrandSegmentContact } from './castStrandReceiverGuideContact';
import { captureCastStrandG08Body } from './castStrandG08Sweep';

export function observeCastStrandG08Sender(sample: Mesh, guide: CastStrandReceiverGuideHardware) {
  const center = castStrandG08Mass(sample).center, t = new Vector3(1, 0, 0).transformDirection(sample.matrixWorld), n = new Vector3(0, 1, 0).transformDirection(sample.matrixWorld);
  const at = (u: number, v: number, w: number) => center.clone().addScaledVector(t, u).addScaledVector(n, v).add(new Vector3(0, 0, w));
  const contacts = guide.pockets.flatMap(p => [
    ...[.039, .043].flatMap(u => [p.w - .004, p.w + .004].map(w => castStrandG08Contact(sample, p.back, at(u, -.0004, w), n, 'old-back'))),
    ...[.046, .05].flatMap(u => [p.w - .004, p.w + .004].map(w => castStrandG08Contact(sample, p.front, at(u, .0004, w), n.clone().negate(), 'old-front'))),
    ...[-.0004, .0004].flatMap(v => [p.w - .004, p.w + .004].map(w => castStrandG08Contact(sample, p.floor, at(.05, v, w), t.clone().negate(), 'old-floor'))),
  ]);
  const measured = contacts.filter(row => row.valid), columns = castStrandG08WrenchColumns(measured, center);
  return { contacts, columns, gravity: solveCastStrandG08Wrench(columns, [0, 1, 0, 0, 0, 0]), center_of_mass_m: center.toArray(),
    method: 'current actual old-pocket face corners and sample triangle witnesses; rank and force/moment equilibrium recomputed from measured geometry',
    six_axis_restraint: false, axial_restraint: 'legacy old guide has no modeled ±z stop; final new receiver separately certifies six axes' };
}
export function bindCastStrandG08SourceRows(rows: readonly Mesh[], originals: readonly Mesh[]) {
  const identities = new Map<Mesh, { readonly mesh_uuid: string; readonly parent_uuid: string | null; readonly instance_index: number | null; readonly geometry_uuid: string }>();
  for (const row of rows) {
    const direct = originals.find(mesh => mesh === row);
    if (direct) { identities.set(row, { mesh_uuid: direct.uuid, parent_uuid: direct.parent?.uuid ?? null, instance_index: null, geometry_uuid: direct.geometry.uuid }); continue; }
    for (const original of originals) if (original instanceof InstancedMesh && original.geometry === row.geometry) {
      original.updateWorldMatrix(true, false);
      for (let i = 0; i < original.count; i++) {
        if ((original.userData.designPrimitiveIds?.[i] ?? `${original.name}:${i}`) !== row.name) continue;
        const matrix = new Matrix4(); original.getMatrixAt(i, matrix); matrix.premultiply(original.matrixWorld);
        if (matrix.elements.every((value, j) => Math.abs(value - row.matrixWorld.elements[j]!) < 1e-10)) identities.set(row, { mesh_uuid: original.uuid, parent_uuid: original.parent?.uuid ?? null, instance_index: i, geometry_uuid: original.geometry.uuid });
      }
    }
    if (!identities.has(row)) throw new Error(`G08 collision row has no actual source mesh/instance ${row.name}`);
  }
  return identities;
}
export function observeCastStrandG08Native(sample: Mesh, sources: readonly Mesh[], identities?: ReturnType<typeof bindCastStrandG08SourceRows>) {
  sample.updateWorldMatrix(true, false); const bounds = new Box3().setFromObject(sample, true), groups = new Map<string, Mesh[]>();
  for (const mesh of sources) {
    const match = /^(arc_roll_\d+_-?\d+)_/.exec(mesh.name); if (!match) continue;
    const rows = groups.get(match[1]!) ?? []; rows.push(mesh); groups.set(match[1]!, rows);
  }
  const sampleFaces = castStrandTriangles(sample);
  const facts = [...groups].map(([name, meshes]) => {
    const near = meshes.filter(mesh => new Box3().setFromObject(mesh, true).expandByScalar(1e-7).intersectsBox(bounds));
    if (!near.length) return { roll_name: name, valid: false, distance_m: null, contact: null, triangle_witness: null, touching_triangles: [] };
    const contact = observeCastStrandGuideTarget(sample, near), mesh = near.find(row => row.uuid === contact.contact?.target_mesh_uuid), face = mesh && contact.contact ? castStrandTriangles(mesh)[contact.contact.target_triangle] : null;
    const p = contact.contact ? new Vector3(...contact.contact.point_m) : null; let nearestSample: { triangle: number; barycentric: readonly number[]; gap_m: number } | null = null;
    if (p) castStrandTriangles(sample).forEach((face, triangle) => { const point = face.closestPointToPoint(p, new Vector3()), gap_m = p.distanceTo(point); if (!nearestSample || gap_m < nearestSample.gap_m) nearestSample = { triangle, barycentric: face.getBarycoord(point, new Vector3())?.toArray() ?? [], gap_m }; });
    const touching = near.flatMap(source => castStrandTriangles(source).flatMap((triangle, index) => {
      if (!new Box3().setFromPoints([triangle.a, triangle.b, triangle.c]).expandByScalar(1e-7).intersectsBox(bounds)) return [];
      let distance = Infinity, point = triangle.a.clone();
      for (const sampleFace of sampleFaces) {
        for (const vertex of [sampleFace.a, sampleFace.b, sampleFace.c]) { const p = triangle.closestPointToPoint(vertex, new Vector3()), gap = p.distanceTo(vertex); if (gap < distance) { distance = gap; point = p; } }
        for (const vertex of [triangle.a, triangle.b, triangle.c]) { const p = sampleFace.closestPointToPoint(vertex, new Vector3()), gap = p.distanceTo(vertex); if (gap < distance) { distance = gap; point = vertex.clone(); } }
        for (const edge of [new Line3(sampleFace.a, sampleFace.b), new Line3(sampleFace.b, sampleFace.c), new Line3(sampleFace.c, sampleFace.a)]) for (const other of [new Line3(triangle.a, triangle.b), new Line3(triangle.b, triangle.c), new Line3(triangle.c, triangle.a)]) {
          const hit = castStrandSegmentContact(edge, other); if (hit.distance < distance) { distance = hit.distance; point = hit.point; }
        }
      }
      return distance < 1e-7 ? [{ mesh_uuid: identities?.get(source)?.mesh_uuid ?? source.uuid, instance_index: identities?.get(source)?.instance_index ?? null, triangle: index, normal: triangle.getNormal(new Vector3()).toArray(), point_m: point.toArray(), gap_m: distance }] : [];
    }));
    return { roll_name: name, ...contact, touching_triangles: touching, contact: contact.contact ? { ...contact.contact, target_mesh_uuid: mesh ? identities?.get(mesh)?.mesh_uuid ?? mesh.uuid : contact.contact.target_mesh_uuid } : null, triangle_witness: face && p && mesh ? { mesh_uuid: identities?.get(mesh)?.mesh_uuid ?? mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: identities?.get(mesh)?.parent_uuid ?? mesh.parent?.uuid ?? null, instance_index: identities?.get(mesh)?.instance_index ?? null, collision_row_uuid: mesh.uuid,
      triangle: contact.contact?.target_triangle, vertices_world_m: [face.a.toArray(), face.b.toArray(), face.c.toArray()], barycentric: face.getBarycoord(p, new Vector3())?.toArray() ?? null, sample: nearestSample } : null };
  });
  const contacts = facts.filter(row => row.valid && row.contact), center = castStrandG08Mass(sample).center;
  const columns = contacts.map(row => { const n = new Vector3(...row.contact!.outward_normal), p = new Vector3(...row.contact!.point_m); return [...n.toArray(), ...p.sub(center).cross(n).toArray()]; });
  return { contacts, facts, native_only_gravity: solveCastStrandG08Wrench(columns, [0, 1, 0, 0, 0, 0]),
    additional_distinct_native_contact: contacts.some(row => row.roll_name !== 'arc_roll_2_-1'), simultaneous_distinct_native_contacts: new Set(contacts.map(row => row.roll_name)).size > 1,
    possible_positive_upward_direction: contacts.some(row => row.touching_triangles.some(face => (face.normal[1] ?? 0) > 1e-7)),
    touching_normals: contacts.flatMap(row => row.touching_triangles.map(face => face.normal)),
    all_native_surfaces_separated: contacts.length === 0, measured_load: false, columns };
}
export function castStrandG08GuideClearance(sample: Mesh, guide: readonly Mesh[]) {
  const a = captureCastStrandG08Body(sample), rows = guide.map(mesh => {
    const b = captureCastStrandG08Body(mesh), axes = [...a.axes, ...b.axes, ...a.axes.flatMap(u => b.axes.map(v => u.clone().cross(v)))]; let gap = -Infinity;
    for (const axis of axes) {
      if (axis.lengthSq() < 1e-20) continue; axis.normalize(); const pa = a.vertices.map(v => v.dot(axis)), pb = b.vertices.map(v => v.dot(axis));
      gap = Math.max(gap, Math.min(...pa) - Math.max(...pb), Math.min(...pb) - Math.max(...pa));
    }
    return { mesh_uuid: mesh.uuid, signed_gap_lower_bound_m: gap };
  });
  const minimum = Math.min(...rows.map(row => row.signed_gap_lower_bound_m));
  return { verified: rows.length > 0 && minimum > 1e-7, min_gap_m: minimum, nearest_mesh_uuid: rows.find(row => row.signed_gap_lower_bound_m === minimum)?.mesh_uuid ?? null,
    method: 'minimum across actual sender bodies of max signed15-axis OBB separation; positive value is a conservative Euclidean clearance lower bound, negative is overlap/touch status' };
}
export function castStrandG08CombinedWrench(contacts: readonly CastStrandG08Contact[], native: ReturnType<typeof observeCastStrandG08Native>, sample: Mesh) {
  const columns = [...castStrandG08WrenchColumns(contacts.filter(row => row.valid), castStrandG08Mass(sample).center), ...native.columns];
  return { ...solveCastStrandG08Wrench(columns, [0, 1, 0, 0, 0, 0]), native_column_offset: columns.length - native.columns.length,
    semantics: 'one admissible nonnegative mathematical witness only; no unique allocation or force measurement; actual operation native allocation remains separately named' };
}

export function castStrandG08PositiveNativeWitness(receiverContacts: readonly CastStrandG08Contact[], native: ReturnType<typeof observeCastStrandG08Native>, sample: Mesh) {
  const measured = receiverContacts.filter(row => row.valid), columns = castStrandG08WrenchColumns(measured, castStrandG08Mass(sample).center), rows = native.contacts;
  if (measured.length !== 14 || !rows.length) return null;
  const row = rows.find(row => (row.contact?.outward_normal[1] ?? 0) > 1e-7), index = row ? rows.indexOf(row) : -1, nativeColumn = native.columns[index];
  if (!row || !nativeColumn) return null;
  // Domain's illustrative λ=.05W is re-solved on current triangles. It is a feasible-family witness, never a scripted applied share.
  const lambda = .05, target = [0, 1, 0, 0, 0, 0].map((value, i) => value - nativeColumn[i]! * lambda), result = solveCastStrandG08Wrench(columns, target);
  const exact = result.valid && result.residual.every(value => Math.abs(value) < 1e-10);
  return { valid: exact, native_mesh_uuid: row.triangle_witness?.mesh_uuid ?? row.contact!.target_mesh_uuid, native_triangle: row.contact!.target_triangle,
    normal_reaction_W: lambda, upward_weight_fraction: nativeColumn[1]! * lambda, horizontal_force_per_W: [nativeColumn[0]! * lambda, nativeColumn[2]! * lambda],
    certified_upward_subrange: exact ? [0, nativeColumn[1]! * lambda] : null, receiver_reactions_W: result.magnitudes,
    force_residual_W: result.force_residual_W, moment_residual_Wm: result.moment_residual_Wm,
    complete_residual: result.residual, applied: false, measured: false, maximal: false,
    semantics: 'current actual triangle primal witness for nonnegative full6D equilibrium; convex interpolation with zero-native witness certifies stated subrange; no unique load assignment or industrial rating' };
}
