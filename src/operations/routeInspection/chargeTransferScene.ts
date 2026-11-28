import { Box3, BoxGeometry, DoubleSide, Group, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, RingGeometry, Vector3 } from 'three';
import type { OrthographicCamera } from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { ChargeTransferDesign, ChargeTransferMechanism } from './chargeTransferDesign';
import type { TransferMotion } from './chargeTransferMotion';
import type { TransferPlaybackSnapshot } from './ChargeTransferControls';
import { disposeRouteGroup, routePalette } from './routeScene';
import { transferWallContext } from './chargeTransferWall';
import type { RouteTopology } from './routeTopology';

export type TransferView = 'mechanism' | 'sample' | 'hopper';
export type TransferSceneInput = { readonly design: ChargeTransferDesign; readonly mechanism: ChargeTransferMechanism; readonly motion: TransferMotion; readonly sha256: string; readonly qualified: boolean; readonly focus: TransferView };

export function createTransferHardware(design: ChargeTransferDesign) {
  const group = new Group(); group.name = 'sourceChargeTransferDesign';
  const unitBox = new BoxGeometry(1, 1, 1), parts = new Map<string, Mesh>(), materials = new Map<string, MeshStandardMaterial>();
  for (const part of design.geometry) {
    const color = part.role.includes('wall') ? routePalette.shedBlue : part.role.includes('carrier') || part.role.includes('frame') ? routePalette.cranePaint : part.role.includes('belt') || part.role.includes('deck') ? routePalette.conveyor : routePalette.structuralSteel;
    let material = materials.get(color);
    if (!material) { material = new MeshStandardMaterial({ color, roughness: .62, metalness: .5 }); materials.set(color, material); }
    const mesh = new Mesh(unitBox, material); mesh.name = part.id; mesh.position.fromArray(part.position_m); mesh.scale.fromArray(part.size_m); mesh.rotation.y = part.yaw_rad;
    mesh.userData.projectDesignId = part.id; mesh.userData.motionGroup = part.motion_group; mesh.userData.origin = part.origin;
    parts.set(part.id, mesh);
    group.add(mesh);
  }
  return { group, parts, unitBox };
}

export function createTransferScene(input: TransferSceneInput, data: RouteTopology) {
  const { group, parts, unitBox } = createTransferHardware(input.design);
  const bounds = new Box3(), selectedIds = new Set([...input.mechanism.part_ids, ...input.mechanism.support_ids]);
  group.updateMatrixWorld(true);
  for (const [id, mesh] of parts) if (selectedIds.has(id)) {
    const sourceBox = new Box3().setFromObject(mesh);
    bounds.union(sourceBox);
    for (const frame of input.motion.frames) {
      const pose = frame.parts[id];
      if (pose?.size_m) bounds.union(new Box3().setFromCenterAndSize(new Vector3(), new Vector3(...pose.size_m)).applyMatrix4(new Matrix4().makeRotationY(pose.yaw_rad).setPosition(new Vector3(...pose.position_m))));
    }
  }
  for (const frame of input.motion.frames) bounds.expandByPoint(new Vector3(...frame.sample_m));
  bounds.expandByScalar(1.5);
  const lineMaterial = new LineMaterial({ color: routePalette.routeTeal, linewidth: 4, depthTest: false, depthWrite: false });
  if (input.qualified) {
    const points = input.motion.frames.slice(1).flatMap((frame, index) => {
      const previous = input.motion.frames[index];
      return previous ? [...previous.sample_m, ...frame.sample_m] : [];
    });
    const geometry = new LineSegmentsGeometry(); geometry.setPositions(points);
    const line = new LineSegments2(geometry, lineMaterial); line.name = 'qualifiedProjectSamplePath'; line.userData.annotation = true; line.renderOrder = 4; group.add(line);
  }
  const ore = new Mesh(unitBox, new MeshStandardMaterial({ color: routePalette.hotMetalRail, roughness: 1, metalness: 0 }));
  ore.name = 'representativeOreSample'; ore.userData.routeSceneKind = 'material'; ore.scale.fromArray(input.design.sample.size_m); ore.visible = false; group.add(ore);
  const marker = new Mesh(new RingGeometry(.8, 1, 24), new MeshBasicMaterial({ color: routePalette.focus, side: DoubleSide, depthTest: false, depthWrite: false }));
  marker.name = 'oreSampleLocationIndicator'; marker.userData = { annotation: true, routeSceneKind: 'annotation' }; marker.visible = false; marker.renderOrder = 6; group.add(marker);
  group.add(transferWallContext(input.design, data));
  const samplePosition = new Vector3();
  return {
    group, bounds, key: `${input.sha256}|${input.motion.id}|${input.qualified}`,
    resize: (width: number, height: number) => lineMaterial.resolution.set(width, height),
    orientMarker: (camera: OrthographicCamera, height: number) => { marker.quaternion.copy(camera.quaternion); marker.scale.setScalar((camera.top - camera.bottom) / camera.zoom / Math.max(1, height) * 10); },
    sample: (snapshot: TransferPlaybackSnapshot | null) => {
      const visible = input.qualified && snapshot?.planId === input.motion.id;
      ore.visible = visible; marker.visible = visible;
      if (!visible || !snapshot) return null;
      for (const [id, moving] of parts) {
        const pose = snapshot.sample.parts[id];
        if (pose) { moving.position.fromArray(pose.position_m); moving.rotation.y = pose.yaw_rad; if (pose.size_m) moving.scale.fromArray(pose.size_m); }
      }
      ore.position.fromArray(snapshot.sample.position_m); marker.position.copy(ore.position);
      group.updateMatrixWorld(true);
      return { position_m: ore.getWorldPosition(samplePosition).toArray(), size_m: ore.scale.toArray(), moving_parts: [...parts].filter(([id]) => id in snapshot.sample.parts).map(([id, object]) => ({ id, position_m: object.getWorldPosition(new Vector3()).toArray(), size_m: object.scale.toArray(), yaw_rad: object.rotation.y })) };
    },
    dispose: () => { disposeRouteGroup(group); lineMaterial.dispose(); },
  };
}
export type TransferSceneLayer = ReturnType<typeof createTransferScene>;
