import { chargeForLeg } from './routeCharge';
import type { ChargeView } from './routeCharge';
import type { RouteTopology, RouteTransition } from './routeTopology';

const metres = (value: number) => `${value.toLocaleString('ko-KR', { maximumFractionDigits: 6 })} m`;
const xyz = (point: readonly number[]) => `[${point.map(value => value.toFixed(6)).join(', ')}] m`;
export function ChargeIntakeDetail({ data, leg, view, onFocus }: { readonly data: RouteTopology; readonly leg: RouteTransition; readonly view?: ChargeView; readonly onFocus: (view: ChargeView) => void }) {
  const intake = chargeForLeg(data, leg);
  if (!intake) return null;
  return <section aria-label="CHARGE 원본 호퍼·장입 누락" data-charge-source-count={intake.source_connection_ids.length}>
    <h3>CHARGE 원본 호퍼 · 장입 인계 차단</h3>
    <p>원본 공개 GLB를 실제 배치 {xyz(intake.equipment.position_m)}, 회전 {intake.equipment.yaw_rad} rad, 배율 1로 표시합니다. 아래 두 상태는 원본 시각의 정지 표본이며 원료 흐름·소재 이동을 재생하지 않습니다.</p>
    <div className="route-step-controls" aria-label="CHARGE 실제 원본 상태">
      <button aria-pressed={view === 'closed'} data-charge-view="closed" onClick={() => onFocus('closed')}>호퍼 닫힘 · 원본 0초</button>
      <button aria-pressed={view === 'open'} data-charge-view="open" onClick={() => onFocus('open')}>국소 열림 · 원본 1.5초</button>
      <button aria-pressed={view === 'gap'} data-charge-view="gap" onClick={() => onFocus('gap')}>110m 인계 누락 위치 보기</button>
    </div>
    <dl><dt>실제 원본 호퍼 상단 중심</dt><dd data-charge-receptor={JSON.stringify(intake.receptor_m)}>{xyz(intake.receptor_m)}</dd><dt>초안 명목 작업점 · 실제 호퍼와 구분</dt><dd>{xyz(intake.nominal_draft_work_m)}</dd><dt>마지막 컨베이어 끝</dt><dd>{xyz(intake.final_gap.arrival_m)}</dd><dt>미설계 장입 인계</dt><dd data-charge-gap-m={intake.final_gap.horizontal_m}>수평 {metres(intake.final_gap.horizontal_m)} · 낙차 {metres(intake.final_gap.drop_m)} · 차단</dd></dl>
    <p>두 끝점과 충돌 위치만 표시합니다. 110m 피더는 설계되지 않았습니다. 0.1 × 0.1 m 검사 열의 국소 개방·하부 착지 면적은 20t 원료 통과, 유량 또는 보관 인계를 승인하지 않습니다.</p>
    <div className="route-source-table"><table><caption>원본 게이트 정지 표본 · 작은 검사 열에 한정</caption><thead><tr><th>원본 상태</th><th>시각</th><th>게이트 차폐 면적</th><th>하부 착지 면적</th></tr></thead><tbody>{intake.states.map(state => <tr key={state.status} data-charge-state={state.status}><th>{state.status === 'CLOSED' ? '닫힘' : '국소 검사 열만 열림'}</th><td>{state.source_time_s} s</td><td>{state.gate_occlusion_area_m2.toFixed(4)} m²</td><td>{state.landing_coverage_m2.toFixed(4)} m²</td></tr>)}</tbody></table></div>
    <h4>실제 장입 누락의 차단 근거 · {intake.final_gap.blockers.length}건</h4>
    <ul>{intake.final_gap.blockers.map(row => <li key={row.reference_id} data-charge-blocker-id={row.reference_id}><strong>{({ footprint: '기존 설비 외곽 간섭', hall_wall: '홀 경계·기존 개구부 불일치', ladle_clearance: '래들 왕복 운송 여유 간섭' })[row.kind]}</strong><small>{row.reference_id} · {xyz(row.position_m)}</small>{row.required_top_m !== null && <p>원본 차량·소재 여유 외곽 상단 {metres(row.required_top_m)} · {row.profile_id}</p>}<details><summary>원본 차단 설명</summary>{row.detail}</details></li>)}</ul>
    <details><summary>CHARGE 원본 좌표·정격·출처</summary><dl><dt>호퍼 테두리</dt><dd>{xyz(intake.rim_bounds_m.min)} ~ {xyz(intake.rim_bounds_m.max)}</dd><dt>목 부분</dt><dd>{xyz(intake.throat_bounds_m.min)} ~ {xyz(intake.throat_bounds_m.max)}</dd></dl><ul>{intake.nominal_pads.map(pad => <li key={pad.socket_id}>{pad.source_node_id} · {xyz(pad.position_m)} · 명목 {pad.declared_max_load_kg.toLocaleString('ko-KR')} kg · 런타임 미검증</li>)}</ul><ul>{intake.sources.map(source => <li key={source.path}>{source.path}<small>{source.sha256}</small></li>)}</ul><ul>{intake.limitations.map(text => <li key={text}>{text}</li>)}</ul></details>
  </section>;
}
