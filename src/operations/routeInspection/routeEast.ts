import { z } from 'zod';
import { Box3, BoxGeometry, Group, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import type { RouteEdge, RouteTopology } from './routeTopology';
import { visualTokens } from '../scene/visualTokens';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const source = z.object({ path: z.string(), resolved_path: z.string(), sha256: z.string() });
const frame = z.object({ reference_position_m: point, root_pose: z.object({ position: point, yaw_rad: z.number() }), true_hold_position_m: point, hold_reference_gap_m: z.number() });
const edge = z.object({ id: z.string(), from_node_id: z.string(), to_node_id: z.string(), points_m: z.array(point), length_m: z.number(), berth_ids: z.array(z.string()), conflict_zone_ids: z.array(z.string()), hull_frames: z.array(frame), footprint_risks: z.array(z.object({ footprint_id: z.string(), owner_id: z.string(), classification: z.string(), status: z.literal('PENDING') })) });
const schema = z.object({
  schema_version: z.literal(1), units: z.literal('m'), up_axis: z.literal('Y'), status: z.literal('draft_unadmitted'), path_admitted: z.literal(false), physical_admitted: z.literal(false), world_publications: z.literal(0), actual_asset_id: z.literal('steelflow:transport:ship-existing'),
  vessels: z.array(z.object({ asset_id: z.string(), variant_id: z.string(), placement_ids: z.array(z.string()), glb_source: source, native_source: source, bounds_min_m: point, bounds_max_m: point, hold_local_m: point, socket_declared_max_load_kg: z.number(), socket_forms: z.array(z.string()), delivery: z.literal('private_local_source_envelope'), designation: z.literal('source_measured_geometry_only') })),
  legs: z.array(z.object({ id: z.string(), mode: z.enum(['sea', 'road']), cargo: z.enum(['material', 'empty_vehicle']), from_port_id: z.string(), to_port_id: z.string(), node_ids: z.array(z.string()), edge_ids: z.array(z.string()), edges: z.array(edge), length_m: z.number(), status: z.literal('geometry_only') })),
  handoffs: z.array(z.object({ id: z.string(), from_position_m: point, to_position_m: point, horizontal_gap_m: z.number(), elevation_delta_m: z.number(), reason: z.string(), status: z.literal('PENDING') })),
  process_references: z.array(z.object({ product_id: z.string(), source_connection_id: z.string(), leg_ids: z.array(z.string()), status: z.literal('gap') })),
  berth_constraints: z.array(z.object({ id: z.string(), usable_length_m: z.number(), declared_depth_m: z.number(), segment_ids: z.array(z.string()), reservation_scope: z.literal('all_referenced_segments'), status: z.literal('PENDING') })), limitations: z.array(z.string()),
});
export type EastRoute = z.infer<typeof schema>;
export type EastLeg = EastRoute['legs'][number];
export function eastRoute(data: RouteTopology): EastRoute | null {
  if (data.east_route === undefined) return null;
  const east = schema.parse(data.east_route), sourceEdges = new Map(data.edges.map(row => [row.id, row]));
  const actual = east.vessels.find(row => row.asset_id === east.actual_asset_id);
  if (!actual || actual.placement_ids.length !== 1 || actual.placement_ids[0] !== 'equipment:SHIP') throw new Error('실제 SHIP 원본 등록이 일치하지 않습니다.');
  for (const leg of east.legs) {
    if (leg.node_ids.length !== leg.edge_ids.length + 1 || leg.edges.length !== leg.edge_ids.length) throw new Error(`동측 부분 경로 순서 불일치: ${leg.id}`);
    for (const [index, edge] of leg.edges.entries()) {
      const source = sourceEdges.get(edge.id);
      if (!source || source.mode !== leg.mode || edge.id !== leg.edge_ids[index] || source.from_node_id !== leg.node_ids[index] || source.to_node_id !== leg.node_ids[index + 1] || JSON.stringify(source.points_m) !== JSON.stringify(edge.points_m)) throw new Error(`동측 원본 간선 불일치: ${edge.id}`);
    }
  }
  return east;
}
export function eastEdges(leg: EastLeg): RouteEdge[] {
  return leg.edges.map(row => ({ ...row, mode: leg.mode }));
}
export function vesselFrame(east: EastRoute, legId = '', edgeId = '') {
  const leg = east.legs.find(row => row.id === legId && row.mode === 'sea') ?? east.legs.find(row => row.mode === 'sea' && row.cargo === 'material');
  return (leg?.edges.find(row => row.id === edgeId) ?? leg?.edges[0])?.hull_frames[0];
}
export function vesselBounds(east: EastRoute, legId = '', edgeId = ''): Box3 {
  const vessel = east.vessels.find(row => row.asset_id === east.actual_asset_id), frame = vesselFrame(east, legId, edgeId);
  if (!vessel || !frame) return new Box3();
  return new Box3(new Vector3(...vessel.bounds_min_m), new Vector3(...vessel.bounds_max_m)).applyMatrix4(new Matrix4().makeRotationY(frame.root_pose.yaw_rad).setPosition(new Vector3(...frame.root_pose.position)));
}
export function createVesselEnvelope(east: EastRoute): Group {
  const root = new Group(); root.name = 'sourceSHIPEnvelope'; root.userData.ownerIds = ['SHIP'];
  const vessel = east.vessels.find(row => row.asset_id === east.actual_asset_id), frame = vesselFrame(east);
  if (!vessel || !frame) return root;
  const box = new Box3(new Vector3(...vessel.bounds_min_m), new Vector3(...vessel.bounds_max_m)), size = box.getSize(new Vector3());
  const mesh = new Mesh(new BoxGeometry(size.x, size.y, size.z), new MeshBasicMaterial({ color: visualTokens.palette.water, wireframe: true }));
  mesh.position.copy(box.getCenter(new Vector3())); root.add(mesh);
  root.position.fromArray(frame.root_pose.position); root.rotation.y = frame.root_pose.yaw_rad;
  root.userData.assetId = vessel.asset_id; root.userData.sourceSha256 = vessel.glb_source.sha256;
  return root;
}
