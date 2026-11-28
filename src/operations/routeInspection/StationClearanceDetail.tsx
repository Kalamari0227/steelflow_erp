import { z } from 'zod';
import type { LadleCorridor } from './routeLadle';
import type { RouteTopology } from './routeTopology';

const metres = (value: number) => `${value.toLocaleString('ko-KR', { maximumFractionDigits: 9 })} m`;
const xyz = (point: readonly number[]) => `[${point.map(value => value.toFixed(6)).join(', ')}] m`;
const point = z.tuple([z.number(), z.number(), z.number()]);
const pose = z.object({ position: point, yaw_rad: z.number() });
const schema = z.object({ world_sha256: z.string(), geometric_status: z.enum(['local_geometric_car_travel_proven', 'blocked']), path_admitted: z.literal(false), physical_admitted: z.literal(false), world_publications: z.literal(0),
  sources: z.array(z.object({ path: z.string(), sha256: z.string() }).passthrough()),
  registrations: z.array(z.object({ owner_id: z.string(), original_glb: z.string(), variant_glb: z.string(), world_from_original: pose, world_from_variant: pose, retained_mesh_count: z.number(), corresponding_vertex_mesh_count: z.number(), maximum_vertex_residual_m: z.number(), independent_vertical_datum_residual_m: z.number(), status: z.literal('source_registered_draft_design'), surveyed: z.literal(false) })),
  terminals: z.array(z.object({ owner_id: z.string(), native_equipment_state: z.string(), source_sha256: z.string(), moving_mesh_ids: z.array(z.string()), stationary_mesh_ids: z.array(z.string()), continuous_distance_m: z.number(), minimum_flange_bed_clearance_m: z.number(), minimum_wheel_support_margin_m: z.number(), start_vessel_pose: pose, end_vessel_pose: pose })),
});
export function stationClearance(data: RouteTopology) { return data.ladle_station_clearance === undefined ? null : schema.parse(data.ladle_station_clearance); }

export function StationClearanceDetail({ data, corridor }: { readonly data: RouteTopology; readonly corridor: LadleCorridor }) {
  const station = stationClearance(data), qualification = corridor.station_qualification;
  if (!qualification) return null;
  const witness = qualification.operational_clearance_witness;
  return <section aria-label="LF CAST 원본 정거장 기하 증거" data-station-geometry-status={corridor.geometric_status}>
    <h3>LF·CAST 원본 정거장 · 제한된 기하 검증</h3>
    <p>{qualification.geometric_path_connected ? '정확히 등록된 원본 형상에서 전진 267.5m의 연속 기하 경로를 확인했습니다.' : '정거장 원본을 대조했으나 남은 현장 차단 때문에 연속 기하 경로는 확인되지 않았습니다.'} LF는 인출 상태 73프레임, CAST는 초기 지지 상태 1프레임에 고정한 검증입니다. 실제 현장 측량·운전·액상 인계 승인은 대기 중입니다.</p>
    <p className="route-gap-reasons" data-station-clearance-m={witness.measured_distance_m}><strong>운영 여유 미달 · {metres(witness.measured_distance_m)} &lt; 원본 기준 {metres(witness.source_policy_minimum_m)}</strong><br />실제 두 꼭짓점 거리의 상한 증거입니다. 최소 여유를 인증한 값이 아니며, 비관통 기하 확인을 2m 여유 승인으로 바꾸지 않습니다.</p>
    <dl><dt>측정 이동 형상 / 정지 형상</dt><dd>{witness.moving_mesh_id}<br />{witness.stationary_mesh_id}</dd><dt>실제 측정점</dt><dd>{xyz(witness.moving_point_m)} → {xyz(witness.stationary_point_m)}</dd><dt>현재 승인 범위</dt><dd>기하 검토만 · 하중·총중량·WLL·열·예약·보관 인계·빈차 복귀 승인 대기</dd></dl>
    <ul>{qualification.terminals.map(terminal => <li key={terminal.owner_id} data-station-owner={terminal.owner_id}><strong>{terminal.owner_id} · {metres(terminal.continuous_distance_m)} 전진</strong><small>용기 시작 {xyz(terminal.start_vessel_pose.position)} → 도착 {xyz(terminal.end_vessel_pose.position)}</small><small>이동 형상 {terminal.moving_mesh_ids.length}개 / 정지 형상 {terminal.stationary_mesh_count}개 · 전체 설비 외곽 면제 없음</small><small>원본 SHA-256 {terminal.source_sha256}</small></li>)}</ul>
    {station && <details><summary>원본 정합·실제 접촉 측정</summary>{station.registrations.map(row => <div key={row.owner_id} data-station-registration={row.owner_id}><h4>{row.owner_id} · 원본 기준 등록 · 현장 측량 미확인</h4><p>보존 형상 {row.retained_mesh_count}개 / 꼭짓점 대응 {row.corresponding_vertex_mesh_count}개 · 최대 잔차 {metres(row.maximum_vertex_residual_m)} · 수직 기준 잔차 {metres(row.independent_vertical_datum_residual_m)}</p><p>원본 배치 {xyz(row.world_from_original.position)} / 검증 변형 배치 {xyz(row.world_from_variant.position)} · 실제 미터 배율 1</p><small>{row.original_glb} · {station.sources.find(source => source.path === row.original_glb)?.sha256}</small><small>{row.variant_glb} · {station.sources.find(source => source.path === row.variant_glb)?.sha256}</small></div>)}{station.terminals.map(row => <p key={row.owner_id}>{row.owner_id} · 실제 플랜지/베드 여유 {metres(row.minimum_flange_bed_clearance_m)} · 바퀴 지지 여유 {metres(row.minimum_wheel_support_margin_m)}</p>)}</details>}
    <details><summary>정거장 증거 해시·검증 범위</summary><dl><dt>월드</dt><dd>{qualification.world_sha256}</dd><dt>철도 설계 기하</dt><dd>{qualification.corridor_geometry_sha256}</dd><dt>정거장 증거 / 검사기 소스</dt><dd>{qualification.station_evidence_sha256}<br />{qualification.station_module_sha256}</dd><dt>역방향</dt><dd>동일 원본 형상의 역방향 철도 기하만 · 빈차 보관 인계 미승인</dd></dl></details>
  </section>;
}

export function SourceBindings({ data }: { readonly data: RouteTopology }) {
  const rows = z.array(z.object({ provider_id: z.string(), path: z.string(), resolved_path: z.string(), sha256: z.string(), provenance: z.enum(['current_worktree', 'retained_source']) })).parse(data.source_bindings ?? []);
  return rows.length ? <details><summary>현재·보존 원본 결합 근거 {rows.length}건</summary><ul>{rows.map((row, index) => <li key={index} data-source-provenance={row.provenance}><strong>{row.provenance === 'current_worktree' ? '현재 작업트리 원본' : '보존된 원본 증거'} · {row.provider_id}</strong><small>{row.path}</small><small>{row.resolved_path}</small><small>{row.sha256}</small></li>)}</ul></details> : null;
}
