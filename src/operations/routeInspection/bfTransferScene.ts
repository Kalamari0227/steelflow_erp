import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { buildBFTransferMeshes } from './bfTransferDesign';
import type { BFTransferPrimitive } from './bfTransferDesign';
import { BF_TRANSFER_END_M, BF_TRANSFER_START_M, sampleBFTransfer } from './bfTransferMotion';
import type { BFTransferSample } from './bfTransferMotion';
import { disposeRouteGroup, routePalette } from './routeScene';

export function createBFTransferScene(sample: Mesh) {
  const group = new Group(); group.name = 'proposedBFTransferHardware'; group.visible = false;
  const box = new BoxGeometry(1, 1, 1), parts = new Map<string, Mesh>();
  const materials = {
    structural: new MeshStandardMaterial({ color: routePalette.structuralSteel, roughness: .6, metalness: .6 }),
    moving: new MeshStandardMaterial({ color: routePalette.cranePaint, roughness: .5, metalness: .5 }),
  };
  const geometry = buildBFTransferMeshes(sampleBFTransfer(0, 'closed'));
  const observe = (mesh: Mesh) => ({ id: mesh.name, mesh_uuid: mesh.uuid, position_m: mesh.getWorldPosition(new Vector3()).toArray(), size_m: mesh.getWorldScale(new Vector3()).toArray(), quaternion_xyzw: mesh.getWorldQuaternion(new Quaternion()).toArray(), world_matrix: mesh.matrixWorld.toArray() });
  const transform = (mesh: Mesh, part: BFTransferPrimitive) => {
    mesh.position.fromArray(part.position_m); mesh.scale.fromArray(part.size_m); mesh.rotation.fromArray([...part.rotation_xyz_rad, 'XYZ']);
  };
  for (const [collection, material] of [[geometry.static, materials.structural], [geometry.dynamic, materials.moving]] as const) {
    for (const part of collection) {
      const mesh = new Mesh(box, material); mesh.name = part.id;
      mesh.userData.origin = 'PROPOSED'; mesh.userData.role = part.role;
      mesh.userData.routeSceneKind = collection === geometry.dynamic ? 'moving-solid' : 'static-solid';
      transform(mesh, part); parts.set(part.id, mesh); group.add(mesh);
    }
  }
  group.updateMatrixWorld(true);
  const bounds = new Box3().setFromObject(group).expandByPoint(new Vector3(...BF_TRANSFER_START_M)).expandByPoint(new Vector3(...BF_TRANSFER_END_M)).expandByScalar(1);
  return {
    group, bounds, observe: () => [...parts.values()].map(observe),
    apply: (pose: BFTransferSample) => {
      for (const part of pose.parts) {
        const mesh = parts.get(part.id);
        if (!mesh) throw new Error(`고로 투입 설계 부품이 없습니다: ${part.id}`);
        transform(mesh, part);
      }
      sample.position.fromArray(pose.position_m); sample.rotation.fromArray([...pose.rotation_xyz_rad, 'XYZ']); sample.updateMatrixWorld(true); group.updateMatrixWorld(true);
      return pose.parts.map(part => {
        const mesh = parts.get(part.id);
        if (!mesh) throw new Error(part.id);
        return observe(mesh);
      });
    },
    dispose: () => disposeRouteGroup(group),
  };
}
