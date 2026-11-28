import { z } from 'zod';
import { formLabel } from '../presentation';
import type { RouteTopology, RouteTransition } from './routeTopology';

const source = z.object({ path: z.string(), sha256: z.string(), pointer: z.string() });
const formMatch = z.object({ material_form: z.string(), canonical_families: z.array(z.string()), matched_source_form: z.string(), method: z.enum(['literal', 'canonical_family']), scope: z.literal('nominal_rating_lookup_only'), source_refs: z.array(source) });
const rating = z.object({ kind: z.string(), value_kg: z.number().nonnegative(), owner_id: z.string(), role: z.string(), forms: z.array(z.string()), source_refs: z.array(source), asset_id: z.string().optional(), variant_id: z.string().optional(), socket_id: z.string().optional(), node_id: z.string().optional(), source_material_version_id: z.string().optional(), source_binding_status: z.literal('NOMINAL_ONLY_RUNTIME_UNVERIFIED').optional(), form_match: formMatch.optional() });
const connection = z.object({ connection_id: z.string(), product_id: z.string(), status: z.literal('PENDING'), planned_net_per_piece_kg: z.number().nonnegative().nullable(), piece_count: z.number().int().nonnegative(), parcels: z.array(z.object({ id: z.string(), net_kg: z.number().nonnegative(), form: z.string() })), mass_basis: z.string(), source_refs: z.array(source), ratings: z.array(rating), lifted_gross_kg: z.null(), support_reaction_kg: z.null(), pending_reasons: z.array(z.string()) });
export const RouteLoadsSchema = z.object({ schema_version: z.literal(1), status: z.literal('PENDING'), connections: z.record(z.string(), connection) });
export function nominalLoadSummary(data: RouteTopology) {
  const parsed = RouteLoadsSchema.safeParse(data.route_loads);
  if (!parsed.success) return null;
  const sockets = Object.values(parsed.data.connections).flatMap(row => row.ratings).filter(row => row.kind === 'source_socket_limit_kg');
  return { count: sockets.length, literal: sockets.filter(row => row.form_match?.method === 'literal').length, canonical: sockets.filter(row => row.form_match?.method === 'canonical_family').length, unrecorded: sockets.filter(row => !row.form_match).length };
}
const kg = (value: number | null) => value === null ? '미확인' : `${value.toLocaleString('ko-KR', { maximumFractionDigits: 3 })} kg`;
const ratingName = (kind: string) => ({ source_socket_limit_kg: '원본 소켓 선언 한계', fleet_payload_limit_kg: '운송장비 순적재 한계', equipment_process_limit_kg: '설비 처리 한계', source_fixture_net_kg: '별도 원본 시나리오 순하중' })[kind] ?? kind;
const pendingReason = (code: string) => ({ planned_recipe_unit_has_no_runtime_material_version_or_custody: '계획 소재에 런타임 소재 버전·실제 보관 인계 근거가 없습니다.', vessel_container_and_rigging_tare_and_lifted_gross_unverified: '용기·인양 부속의 빈 질량과 인양 총중량이 미확인입니다.', exact_hook_stand_yoke_hoist_WLL_unverified: '해당 훅·받침·요크·호이스트 조합의 허용 작업하중이 미확인입니다.', vehicle_tare_axle_distribution_and_support_reactions_unverified: '차체 질량·축중 분포·받침 반력이 미확인입니다.', nominal_source_ratings_do_not_admit_the_route_or_original_reach: '원본 정격 선언만으로 경로·크레인 도달을 승인할 수 없습니다.' })[code] ?? code;

export function RouteLoadDetail({ data, leg }: { data: RouteTopology; leg: RouteTransition }) {
  const parsed = RouteLoadsSchema.safeParse(data.route_loads);
  if (data.route_loads !== undefined && !parsed.success) return <section className="route-load-detail" aria-label="선택 구간 하중 근거"><h3>하중 원본 확인 실패</h3><p role="alert">공유 하중 자료의 계약이 일치하지 않습니다. 하중·정격을 표시할 수 없습니다.</p></section>;
  const rows = parsed.success ? leg.source_ids.flatMap(id => parsed.data.connections[id] ? [parsed.data.connections[id]] : []) : [];
  return <section className="route-load-detail" aria-label="선택 구간 하중 근거"><h3>하중·정격 · 물리 승인 대기</h3>
    {!rows.length ? <p>이 구간에 연결된 하중 원본이 없습니다. 인양 총중량·받침 반력·정격 승인을 추정하지 않습니다.</p> : rows.map(row => <div key={row.connection_id}>
      <p><strong>{row.connection_id}</strong></p><dl><dt>계획 순질량 / 개체</dt><dd>{kg(row.planned_net_per_piece_kg)}</dd><dt>개별 소재 수</dt><dd>{row.piece_count}개 · 분할 소재는 각각 별도 하중</dd><dt>인양 총중량</dt><dd>{kg(row.lifted_gross_kg)} · 용기·인양 부속의 질량 근거 필요</dd><dt>받침 반력</dt><dd>{kg(row.support_reaction_kg)} · 지지·분배 근거 필요</dd></dl>
      <ul>{row.parcels.map(parcel => <li key={parcel.id}>{parcel.id} · {formLabel(parcel.form)} · 순질량 {kg(parcel.net_kg)}</li>)}</ul>
      <details><summary>적용 범위별 원본 선언 {row.ratings.length}개</summary>{row.ratings.length ? <ul>{row.ratings.map((item, index) => <li key={index}><strong>{ratingName(item.kind)}: {kg(item.value_kg)}</strong><p>{item.owner_id} · 역할 {item.role} · {item.forms.length ? item.forms.map(formLabel).join(', ') : '형태 제한 선언 없음'}</p>{(item.asset_id || item.variant_id || item.node_id || item.socket_id) && <small>{[item.asset_id, item.variant_id, item.node_id, item.socket_id].filter(Boolean).join(' / ')}</small>}{item.source_material_version_id && <small>원본 시나리오 소재 버전: {item.source_material_version_id}</small>}{item.form_match && <div className="route-form-match" data-form-match-method={item.form_match.method}><p>명목 정격 조회만 · 런타임 결합 미검증</p><p>소재 원문 {item.form_match.material_form} → 원본 선언 {item.form_match.matched_source_form} · {item.form_match.method === 'literal' ? '원문 일치' : '정규 계열 조회'} ({item.form_match.method})</p><p>정규 계열: {item.form_match.canonical_families.join(', ')} · 열·기하·산업 호환 승인 아님</p>{item.form_match.source_refs.map((ref, i) => <small key={i}>{ref.path} · {ref.pointer} · {ref.sha256}</small>)}<small>{item.source_binding_status} · {item.form_match.scope}</small></div>}<ul>{item.source_refs.map((ref, i) => <li key={i}><small>{ref.path} · {ref.pointer}<br />{ref.sha256}</small></li>)}</ul></li>)}</ul> : <p>이 구간에 적용 가능한 정격 원본 선언이 없습니다.</p>}</details>
      <details><summary>미확인 하중 근거·출처</summary><ul>{row.pending_reasons.map((reason, index) => <li key={index}>{pendingReason(reason)}<small>{reason}</small></li>)}</ul><ul>{row.source_refs.map((ref, index) => <li key={index}>{ref.path} · {ref.pointer}<small>{ref.sha256}</small></li>)}</ul></details>
    </div>)}
  </section>;
}
