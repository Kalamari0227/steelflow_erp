import { Box3, BoxGeometry, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion, RingGeometry, Vector3 } from 'three';
import type { OrthographicCamera } from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { disposeRouteGroup, routePalette } from './routeScene';
import type { OreLoaderSceneInput } from './oreLoaderVisual';
import type { TransferPlaybackSnapshot } from './ChargeTransferControls';
import { TransferSourceError } from './chargeTransferSource';

export function createOreLoaderHardware(input: OreLoaderSceneInput) {
  const { model } = input, group = new Group(), parts = new Map<string, Mesh>();
  group.name = 'sourceOreStockpileLoader';
  const box = new BoxGeometry(1, 1, 1);
  const movingIds = new Set(model.motion.frames.flatMap(frame => Object.keys(frame.parts)));
  for (const part of model.parts) {
    let geometry: BufferGeometry = box;
    if (part.shape === 'indexed_mesh') {
      if (!part.vertices_m || !part.triangles) throw new TransferSourceError('invalid', `${part.id} 원본 표면 삼각형`);
      geometry = new BufferGeometry(); geometry.setAttribute('position', new Float32BufferAttribute(part.vertices_m.flat(), 3)); geometry.setIndex(part.triangles.flat()); geometry.computeVertexNormals();
    }
    const mesh = new Mesh(geometry, new MeshStandardMaterial({ color: part.color, roughness: .7, metalness: part.role === 'stockpile' ? .05 : .2 }));
    mesh.name = part.id; mesh.position.fromArray(part.position_m); mesh.scale.fromArray(part.size_m); mesh.quaternion.fromArray(part.quaternion_xyzw);
    mesh.userData.oreLoaderOrigin = part.origin;
    mesh.userData.routeSceneKind = movingIds.has(part.id) ? 'moving-solid' : 'static-solid';
    mesh.visible = part.visibility === 'always' || part.visibility === input.mode;
    parts.set(part.id, mesh); group.add(mesh);
  }
  group.updateMatrixWorld(true);
  return { group, parts, box };
}

export function createOreLoaderScene(input: OreLoaderSceneInput) {
  const { model } = input, { group, parts, box } = createOreLoaderHardware(input);
  const mechanismBounds = new Box3().setFromObject(group), stockpileBounds = new Box3();
  for (const part of model.parts.filter(part => part.role === 'stockpile' || part.role === 'prepared_stockpile')) {
    const mesh = parts.get(part.id); if (mesh) stockpileBounds.union(new Box3().setFromObject(mesh));
  }
  for (const frame of model.motion.frames) mechanismBounds.expandByPoint(new Vector3(...frame.sample_m));
  mechanismBounds.expandByScalar(2); stockpileBounds.expandByScalar(1);
  const handoffBounds = new Box3().expandByPoint(new Vector3(...model.handoff_m)).expandByPoint(new Vector3(...model.belt_end_m));
  for (const frame of model.motion.frames) if (Math.abs(frame.sample_m[2] - model.handoff_m[2]) < 1e-6) handoffBounds.expandByPoint(new Vector3(...frame.sample_m));
  handoffBounds.expandByScalar(.8);
  const lineMaterial = new LineMaterial({ color: routePalette.routeTeal, linewidth: 3, depthTest: false, depthWrite: false });
  const lineGeometry = new LineSegmentsGeometry();
  lineGeometry.setPositions(model.motion.frames.slice(1).flatMap((frame, i) => [...(model.motion.frames[i]?.sample_m ?? []), ...frame.sample_m]));
  const line = new LineSegments2(lineGeometry, lineMaterial); line.name = 'qualifiedOreLoaderSamplePath'; line.userData.annotation = true; line.visible = input.mode === 'design'; line.renderOrder = 4; group.add(line);
  const ore = new Mesh(box, new MeshStandardMaterial({ color: routePalette.bareSteel, roughness: .9, metalness: .05 }));
  ore.name = 'oreLoaderSame20mmSample'; ore.userData.routeSceneKind = 'material'; ore.scale.fromArray(model.motion.sample_size_m); ore.visible = false; group.add(ore);
  const marker = new Mesh(new RingGeometry(.8, 1, 24), new MeshBasicMaterial({ color: routePalette.focus, side: DoubleSide, depthTest: false, depthWrite: false }));
  marker.name = 'oreLoaderSampleLocator'; marker.userData = { annotation: true, routeSceneKind: 'annotation' }; marker.visible = false; marker.renderOrder = 6; group.add(marker);
  const pickupBounds = () => {
    if (input.mode === 'original') return new Box3().setFromCenterAndSize(new Vector3(...model.pickup_m), new Vector3(1, 1, 1));
    group.updateMatrixWorld(true);
    const bounds = new Box3();
    for (const part of model.parts.filter(part => part.role.startsWith('fork_'))) {
      const mesh = parts.get(part.id); if (mesh) bounds.union(new Box3().setFromObject(mesh));
    }
    return bounds.expandByScalar(.4);
  };
  return {
    group, mechanismBounds, stockpileBounds, handoffBounds, pickupBounds,
    sourceMeshes: () => model.parts.filter(part => part.origin === 'registered_original' || part.shape === 'indexed_mesh').flatMap(part => {
      const mesh = parts.get(part.id); if (!mesh) return [];
      const bounds = new Box3().setFromObject(mesh);
      return [{ id: part.id, mesh_uuid: mesh.uuid, role: part.role, origin: part.origin, visible: mesh.visible, bounds_m: { min: bounds.min.toArray(), max: bounds.max.toArray() }, vertices: mesh.geometry.getAttribute('position').count, triangle_count: (mesh.geometry.index?.count ?? 0) / 3 }];
    }),
    key: `${model.sha256}|${input.mode}`,
    resize: (width: number, height: number) => lineMaterial.resolution.set(width, height),
    orientMarker: (camera: OrthographicCamera, height: number) => { marker.quaternion.copy(camera.quaternion); marker.scale.setScalar((camera.top - camera.bottom) / camera.zoom / Math.max(height, 1) * 12); },
    sample: (snapshot: TransferPlaybackSnapshot | null) => {
      ore.visible = input.mode === 'design' && snapshot?.planId === model.motion.id; marker.visible = ore.visible;
      if (!ore.visible || !snapshot) return null;
      const pose = model.at(snapshot.state.time_s);
      for (const [id, part] of Object.entries(pose.parts)) {
        const mesh = parts.get(id);
        if (mesh) { mesh.position.fromArray(part.position_m); mesh.scale.fromArray(part.size_m); mesh.quaternion.fromArray(part.quaternion_xyzw); }
      }
      ore.position.fromArray(pose.position_m); ore.quaternion.fromArray(pose.quaternion_xyzw); marker.position.copy(ore.position);
      group.updateMatrixWorld(true);
      const position = ore.getWorldPosition(new Vector3());
      const direction = new Vector3(...model.belt_end_m).sub(new Vector3(...model.handoff_m)).normalize();
      const beltDistance = snapshot.state.time_s < model.handoff_time_s ? 0 : Math.max(0, position.clone().sub(new Vector3(...model.handoff_m)).dot(direction));
      return { sample_id: model.motion.id, mesh_uuid: ore.uuid, world_matrix: ore.matrixWorld.toArray(), position_m: position.toArray(), quaternion_xyzw: ore.getWorldQuaternion(new Quaternion()).toArray(), size_m: ore.getWorldScale(new Vector3()).toArray(), belt_distance_m: beltDistance,
        moving_parts: Object.keys(pose.parts).flatMap(id => { const mesh = parts.get(id); return mesh ? [{ id, mesh_uuid: mesh.uuid, position_m: mesh.getWorldPosition(new Vector3()).toArray(), size_m: mesh.getWorldScale(new Vector3()).toArray(), quaternion_xyzw: mesh.getWorldQuaternion(new Quaternion()).toArray() }] : []; }) };
    },
    dispose: () => { disposeRouteGroup(group); lineMaterial.dispose(); },
  };
}
export type OreLoaderScene = ReturnType<typeof createOreLoaderScene>;
