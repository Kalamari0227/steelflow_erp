import { Box3, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion, RingGeometry, Vector3 } from 'three';
import type { OrthographicCamera } from 'three';
import { createOreLoaderHardware } from './oreLoaderScene';
import { createTransferHardware } from './chargeTransferScene';
import { transferWallContext } from './chargeTransferWall';
import { disposeRouteGroup, routePalette } from './routeScene';
import { sampleFullOreMotion } from './fullOreMotion';
import type { FullOreMotion } from './fullOreMotion';
import type { OreLoaderRecord } from './oreLoaderVisual';

export function createOreJourneyScene(plan: FullOreMotion, record: OreLoaderRecord) {
  const group = new Group(); group.name = 'continuousOreJourney';
  const loader = createOreLoaderHardware({ model: record.model, mode: 'design', focus: 'sample' });
  const transfer = createTransferHardware(plan.design);
  group.add(loader.group, transfer.group, transferWallContext(plan.design, plan.topology));
  const parts = new Map([...loader.parts, ...transfer.parts]);
  const sample = new Mesh(loader.box, new MeshStandardMaterial({ color: routePalette.hotMetalRail, roughness: .9, metalness: .05 }));
  sample.name = 'oreJourneySame20mmSample'; sample.userData.routeSceneKind = 'material'; sample.scale.fromArray(plan.motion.sample_size_m); group.add(sample);
  const locator = new Mesh(new RingGeometry(.8, 1, 32), new MeshBasicMaterial({ color: routePalette.focus, side: DoubleSide, depthTest: false, depthWrite: false }));
  locator.name = 'oreJourneyMaterialLocator'; locator.userData = { annotation: true, routeSceneKind: 'annotation' }; locator.renderOrder = 6; group.add(locator);
  const bounds = new Box3();
  for (const frame of plan.motion.frames) bounds.expandByPoint(new Vector3(...frame.sample_m));
  bounds.expandByScalar(8);
  const observe = () => ({ mesh_uuid: sample.uuid, position_m: sample.getWorldPosition(new Vector3()).toArray(), size_m: sample.getWorldScale(new Vector3()).toArray(), quaternion_xyzw: sample.getWorldQuaternion(new Quaternion()).toArray(), world_matrix: sample.matrixWorld.toArray() });
  return {
    group, sample, locator, bounds, observe,
    apply: (timeS: number) => {
      const pose = sampleFullOreMotion(plan, timeS);
      for (const [id, value] of Object.entries(pose.parts)) {
        const mesh = parts.get(id);
        if (!mesh) throw new Error(`연속 이송 기구 형상이 없습니다: ${id}`);
        mesh.position.fromArray(value.position_m); mesh.rotation.set(0, value.yaw_rad, 0);
        if (value.size_m) mesh.scale.fromArray(value.size_m);
      }
      sample.position.fromArray(pose.position_m); locator.position.copy(sample.position);
      group.updateMatrixWorld(true);
      return { sample_id: pose.sample_id, ...observe(),
        moving_parts: Object.keys(pose.parts).map(id => {
          const mesh = parts.get(id);
          if (!mesh) throw new Error(id);
          return { id, mesh_uuid: mesh.uuid, position_m: mesh.getWorldPosition(new Vector3()).toArray(), size_m: mesh.getWorldScale(new Vector3()).toArray(), quaternion_xyzw: mesh.getWorldQuaternion(new Quaternion()).toArray(), yaw_rad: mesh.rotation.y };
        }), section_id: pose.section_id, phase: pose.phase };
    },
    orientLocator: (camera: OrthographicCamera, height: number) => {
      locator.quaternion.copy(camera.quaternion);
      locator.scale.setScalar((camera.top - camera.bottom) / camera.zoom / Math.max(1, height) * 18);
    },
    dispose: () => disposeRouteGroup(group),
  };
}
export type OreJourneyScene = ReturnType<typeof createOreJourneyScene>;
