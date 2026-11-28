import { Box3, Box3Helper, BoxGeometry, BufferGeometry, Color, CylinderGeometry, Euler, Float32BufferAttribute, Group, InstancedMesh, LineBasicMaterial, LineDashedMaterial, LineSegments, Matrix4, Mesh, MeshStandardMaterial, OrthographicCamera, Quaternion, Texture, Vector3 } from 'three';
import { visualTokens } from '../scene/visualTokens';
import type { FactoryRoute, RollerPrimitive, RouteEdge, RouteStage, RouteTopology, RouteTransition } from './routeTopology';
import { designPrimitives, transitionPaths } from './routeTopology';
import { previewEquipment } from './routeAssets';
import { boxCorners } from '../scene/miniatureCompositionMath';
import { createVesselEnvelope, eastRoute, vesselBounds } from './routeEast';
import { chargeIntake } from './routeCharge';

export const routePalette = visualTokens.palette;
export const modeColor = (mode: string): string => ({ road: routePalette.road, rail: routePalette.rail, hot_metal: routePalette.hotMetalRail, ladle: routePalette.structuralSteel, roller: routePalette.routeTeal, conveyor: routePalette.conveyor, sea: routePalette.water })[mode] ?? routePalette.structuralSteel;
export const areaBox = (area: RouteTopology['areas'][number]): Box3 => new Box3(new Vector3(...area.bounds_m.min), new Vector3(...area.bounds_m.max));
export const footprintBox = (part: RouteTopology['footprints'][number]): Box3 => new Box3().setFromCenterAndSize(new Vector3(), new Vector3(...part.size_m)).applyMatrix4(new Matrix4().makeRotationY(part.yaw_rad).setPosition(new Vector3(...part.position_m)));
export function ownerBounds(data: RouteTopology, id: string): Box3 {
  const east = id === 'SHIP' ? eastRoute(data) : null;
  if (east) return vesselBounds(east);
  const native = previewEquipment(data)?.equipment.find(row => row.owner_id === id) ?? (id === 'CHARGE-A' ? chargeIntake(data)?.equipment : undefined);
  if (native) return new Box3(new Vector3(...native.native_bounds_m.min), new Vector3(...native.native_bounds_m.max)).applyMatrix4(new Matrix4().makeRotationY(native.yaw_rad).setPosition(new Vector3(...native.position_m)));
  return data.footprints.filter(row => row.owner_id === id).reduce((box, part) => box.union(footprintBox(part)), new Box3());
}

export function factoryBounds(data: RouteTopology): Box3 {
  const onsite = data.footprints.filter(part => part.owner_id !== 'CUSTOMER' && !part.owner_id.startsWith('miniature:destination:') && !part.owner_id.startsWith('bay:ship:'));
  return onsite.reduce((bounds, part) => bounds.union(footprintBox(part)), new Box3()).expandByScalar(40);
}

export function fitRouteCamera(camera: OrthographicCamera, bounds: Box3, width: number, height: number, top: boolean): Vector3 {
  const target = bounds.getCenter(new Vector3()), size = bounds.getSize(new Vector3()), radius = Math.max(2, size.length()), alongX = size.x > size.z;
  camera.zoom = 1; camera.near = .01; camera.far = radius * 8;
  camera.up.copy(top ? alongX ? new Vector3(0, 0, -1) : new Vector3(1, 0, 0) : new Vector3(0, 1, 0));
  camera.position.copy(target).add((top ? new Vector3(0, 1, .00001) : alongX ? new Vector3(-.08, 1, 1.4) : new Vector3(-1, 1.6, .08)).normalize().multiplyScalar(radius * 2));
  camera.lookAt(target); camera.updateMatrixWorld(true);
  const projected = boxCorners(bounds).map(point => point.applyMatrix4(camera.matrixWorldInverse));
  const xs = projected.map(point => point.x), ys = projected.map(point => point.y), aspect = width / height;
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const halfHeight = Math.max((maxY - minY) / 2, (maxX - minX) / 2 / aspect) * 1.1;
  const shift = new Vector3().setFromMatrixColumn(camera.matrixWorld, 0).multiplyScalar((minX + maxX) / 2).add(new Vector3().setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar((minY + maxY) / 2));
  camera.position.add(shift); target.add(shift); camera.lookAt(target);
  camera.top = halfHeight; camera.bottom = -halfHeight; camera.left = -halfHeight * aspect; camera.right = -camera.left;
  camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
  return target;
}

export function edgePositions(edges: readonly RouteEdge[]): number[] {
  return edges.flatMap(edge => edge.points_m.slice(1).flatMap((point, index) => [...(edge.points_m[index] ?? []), ...point]));
}

export function createNetworkLines(edges: readonly RouteEdge[], color: string, dashed = false): LineSegments {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(edgePositions(edges), 3));
  const material = dashed ? new LineDashedMaterial({ color, dashSize: 8, gapSize: 5 }) : new LineBasicMaterial({ color });
  const lines = new LineSegments(geometry, material);
  if (dashed) lines.computeLineDistances();
  lines.userData.edgeIds = edges.map(row => row.id);
  return lines;
}

export function createFactoryContext(data: RouteTopology): Group {
  const context = new Group();
  for (const area of data.areas) {
    const bounds = areaBox(area);
    if (area.kind === 'zone') {
      const outline = new Box3Helper(new Box3(new Vector3(bounds.min.x, 0, bounds.min.z), new Vector3(bounds.max.x, 0, bounds.max.z)), new Color(routePalette.border));
      context.add(outline);
    } else if (area.kind === 'hall') {
      const outline = new Box3Helper(bounds, new Color(routePalette.shedBlue));
      outline.userData.ownerIds = area.owner_ids;
      context.add(outline);
    }
  }
  const nativeOwners = new Set(previewEquipment(data)?.equipment.map(row => row.owner_id) ?? []);
  const charge = chargeIntake(data);
  if (charge) nativeOwners.add(charge.equipment.owner_id);
  const east = eastRoute(data);
  if (east) { nativeOwners.add('SHIP'); context.add(createVesselEnvelope(east)); }
  for (const part of data.footprints.filter(row => !row.owner_id.startsWith('hall-') && !nativeOwners.has(row.owner_id))) {
    const mesh = new Mesh(new BoxGeometry(...part.size_m), new MeshStandardMaterial({ color: part.owner_id.startsWith('bay:') ? routePalette.ground : routePalette.shedTeal, ...visualTokens.materials.paintedShed }));
    mesh.position.fromArray(part.position_m); mesh.rotation.y = part.yaw_rad;
    mesh.userData.ownerIds = [part.owner_id]; mesh.userData.footprintId = part.id;
    context.add(mesh);
  }
  for (const mode of new Set(data.edges.map(row => row.mode))) {
    const unique = new Map<string, RouteEdge>();
    for (const edge of data.edges.filter(row => row.mode === mode && row.geometry_basis !== 'nominal_reference')) {
      const key = edge.points_m.map(point => point.join(',')).join(';'), reverse = [...edge.points_m].reverse().map(point => point.join(',')).join(';');
      if (!unique.has(reverse)) unique.set(key, edge);
    }
    context.add(createNetworkLines([...unique.values()], modeColor(mode), mode === 'rail' || mode === 'hot_metal'));
  }
  const batches = new Map<string, { color: string; parts: RollerPrimitive[] }>();
  for (const part of designPrimitives(data)) {
    const color = part.role === 'wall' ? routePalette.shedBlue : part.role === 'jamb' || part.role === 'header' || part.role === 'stop_marking' || part.role === 'queue_marking' ? routePalette.cranePaint : part.role === 'road_surface' ? routePalette.road : part.role === 'roller' || part.role === 'shaft' || part.role === 'scale_deck' ? routePalette.bareSteel : part.role === 'belt_deck' || part.role === 'return_belt' ? routePalette.conveyor : routePalette.structuralSteel;
    const key = JSON.stringify([part.shape, part.size_m, part.radius_m, part.length_m, part.axis_m, color]);
    const batch = batches.get(key);
    if (batch) batch.parts.push(part); else batches.set(key, { color, parts: [part] });
  }
  for (const batch of batches.values()) {
    const part = batch.parts[0];
    if (!part) continue;
    const geometry = part.shape === 'cylinder' && part.radius_m !== null && part.length_m !== null ? new CylinderGeometry(part.radius_m, part.radius_m, part.length_m, 16) : new BoxGeometry(...part.size_m);
    if (part.shape === 'cylinder' && part.axis_m) geometry.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(...part.axis_m).normalize()));
    const mesh = new InstancedMesh(geometry, new MeshStandardMaterial({ color: batch.color, ...visualTokens.materials.structuralSteel }), batch.parts.length);
    batch.parts.forEach((row, index) => mesh.setMatrixAt(index, new Matrix4().compose(new Vector3(...row.position_m), new Quaternion().setFromEuler(new Euler(0, row.yaw_rad, 0)), new Vector3(1, 1, 1))));
    mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingBox(); mesh.computeBoundingSphere();
    mesh.userData.designPrimitiveIds = batch.parts.map(row => row.id);
    context.add(mesh);
  }
  context.updateMatrixWorld(true);
  return context;
}

export function routeBounds(data: RouteTopology, route: FactoryRoute, stage?: RouteStage, leg?: RouteTransition, edgeId = ''): Box3 {
  const bounds = new Box3(), edgeMap = new Map(data.edges.map(row => [row.id, row]));
  if (edgeId) {
    const edge = edgeMap.get(edgeId);
    if (edge) for (const point of edge.points_m) bounds.expandByPoint(new Vector3(...point));
  } else {
    const stages = stage ? [stage] : leg ? route.stages.filter(row => row.id === leg.from_stage_id || row.id === leg.to_stage_id) : route.stages;
    const owners = new Set(stages.map(row => row.equipment_id));
    for (const owner of owners) bounds.union(ownerBounds(data, owner));
    const legs = leg ? [leg] : stage ? route.transitions.filter(row => row.from_stage_id === stage.id || row.to_stage_id === stage.id) : route.transitions;
    for (const item of legs) {
      if (!stage) for (const path of transitionPaths(item, edgeMap)) for (const edge of path.edges) for (const point of edge.points_m) bounds.expandByPoint(new Vector3(...point));
      for (const portId of [item.from_port_id, item.to_port_id]) {
        const port = data.ports.find(row => row.id === portId), node = data.nodes.find(row => row.id === port?.node_id);
        if (node && (!stage || port?.owner_id === stage.equipment_id)) bounds.expandByPoint(new Vector3(...node.position_m));
      }
    }
  }
  if (bounds.isEmpty()) return new Box3(new Vector3(...data.bounds_m.min), new Vector3(...data.bounds_m.max));
  return bounds.expandByScalar(Math.max(1.5, Math.min(25, bounds.getSize(new Vector3()).length() * .12)));
}

export function disposeRouteGroup(group: Group): void {
  group.traverse(object => {
    if (object instanceof Mesh || object instanceof LineSegments) {
      if (object instanceof InstancedMesh) object.dispose();
      object.geometry.dispose();
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        for (const value of Object.values(material)) if (value instanceof Texture) value.dispose();
        material.dispose();
      }
    }
  });
  group.clear();
}
