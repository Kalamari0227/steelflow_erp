import { InstancedMesh, Mesh } from 'three';
import type { BufferGeometry, Object3D, Matrix4 } from 'three';
import { CastStrandGeometryError } from './castStrandDesign';
import { routeMeshKind } from './routeSceneSemantics';

export function pinCastStrandG08(assembly: { readonly world: Object3D; readonly group: Object3D; readonly sourceSampleUuid: string; readonly staticMeshes: readonly Mesh[]; readonly moving: readonly Mesh[] }) {
  assembly.world.updateWorldMatrix(true, true);
  const ownMeshes = () => { const rows: Mesh[] = []; assembly.group.traverse(node => { if (node instanceof Mesh) rows.push(node); }); return rows; };
  const ownTopology = ownMeshes();
  const physicalMeshes = () => {
    const rows: Mesh[] = [];
    assembly.world.traverse(node => {
      if (!(node instanceof Mesh)) return;
      for (let p: Object3D | null = node; p; p = p.parent) if (p === assembly.group) return;
      const kind = routeMeshKind(node, assembly.sourceSampleUuid); if (kind !== 'annotation' && kind !== 'material') rows.push(node);
    });
    return rows;
  };
  const physicalWorld = physicalMeshes();
  const meshes = [...new Set([...physicalWorld, ...assembly.staticMeshes, ...assembly.moving])], moving = new Set(assembly.moving);
  const geometryCache = new Map<BufferGeometry, ReturnType<typeof geometryPin>>();
  function geometryPin(geometry: BufferGeometry) {
    const p = geometry.getAttribute('position') ?? null, i = geometry.index;
    return { geometry, uuid: geometry.uuid, drawStart: geometry.drawRange.start, drawCount: geometry.drawRange.count, groups: JSON.stringify(geometry.groups), p, pc: p?.count, ps: p?.itemSize, pn: p?.normalized, pa: p?.array, pv: Array.from(p?.array ?? []), i, ic: i?.count, iz: i?.itemSize, ia: i?.array, iv: Array.from(i?.array ?? []) };
  }
  const meshPins = meshes.map(mesh => {
    if (!geometryCache.has(mesh.geometry)) geometryCache.set(mesh.geometry, geometryPin(mesh.geometry));
    const material = mesh.material, materials = Array.isArray(material) ? [...material] : [material];
    const instance = mesh instanceof InstancedMesh ? { attribute: mesh.instanceMatrix, array: mesh.instanceMatrix.array, values: Array.from(mesh.instanceMatrix.array), count: mesh.count } : null;
    return { mesh, uuid: mesh.uuid, name: mesh.name, geometry: mesh.geometry, parent: mesh.parent, material, materials, materialUuids: materials.map(m => m.uuid), materialFlags: materials.map(m => [m.visible, m.transparent, m.opacity, m.side]), visible: mesh.visible, matrix: mesh.matrixWorld.clone(), instance };
  });
  const ancestors = new Map<Object3D, { readonly parent: Object3D | null; readonly matrix: Matrix4 }>();
  for (const mesh of meshes) for (let node = mesh.parent; node; node = node.parent) if (!ancestors.has(node)) { node.updateWorldMatrix(true, false); ancestors.set(node, { parent: node.parent, matrix: node.matrixWorld.clone() }); }
  const groupParent = assembly.group.parent, groupMatrix = assembly.group.matrixWorld.clone();
  let poses = assembly.moving.map(mesh => ({ mesh, matrix: mesh.matrixWorld.clone() }));
  const assert = (pose = true) => {
    // One whole-world matrix update and one deduplicated buffer scan per check. Buffer versions alone do not detect raw-array corruption.
    assembly.world.updateWorldMatrix(true, true);
    const currentPhysical = physicalMeshes();
    if (currentPhysical.length !== physicalWorld.length || currentPhysical.some((mesh, i) => mesh !== physicalWorld[i])) throw new CastStrandGeometryError('G08 actual external physical topology changed');
    const ownCurrent = ownMeshes(); if (ownCurrent.length !== ownTopology.length || ownCurrent.some((mesh, i) => mesh !== ownTopology[i])) throw new CastStrandGeometryError('G08 owned specimen/equipment topology changed');
    if (assembly.group.parent !== groupParent || !assembly.group.matrixWorld.equals(groupMatrix)) throw new CastStrandGeometryError('G08 mounted root frame or parent changed');
    for (const [node, row] of ancestors) { if (node.parent !== row.parent || !node.matrixWorld.equals(row.matrix)) throw new CastStrandGeometryError(`G08 ancestor frame/link mutation ${node.name}`); }
    for (const row of meshPins) if (row.mesh.uuid !== row.uuid || row.mesh.name !== row.name || row.mesh.parent !== row.parent || row.mesh.geometry !== row.geometry
      || row.mesh.material !== row.material || row.materials.some((m, i) => m.uuid !== row.materialUuids[i] || [m.visible, m.transparent, m.opacity, m.side].some((value, axis) => value !== row.materialFlags[i]?.[axis]) || (Array.isArray(row.mesh.material) ? row.mesh.material[i] : row.mesh.material) !== m)
      || moving.has(row.mesh) && row.mesh.visible !== row.visible || !moving.has(row.mesh) && !row.mesh.matrixWorld.equals(row.matrix)
      || row.instance && (!(row.mesh instanceof InstancedMesh) || row.mesh.count !== row.instance.count || row.mesh.instanceMatrix !== row.instance.attribute || row.mesh.instanceMatrix.array !== row.instance.array || row.instance.values.some((v, i) => !Object.is(v, row.mesh instanceof InstancedMesh ? row.mesh.instanceMatrix.array[i] : undefined))))
      throw new CastStrandGeometryError(`G08 actual geometry/material/parent/visibility/instance mutation ${row.mesh.name}`);
    for (const row of geometryCache.values()) if (row.geometry.uuid !== row.uuid || row.geometry.drawRange.start !== row.drawStart || row.geometry.drawRange.count !== row.drawCount || JSON.stringify(row.geometry.groups) !== row.groups || (row.geometry.getAttribute('position') ?? null) !== row.p || row.p?.count !== row.pc || row.p?.itemSize !== row.ps || row.p?.normalized !== row.pn || row.p?.array !== row.pa || (row.p?.array.length ?? 0) !== row.pv.length || row.pv.some((v, i) => !Object.is(v, row.p?.array[i]))
      || row.geometry.index !== row.i || row.i?.count !== row.ic || row.i?.itemSize !== row.iz || row.i?.array !== row.ia || (row.i?.array.length ?? 0) !== row.iv.length || row.iv.some((v, i) => !Object.is(v, row.i?.array[i])))
      throw new CastStrandGeometryError('G08 actual world geometry position/index mutation, including outside initial broadphase');
    if (pose && poses.some(row => !row.mesh.matrixWorld.equals(row.matrix))) throw new CastStrandGeometryError('G08 accepted physical pose changed outside mounted drive');
  };
  const accept = () => { assembly.group.updateWorldMatrix(true, true); poses = assembly.moving.map(mesh => ({ mesh, matrix: mesh.matrixWorld.clone() })); };
  return { assert, accept, identity: { source_mesh_count: assembly.staticMeshes.length, moving_mesh_count: assembly.moving.length,
    guarded_world_mesh_count: physicalWorld.length, guarded_unique_geometry_count: geometryCache.size,
    source: assembly.staticMeshes.map(mesh => ({ mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null })),
    method: 'cached static triangles and deduplicated full world position/index buffers; every observe/apply checks physical topology, matrices, instance buffers/count, material identity/uuid, all parent links and accepted mounted poses; static hidden solids remain physical' } };
}
