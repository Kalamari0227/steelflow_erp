import { z } from 'zod';
import { equipmentLabel, processLabel } from '../presentation';
import { eastRoute } from './routeEast';
import { ladleCorridor } from './routeLadle';
import { chargeIntake } from './routeCharge';
import { stationClearance } from './StationClearanceDetail';
import type { ChargeView } from './routeCharge';
import { validateCanonicalRawPaths } from './routeGeometry';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const bounds = z.object({ min: point, max: point });
const gap = z.object({ code: z.string(), reference: z.string(), detail: z.string() });
const edge = z.object({ id: z.string(), from_node_id: z.string(), to_node_id: z.string(), mode: z.string(), points_m: z.array(point).min(2), length_m: z.number().nonnegative(), geometric_status: z.string().optional(), geometry_status: z.enum(['geometry_only', 'blocked_geometry']).optional(), obstruction_ids: z.array(z.string()).optional(), geometry_basis: z.enum(['draft_world', 'nominal_reference', 'source_physical_deck']).optional(), source_edge_id: z.string().nullable().optional() });
const traversal = z.object({ mode: z.string(), from_port_id: z.string().nullable(), to_port_id: z.string().nullable(), node_ids: z.array(z.string()), edge_ids: z.array(z.string()), length_m: z.number().nonnegative(), material_admission: z.literal('PENDING').optional(), geometry_status: z.enum(['geometry_only', 'blocked_geometry']).optional(), blocked_edge_ids: z.array(z.string()).default([]), id: z.string().nullable().optional(), geometry_basis: z.enum(['draft_world', 'nominal_reference', 'source_physical_deck']).optional(), source_edge_id: z.string().nullable().optional() });
const stage = z.object({ id: z.string(), ordinal: z.number(), equipment_id: z.string(), source_step_id: z.string().nullable(), source_ids: z.array(z.string()).default([]), name: z.string().optional(), role: z.string(), input_form: z.string().nullable(), output_form: z.string().nullable(), port_ids: z.array(z.string()) });
const transition = z.object({ id: z.string(), from_stage_id: z.string(), to_stage_id: z.string(), source_ids: z.array(z.string()), mode: z.string().nullable(), from_port_id: z.string().nullable(), to_port_id: z.string().nullable(), status: z.enum(['connected', 'gap']), node_ids: z.array(z.string()), edge_ids: z.array(z.string()), length_m: z.number().nonnegative(), gaps: z.array(gap), branch_id: z.string().optional(), kind: z.enum(['movement', 'operation']).optional(), cargo: z.enum(['material', 'empty_vehicle']).optional(), material_form: z.string().nullable().optional(), profile_id: z.string().nullable().optional(), transport_from_port_id: z.string().nullable().optional(), transport_to_port_id: z.string().nullable().optional(), legs: z.array(traversal).default([]), pending_checks: z.array(z.unknown()).default([]) });
const primitive = z.object({ id: z.string(), bed_id: z.string(), role: z.string(), shape: z.enum(['cylinder', 'box']), position_m: point, size_m: point, yaw_rad: z.number(), radius_m: z.number().nullable(), length_m: z.number().nullable(), axis_m: point.nullable(), origin: z.literal('new_design') });
export const RouteTopologySchema = z.object({
  schema_version: z.literal(1), units: z.literal('m'), up_axis: z.literal('Y'), status: z.literal('draft_unadmitted'), world_publications: z.literal(0),
  sources: z.array(z.object({ path: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })).min(1),
  world_sha256: z.string().regex(/^[0-9a-f]{64}$/), bounds_m: bounds,
  areas: z.array(z.object({ id: z.string(), kind: z.string(), owner_ids: z.array(z.string()), bounds_m: bounds })),
  owners: z.array(z.object({ id: z.string(), kind: z.string(), position_m: point, yaw_rad: z.number() })),
  footprints: z.array(z.object({ id: z.string(), owner_id: z.string(), position_m: point, yaw_rad: z.number(), size_m: point })),
  nodes: z.array(z.object({ id: z.string(), position_m: point, modes: z.array(z.string()) })),
  edges: z.array(edge),
  ports: z.array(z.object({ id: z.string(), owner_id: z.string(), socket_id: z.string(), node_id: z.string(), modes: z.array(z.string()) })),
  routes: z.array(z.object({ id: z.string(), product_id: z.string(), source_route_id: z.string(), stages: z.array(stage).min(1), transitions: z.array(transition), branches: z.array(z.object({ id: z.string(), kind: z.string(), mode: z.string().nullable(), stage_ids: z.array(z.string()), transition_ids: z.array(z.string()), source_ids: z.array(z.string()), status: z.string(), gap_count: z.number().int() })).default([]), status: z.string(), gap_count: z.number().int().nonnegative() })).length(20),
  summary: z.object({ route_count: z.literal(20), transition_count: z.number().int(), connected_transition_count: z.number().int(), gap_count: z.number().int() }).passthrough(),
}).passthrough();

export type RouteTopology = z.infer<typeof RouteTopologySchema>;
export type RouteEdge = Pick<z.infer<typeof edge>, 'id' | 'from_node_id' | 'to_node_id' | 'mode' | 'length_m' | 'geometric_status' | 'obstruction_ids' | 'geometry_basis' | 'source_edge_id'> & { points_m: readonly (readonly number[])[]; geometry_status?: string; coordinate_space?: 'physical_deck' };
export type RouteStage = z.infer<typeof stage>;
export type RouteTransition = z.infer<typeof transition>;
export type Traversal = z.infer<typeof traversal>;
export type RollerPrimitive = z.infer<typeof primitive>;
export type FactoryRoute = RouteTopology['routes'][number];
export type InspectionView = 'factory' | 'world' | 'route' | 'focus';
export type InspectionSelection = { routeId: string; stageId: string; transitionId: string; view: InspectionView; branchId?: string; eastLegId?: string; blueprintId?: string; chargeView?: ChargeView; preset?: 'charge-transfer' | 'ore-loader' | 'ore-journey' };
export const edgeBlocked = (edge: RouteEdge): boolean => edge.geometric_status === 'blocked' || edge.geometry_status === 'blocked_geometry';
export function connectedMovement(row: RouteTransition, edges: ReadonlyMap<string, RouteEdge>): boolean {
  return row.status === 'connected' && row.kind !== 'operation' && row.gaps.length === 0 && row.length_m > .000001 && row.edge_ids.length > 0
    && row.legs.every(leg => leg.geometry_status !== 'blocked_geometry')
    && row.edge_ids.every(id => { const edge = edges.get(id); return edge !== undefined && edge.geometry_basis !== 'nominal_reference' && !edgeBlocked(edge) && edge.length_m > 0; });
}

export function traceTransition(leg: Pick<RouteTransition, 'id' | 'status' | 'node_ids' | 'edge_ids'>, edges: ReadonlyMap<string, RouteEdge>): RouteEdge[] {
  if (leg.status === 'gap') return [];
  if (leg.node_ids.length !== leg.edge_ids.length + 1) throw new Error(`경로 노드 순서 불일치: ${leg.id}`);
  const ordered = leg.edge_ids.map((id, index) => {
    const row = edges.get(id);
    if (!row) throw new Error(`공유 경로 간선 누락: ${id}`);
    if (row.geometry_basis === 'nominal_reference') throw new Error(`명목 참조선은 이동 경로가 아닙니다: ${id}`);
    if (row.from_node_id !== leg.node_ids[index] || row.to_node_id !== leg.node_ids[index + 1]) throw new Error(`유향 경로 순서 불일치: ${leg.id}`);
    return row;
  });
  for (let index = 1; index < ordered.length; index++) {
    const previous = ordered[index - 1]?.points_m.at(-1), next = ordered[index]?.points_m[0];
    if (!previous || !next || Math.hypot(...previous.map((value, axis) => value - (next[axis] ?? Infinity))) > 0.001) throw new Error(`공유 경로 접속 좌표 불일치: ${leg.id}`);
  }
  return ordered;
}

export function transitionPaths(leg: RouteTransition, edges: ReadonlyMap<string, RouteEdge>): { id: string; mode: string | null; edges: RouteEdge[] }[] {
  if (leg.status === 'connected') return [{ id: leg.id, mode: leg.mode, edges: traceTransition(leg, edges) }];
  return leg.legs.map((part, index) => ({ id: part.id ?? `${leg.id}:partial:${index + 1}`, mode: part.mode, edges: traceTransition({ ...part, id: part.id ?? `${leg.id}:partial:${index + 1}`, status: 'connected' }, edges) }));
}

export function traceablePaths(paths: readonly { id: string; edges: readonly RouteEdge[] }[]): { id: string; edges: RouteEdge[] }[] {
  return paths.flatMap(path => {
    const chunks: RouteEdge[][] = [];
    let current: RouteEdge[] = [];
    for (const edge of path.edges) {
      if (edgeBlocked(edge)) { if (current.length) chunks.push(current); current = []; }
      else current.push(edge);
    }
    if (current.length) chunks.push(current);
    return chunks.map((edges, index) => ({ id: chunks.length === 1 && edges.length === path.edges.length ? path.id : `${path.id}:unblocked:${index + 1}`, edges }));
  });
}

export function rollerPrimitives(data: RouteTopology): RollerPrimitive[] {
  const candidate = data.roller_links;
  if (candidate === undefined) return [];
  const parsed = z.object({ geometry: z.array(primitive) }).safeParse(candidate);
  if (!parsed.success) throw new Error('롤러 미리보기 형상 계약이 올바르지 않습니다.');
  return parsed.data.geometry;
}

export function designPrimitives(data: RouteTopology): RollerPrimitive[] {
  const raw = data.raw_corridor;
  const primitives = rollerPrimitives(data);
  if (raw !== undefined) {
    const parsed = z.object({ geometry: z.array(primitive) }).safeParse(raw);
    if (!parsed.success) throw new Error('원료 컨베이어 미리보기 형상 계약이 올바르지 않습니다.');
    primitives.push(...parsed.data.geometry);
  }
  if (data.ladle_corridor !== undefined) {
    const parsed = z.object({ geometry: z.array(primitive) }).safeParse(data.ladle_corridor);
    if (!parsed.success) throw new Error('래들 운반 철도 미리보기 형상 계약이 올바르지 않습니다.');
    primitives.push(...parsed.data.geometry);
  }
  if (data.road_stations !== undefined) {
    const parsed = z.object({ geometry: z.array(z.object({ id: z.string(), station_id: z.string(), role: z.string(), shape: z.literal('box'), position_m: point, size_m: point, yaw_rad: z.number(), origin: z.literal('new_design') })) }).safeParse(data.road_stations);
    if (!parsed.success) throw new Error('도로 정차장 미리보기 형상 계약이 올바르지 않습니다.');
    primitives.push(...parsed.data.geometry.map(row => ({ ...row, bed_id: row.station_id, radius_m: null, length_m: null, axis_m: null })));
  }
  return primitives;
}

export function parseRouteTopology(input: unknown): RouteTopology {
  const data = RouteTopologySchema.parse(input);
  const edges = new Map(data.edges.map(row => [row.id, row]));
  if (edges.size !== data.edges.length || new Set(data.routes.map(row => row.id)).size !== 20) throw new Error('공유 경로 ID가 중복되었습니다.');
  const nodes = new Map(data.nodes.map(row => [row.id, row]));
  for (const edge of data.edges) {
    for (const [id, point] of [[edge.from_node_id, edge.points_m[0]], [edge.to_node_id, edge.points_m.at(-1)]] as const) {
      const node = nodes.get(id);
      if (!node || !point || Math.hypot(...point.map((value, axis) => value - (node.position_m[axis] ?? Infinity))) > .001) throw new Error(`간선과 노드의 실제 좌표 불일치: ${edge.id}`);
    }
  }
  for (const route of data.routes) for (const leg of route.transitions) transitionPaths(leg, edges);
  designPrimitives(data);
  eastRoute(data);
  ladleCorridor(data);
  chargeIntake(data);
  stationClearance(data);
  validateCanonicalRawPaths(data);
  return data;
}

export function parseInspectionSearch(search: string): InspectionSelection {
  const query = new URLSearchParams(search), view = query.get('scope'), charge = query.get('charge');
  const preset = query.get('preset');
  return { routeId: query.get('route') ?? '', stageId: query.get('stage') ?? '', transitionId: query.get('leg') ?? '', view: view === 'route' || view === 'focus' || view === 'world' ? view : 'factory', ...(query.has('branch') ? { branchId: query.get('branch') ?? '' } : {}), ...(query.has('east') ? { eastLegId: query.get('east') ?? '' } : {}), ...(query.has('blueprint') ? { blueprintId: query.get('blueprint') ?? '' } : {}), ...(charge === 'closed' || charge === 'open' || charge === 'gap' ? { chargeView: charge } : {}), ...(preset === 'charge-transfer' || preset === 'ore-loader' || preset === 'ore-journey' ? { preset } : {}) };
}

export function inspectionSearch(selection: InspectionSelection): string {
  const query = new URLSearchParams({ inspect: 'routes', scope: selection.view });
  if (selection.routeId) query.set('route', selection.routeId);
  if (selection.stageId) query.set('stage', selection.stageId);
  if (selection.transitionId) query.set('leg', selection.transitionId);
  if (selection.branchId) query.set('branch', selection.branchId);
  if (selection.eastLegId) query.set('east', selection.eastLegId);
  if (selection.blueprintId) query.set('blueprint', selection.blueprintId);
  if (selection.chargeView) query.set('charge', selection.chargeView);
  if (selection.preset) query.set('preset', selection.preset);
  return `?${query}`;
}

const names: Readonly<Record<string, string>> = {
  road: '도로 운송', rail: '출하 철도', hot_metal: '용선 철도', ladle: '래들 운반', roller: '롤러 이송', conveyor: '컨베이어', sea: '해상 운송', crane: '크레인 인계',
  receipt: '입고', process: '가공', dispatch: '출하', customer: '고객 인도', receiving: '입고', inspection: '검사', packaging: '포장', stock: '재고', delivery: '고객 인도',
  'arrival-gate': '입고 게이트', weighbridge: '계근대', 'receiving-inspection': '입고 검사', unload: '하역', quarantine: '격리', reinspect: '재검사',
  inspect: '제품 검사', package: '포장', store: '보관', custody: '보관 인계', wait: '출하 대기', load: '적재', secure: '적재 고정', weigh: '출하 계근', 'gate-out': '출문', 'customer-unload': '고객 하역', 'customer-accept': '고객 인수',
  'raw:unloader': '원료 하역기', 'raw:stacker': '원료 적치기', 'FINAL-INSPECTION': '최종 검사', PACKAGING: '포장', WAREHOUSE: '제품 창고', PORT: '항만', 'SHIP-TERMINAL': '선적 터미널', CUSTOMER: '고객 인도',
  'RAW-SHIP': '원료 운반선', 'transfer:rail': '철도 환적장', 'miniature:destination:rail': '철도 도착역', 'quay:product': '제품 선적 부두', 'quay:raw': '원료 하역 부두', 'miniature:destination:sea-product': '제품 도착항', 'miniature:destination:sea-raw': '원료 출발항',
  'carbon-upstream': '제선·제강', 'casting-slab': '슬래브 연주', 'casting-bloom': '블룸 연주', 'casting-billet': '빌렛 연주', sources: '원료장', logistics: '검사·창고·항만', 'outer-customer': '고객 인도 구역', fleet: '운송장비 대기장',
  'service-rail': '철도 서비스 구역', 'service-hot_metal': '용선 서비스 구역', 'service-ladle': '래들 서비스 구역', 'road-dispatch': '도로 출하장', quality: '품질·보관 구역',
};
export const modeLabel = (id: string | null): string => id === null ? '운송 방식 미지정' : names[id] ?? id;
export function ownerLabel(id: string): string {
  if (names[id]) return names[id];
  const existing = equipmentLabel(id);
  if (existing !== id) return existing;
  if (id.startsWith('receipt:')) return `${formLabelForReceipt(id.slice(8))} 입고장`;
  if (id.startsWith('func-')) {
    const functions: readonly [string, string][] = [['welder', '용접기'], ['looper', '루퍼'], ['scale-breaker', '스케일 브레이커'], ['air-knife', '에어 나이프'], ['shot-blasting', '쇼트 블라스트'], ['ultrasonic', '초음파 검사'], ['marking', '제품 마킹'], ['gas-cut', '가스 절단'], ['output-cutter', '출측 절단기'], ['shears', '전단기'], ['inspection', '검사기'], ['cooling', '냉각기'], ['cooler', '냉각기'], ['electrocleaning', '전해청정'], ['drying', '건조기'], ['base-coating', '기초 코팅'], ['domain-refinement', '자구 미세화'], ['hr-feed', '열연 소재 투입'], ['tll', '인장 교정'], ['stl', '슬리팅'], ['shl', '시트 절단']];
    return functions.find(([token]) => id.includes(token))?.[1] ?? '부속 공정 설비';
  }
  if (id === 'hr' || id === 'cr' || id === 'plate' || id === 'wire' || id === 'sts-hr' || id === 'ti-hr') return productLabelForZone(id);
  const tail = id.split(':').at(-1) ?? id;
  return names[tail] ?? id;
}
const formLabelForReceipt = (id: string) => ({ ORE: '철광석', COAL: '석탄', LIMESTONE: '석회석', NICKEL_ORE: '니켈 원료', SCRAP: '고철', SLAB: '슬래브', BLOOM: '블룸', BILLET: '빌렛', HR_COIL: '열연 코일', CR_COIL: '냉연 코일', STS_HR_COIL: '스테인리스 열연', TI_INGOT: '티타늄 잉곳', TI_HR_COIL: '티타늄 열연' })[id] ?? id;
const productLabelForZone = (id: string) => ({ hr: '열연', cr: '냉연', plate: '후판', wire: '선재', 'sts-hr': '스테인리스 열연', 'ti-hr': '티타늄 열연' })[id] ?? id;
export const pendingLabel = (code: string): string => ({ source_hardware_contact: '원본 하드웨어 접점 검증', hardware_contact_pending: '설비 작업점과 운송 포트 사이의 실제 인계 근거 없음', source_operation_pending: '하역·전환 작업의 실제 근거 확인 대기', source_policy_pending: '원본 정책·작업의 근거 확인 대기', rated_load: '하중·정격 검증', clearance: '간섭·여유 공간 검증', dynamic_reservation: '동적 운송 구간 예약 검증', source_port_missing: '원본 접속 포트 누락', missing_port: '해당 운송 방식의 실제 접속 포트 없음', disconnected_path: '유향 운송 경로가 중간에서 끊어짐', no_directed_path: '연속된 유향 경로 없음' })[code] ?? code;
export function stageLabel(row: RouteStage): string {
  if (row.name && /[가-힣]/.test(row.name)) return row.name;
  const translated = ({ 'Tension Leveller': '인장 교정기', CAF: '소둔 설비 (CAF)', VAF: '진공 소둔로 (VAF)', TLL: '인장 교정 라인 (TLL)', STL: '슬리팅 라인 (STL)', SHL: '시트 절단 라인 (SHL)' })[row.name ?? ''];
  if (translated) return translated;
  if (row.source_step_id) {
    const process = processLabel(row.source_step_id);
    if (process !== row.source_step_id) return process;
  }
  return ownerLabel(row.equipment_id);
}
