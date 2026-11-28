import type { EastRoute } from './routeEast';
import type { RouteTransition } from './routeTopology';

const length = (value: number) => `${value.toLocaleString('ko-KR', { maximumFractionDigits: 3 })} m`;
export const eastLegLabel = (mode: string, cargo: string) => `${mode === 'sea' ? '선박' : '도로 차량'} · ${cargo === 'material' ? '출하 방향' : '공차 복귀'}`;
export function EastRouteDetail({ east, leg, selectedId, onSelect }: { east: EastRoute; leg: RouteTransition; selectedId: string; onSelect: (id: string) => void }) {
  const related = east.process_references.some(row => leg.source_ids.includes(row.source_connection_id)) || leg.mode === 'sea' || leg.legs.some(row => row.mode === 'sea');
  if (!related) return null;
  const selected = east.legs.find(row => row.id === selectedId), vessel = east.vessels.find(row => row.asset_id === east.actual_asset_id);
  return <section className="route-east-detail" aria-label="해상·도로 분리 경로"><h3>해상 항로·도로 운송 · 형상 검사</h3><p>선박과 도로 차량의 실제 유향 경로를 각각 선택합니다. 하역·환적·고객 인수는 미확인이며, 소재 이동을 재생하지 않습니다.</p>
    <div className="route-step-controls">{east.legs.map(row => <button key={row.id} data-east-leg-id={row.id} aria-pressed={row.id === selectedId} onClick={() => onSelect(row.id)}>{eastLegLabel(row.mode, row.cargo)}<small>{length(row.length_m)} · {row.edge_ids.length}개 간선</small></button>)}</div>
    {selected && <><p>{selected.id} · 형상만 확인</p><ul>{selected.edges.map(row => <li key={row.id}>{row.id} · {length(row.length_m)}{row.hull_frames[0] && <><small>선체 루트 [{row.hull_frames[0].root_pose.position.join(', ')}] · 회전 {row.hull_frames[0].root_pose.yaw_rad.toFixed(3)} rad</small><small>실측 선창 [{row.hull_frames[0].true_hold_position_m.join(', ')}] · 항로 기준점 [{row.hull_frames[0].reference_position_m.join(', ')}] m</small><small>원본 선창과 항로 기준점 차이 {length(row.hull_frames[0].hold_reference_gap_m)}</small></>}{row.footprint_risks.length > 0 && <small>보수적 외곽 겹침 후보: {row.footprint_risks.map(risk => risk.owner_id).join(', ')} · 간섭 승인 대기</small>}</li>)}</ul></>}
    <details><summary>확인되지 않은 하역·접속 {east.handoffs.length}곳</summary><ul>{east.handoffs.map(row => <li key={row.id}><strong>{row.id}</strong><p>수평 {length(row.horizontal_gap_m)} · 높이 차 {length(row.elevation_delta_m)}</p><small>[{row.from_position_m.join(', ')}] → [{row.to_position_m.join(', ')}] m</small><p>{row.reason}</p></li>)}</ul></details>
    {vessel && <details><summary>비공개 원본 선체 외곽 근거</summary><p>실제 원본 메시에서 측정한 외곽만 표시합니다. 비공개 원본의 상세 메시를 표시하는 화면은 아닙니다.</p><dl><dt>자산 / 변형</dt><dd>{vessel.asset_id} / {vessel.variant_id}</dd><dt>원본 외곽</dt><dd>[{vessel.bounds_min_m.map(v => v.toFixed(3)).join(', ')}] ~ [{vessel.bounds_max_m.map(v => v.toFixed(3)).join(', ')}] m</dd><dt>선창 로컬 좌표</dt><dd>[{vessel.hold_local_m.join(', ')}] m</dd><dt>소켓 원본 선언</dt><dd>{vessel.socket_declared_max_load_kg.toLocaleString('ko-KR')} kg · 운항·하중 승인 아님</dd></dl><p>{vessel.glb_source.resolved_path}<small>{vessel.glb_source.sha256}</small></p></details>}
    <details><summary>선석·운항 검사 대기</summary><ul>{east.berth_constraints.map(row => <li key={row.id}>{row.id} · 선언 길이 {length(row.usable_length_m)} / 수심 {length(row.declared_depth_m)} · 참조 간선 {row.segment_ids.length}개 전체 예약 필요</li>)}</ul><p>실제 흘수·선저 여유·접안·선회·동적 점유 근거는 대기 중입니다.</p></details>
  </section>;
}
