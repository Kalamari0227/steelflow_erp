import type { RouteEdge } from './routeTopology';

export type TracePoint = readonly [number, number, number];
export type TracePathInput = { readonly id: string; readonly edges: readonly RouteEdge[] };
export type TraceStatus = 'ready' | 'running' | 'paused' | 'finished';
export type TraceSegment = { readonly edgeId: string; readonly from: TracePoint; readonly to: TracePoint; readonly start_m: number; readonly end_m: number };
export type RouteTrace = { readonly pathId: string; readonly first: TracePoint; readonly last: TracePoint; readonly length_m: number; readonly segments: readonly TraceSegment[] };
export type TraceRefusalCode = 'empty_path' | 'invalid_edge' | 'invalid_point' | 'node_discontinuity' | 'coordinate_discontinuity' | 'mode_handoff' | 'zero_length_edge' | 'length_mismatch';
export type PreparedRouteTrace = { readonly status: 'ready'; readonly trace: RouteTrace } | { readonly status: 'refused'; readonly code: TraceRefusalCode; readonly detail: string };
export type TraceSample = { readonly position_m: TracePoint; readonly distance_m: number; readonly edgeId: string };
export type TraceCursor = TraceSample & { readonly selectionKey: string; readonly pathId: string; readonly status: TraceStatus; readonly length_m: number; readonly duration_s: number; readonly previewSpeed_m_per_s: number };

export class RouteTraceError extends Error {
  readonly code: 'invalid_distance' | 'invalid_speed' | 'invalid_trace';
  constructor(code: RouteTraceError['code']) {
    super(`경로 기하 검토 입력 오류: ${code}`);
    this.name = 'RouteTraceError';
    this.code = code;
  }
}

function tracePoint(value: readonly number[]): TracePoint | null {
  const [x,y,z] = value;
  return value.length === 3 && x !== undefined && y !== undefined && z !== undefined && [x,y,z].every(Number.isFinite) ? [x,y,z] : null;
}

function samePoint(a: TracePoint, b: TracePoint): boolean {
  return a.every((value,axis) => value === b[axis]);
}

function refusal(code: TraceRefusalCode, reference: string): PreparedRouteTrace {
  const reasons: Readonly<Record<TraceRefusalCode,string>> = {
    empty_path: '선택한 실제 간선이 없습니다.', invalid_edge: '간선 식별자·방향·길이 정보가 올바르지 않습니다.',
    invalid_point: '간선에 유한한 미터 좌표가 없습니다.', node_discontinuity: '간선 사이 실제 노드 인계가 연결되지 않습니다.',
    coordinate_discontinuity: '간선 접속 좌표가 끊어져 있습니다.', mode_handoff: '다른 운송 방식의 인계를 건너뛸 수 없습니다.',
    zero_length_edge: '길이가 없는 간선으로 접속을 대신할 수 없습니다.', length_mismatch: '선언된 간선 길이와 실제 굴곡 길이가 다릅니다.',
  };
  return {status:'refused',code,detail:`${reasons[code]} ${reference}`};
}

export function prepareRouteTrace(path: TracePathInput): PreparedRouteTrace {
  if (!path.id || !path.edges.length) return refusal('empty_path',path.id);
  const segments: TraceSegment[] = [], ids = new Set<string>(), anchors = new Map<string,TracePoint>();
  let previous: RouteEdge | undefined, previousPoint: TracePoint | undefined, first: TracePoint | undefined, last: TracePoint | undefined, total = 0;
  for (const edge of path.edges) {
    if (!edge.id || ids.has(edge.id) || !edge.from_node_id || !edge.to_node_id || !edge.mode || !Number.isFinite(edge.length_m) || edge.length_m < 0) return refusal('invalid_edge',edge.id);
    ids.add(edge.id);
    if (previous && previous.to_node_id !== edge.from_node_id) return refusal('node_discontinuity',edge.id);
    if (previous && previous.mode !== edge.mode) return refusal('mode_handoff',edge.id);
    const points = edge.points_m.map(tracePoint);
    const start = points[0], end = points.at(-1);
    if (points.length < 2 || points.some(point => point === null) || !start || !end) return refusal('invalid_point',edge.id);
    if (previousPoint && !samePoint(previousPoint,start)) return refusal('coordinate_discontinuity',edge.id);
    const endpoints: readonly (readonly [string,TracePoint])[] = [[edge.from_node_id,start],[edge.to_node_id,end]];
    for (const [node,position] of endpoints) {
      const known = anchors.get(node);
      if (known && !samePoint(known,position)) return refusal('coordinate_discontinuity',edge.id);
      anchors.set(node,position);
    }
    let length = 0;
    for (let index = 1; index < points.length; index++) {
      const a = points[index-1], b = points[index];
      if (!a || !b) return refusal('invalid_point',edge.id);
      const step = Math.hypot(b[0]-a[0],b[1]-a[1],b[2]-a[2]);
      if (!Number.isFinite(step) || !Number.isFinite(total+step)) return refusal('invalid_point',edge.id);
      if (step === 0) continue;
      if (total+step <= total) return refusal('invalid_point',edge.id);
      segments.push({edgeId:edge.id,from:a,to:b,start_m:total,end_m:total+step});
      total += step; length += step;
    }
    if (length === 0) return refusal('zero_length_edge',edge.id);
    if (Math.abs(length-edge.length_m) > Math.max(1e-6,length*1e-9)) return refusal('length_mismatch',edge.id);
    first ??= start; last = end; previous = edge; previousPoint = end;
  }
  if (!first || !last || !segments.length || !Number.isFinite(total)) return refusal('empty_path',path.id);
  return {status:'ready',trace:{pathId:path.id,first,last,length_m:total,segments}};
}

export function sampleRouteTrace(trace: RouteTrace, distanceM: number): TraceSample {
  if (!Number.isFinite(distanceM)) throw new RouteTraceError('invalid_distance');
  const distance = Math.max(0,Math.min(trace.length_m,distanceM));
  const segment = distance === trace.length_m ? trace.segments.at(-1) : trace.segments.find(row => distance <= row.end_m);
  if (!segment) throw new RouteTraceError('invalid_trace');
  if (distance === trace.length_m) return {position_m:trace.last,distance_m:distance,edgeId:segment.edgeId};
  if (distance === 0) return {position_m:trace.first,distance_m:0,edgeId:segment.edgeId};
  const progress = (distance-segment.start_m)/(segment.end_m-segment.start_m);
  return {position_m:[segment.from[0]+(segment.to[0]-segment.from[0])*progress,
    segment.from[1]+(segment.to[1]-segment.from[1])*progress,segment.from[2]+(segment.to[2]-segment.from[2])*progress],distance_m:distance,edgeId:segment.edgeId};
}

export function traceCursorAt(trace: RouteTrace, selectionKey: string, distanceM: number, speedMPerS: number, status: TraceStatus): TraceCursor {
  const duration = trace.length_m/speedMPerS;
  if (!Number.isFinite(speedMPerS) || speedMPerS <= 0 || !Number.isFinite(duration)) throw new RouteTraceError('invalid_speed');
  const sample = sampleRouteTrace(trace,distanceM);
  return {...sample,selectionKey,pathId:trace.pathId,status:sample.distance_m === trace.length_m ? 'finished' : status,
    length_m:trace.length_m,duration_s:duration,previewSpeed_m_per_s:speedMPerS};
}
