import { InstancedMesh, Mesh } from 'three';
import type { Object3D } from 'three';
import { routeMeshKind } from './routeSceneSemantics';
import { CastStrandGeometryError } from './castStrandDesign';

type Scope = { readonly world: Object3D; readonly own: Object3D; readonly sampleUuid: string };
export function pinCastStrandReceiverGuideWorld(originals: readonly Mesh[], scope: Scope) {
  const physical = () => {
    const result: Mesh[] = [];
    scope.world.traverse(object => {
      if (!(object instanceof Mesh)) return;
      for (let parent: Object3D | null = object; parent; parent = parent.parent) if (parent === scope.own) return;
      const kind = routeMeshKind(object, scope.sampleUuid); if (kind !== 'annotation' && kind !== 'material') result.push(object);
    });
    return result;
  };
  const topology = physical(), matrices = topology.map(mesh => { mesh.updateWorldMatrix(true, false); return { mesh, matrix: mesh.matrixWorld.clone() }; });
  const pins = originals.map(mesh => {
    const geometry = mesh.geometry, positions = geometry.getAttribute('position'), index = geometry.index, instances = mesh instanceof InstancedMesh ? mesh.instanceMatrix : null;
    return { mesh, geometry, positions, positionArray: positions.array, values: Array.from(positions.array), index, indexArray: index?.array, indices: Array.from(index?.array ?? []),
      instances, instanceArray: instances?.array, instanceValues: Array.from(instances?.array ?? []), count: mesh instanceof InstancedMesh ? mesh.count : null };
  });
  return () => {
    const current = physical();
    if (current.length !== topology.length || current.some((mesh, index) => mesh !== topology[index])) throw new CastStrandGeometryError('수신 가이드 사전 증명 후 실제 장면 topology 변경');
    for (const row of matrices) { row.mesh.updateWorldMatrix(true, false); if (!row.mesh.matrixWorld.equals(row.matrix)) throw new CastStrandGeometryError('수신 가이드 사전 증명 후 실제 원본·장면 자세 변경'); }
    for (const row of pins) if (row.mesh.geometry !== row.geometry || row.geometry.getAttribute('position') !== row.positions || row.positions.array !== row.positionArray
      || row.values.length !== row.positions.array.length || row.values.some((value, index) => !Object.is(value, row.positions.array[index]))
      || row.geometry.index !== row.index || row.index?.array !== row.indexArray || row.indices.length !== (row.index?.array.length ?? 0) || row.indices.some((value, index) => !Object.is(value, row.index?.array[index]))
      || row.mesh instanceof InstancedMesh && (row.mesh.instanceMatrix !== row.instances || row.mesh.count !== row.count || row.mesh.instanceMatrix.array !== row.instanceArray || row.instanceValues.some((value, index) => !Object.is(value, row.mesh instanceof InstancedMesh ? row.mesh.instanceMatrix.array[index] : undefined))))
      throw new CastStrandGeometryError('수신 가이드 사전 증명 후 실제 장애물 geometry·instance 변경');
  };
}
