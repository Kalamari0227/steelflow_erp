import { useState } from 'react';
import { ladleCorridor } from './routeLadle';
import type { LadleAperture, LadleCorridor } from './routeLadle';
import type { RouteTopology, RouteTransition } from './routeTopology';
import { routePalette } from './routeScene';
import { StationClearanceDetail } from './StationClearanceDetail';

const metres = (value: number) => `${value.toLocaleString('ko-KR', { maximumFractionDigits: 3 })} m`;
type Props = { data: RouteTopology; leg: RouteTransition; blueprintId?: string; onBlueprint: (id: string) => void; onFocusRoute: () => void };

export function LadleCorridorDetail({ data, leg, blueprintId, onBlueprint, onFocusRoute }: Props) {
  const corridor = ladleCorridor(data);
  if (!corridor || !corridor.source_connection_ids.some(id => leg.source_ids.includes(id))) return null;
  const blocked = corridor.clearance.filter(row => row.status === 'BLOCKED');
  const selected = corridor.apertures.find(row => row.id === blueprintId) ?? corridor.apertures[0];
  const length = corridor.edges.filter(row => row.direction === 'loaded').reduce((sum, row) => sum + row.length_m, 0);
  return <section aria-label="래들 철도 현장 차단">
    <h3>LF → CAST · 설계 기하 검토</h3>
    <p>실제 중심 경로 {metres(length)} · 현장 차단 {blocked.length}개 · 운영 승인 대기. 철도·벽면·문틀은 공유 설계의 실제 솔리드이며, 기하 커서도 차단 간선을 건너가지 않습니다.</p>
    <button onClick={onFocusRoute}>LF→CAST {metres(length)} 경로 맞춤</button>
    <StationClearanceDetail data={data} corridor={corridor} />
    {corridor.apertures.length > 0 && <>
      <div className="route-step-controls" aria-label="래들 개구부 도면 선택">{corridor.apertures.map(row => <button key={row.id} data-ladle-blueprint-id={row.id} aria-pressed={selected?.id === row.id} onClick={() => onBlueprint(row.id)}>{row.hall_id === 'hall-carbon-upstream' ? 'LF 출측 벽면 도면' : 'CAST 입측 벽면 도면'}<small>X = {row.wall_face_x_m} m</small></button>)}</div>
      {selected && <ApertureBlueprint key={selected.id} aperture={selected} corridor={corridor} />}
    </>}
    <h3>현재 현장 판정 · 설계 후</h3>
    <ul>{corridor.clearance.map((row, index) => <li key={index}><strong>{row.status === 'BLOCKED' ? '차단' : '확인 대기'} · {row.reference_id}</strong><p>{row.detail}</p><small>외곽 [{row.bounds_m.min.join(', ')}] ~ [{row.bounds_m.max.join(', ')}] m · {row.kind}</small></li>)}</ul>
    {corridor.baseline_clearance.length > 0 && <details><summary>이전 벽 차단 근거 · 비교용</summary><p>새 개구부 설계 전 기록입니다. 현재 판정과 분리합니다.</p><ul>{corridor.baseline_clearance.map((row, index) => <li key={index}>{row.reference_id} · {row.status}<p>{row.detail}</p></li>)}</ul></details>}
    <details><summary>남은 액상 인계·복귀 검증</summary><ul>{corridor.pending_gates.map((gate, index) => <li key={index}>{gate}</li>)}</ul><ul>{corridor.native_legs.map(row => <li key={row.id}>{row.id}<small>[{row.start_m.join(', ')}] → [{row.end_m.join(', ')}] m · 보관 인계 승인 대기</small></li>)}</ul></details>
  </section>;
}

function ApertureBlueprint({ aperture, corridor }: { aperture: LadleAperture; corridor: LadleCorridor }) {
  const [detail, setDetail] = useState(false);
  const extent = detail ? aperture.clear_bounds_m : aperture.wall_bounds_m, margin = detail ? 2 : 6;
  const minZ = extent.min[2] - margin, maxY = extent.max[1] + margin;
  const width = extent.max[2] - extent.min[2] + margin * 2, height = extent.max[1] - extent.min[1] + margin * 2;
  const solids = corridor.geometry.filter(row => aperture.geometry_ids.includes(row.id));
  return <div className="route-ladle-blueprint" data-ladle-aperture-id={aperture.id}>
    <h3>벽면 X = {aperture.wall_face_x_m} m · Z–Y 치수도</h3>
    <div className="route-step-controls"><button aria-pressed={!detail} onClick={() => setDetail(false)}>벽면 전체</button><button aria-pressed={detail} onClick={() => setDetail(true)}>개구부 상세</button></div>
    <svg viewBox={`${minZ} ${-maxY} ${width} ${height}`} role="img" aria-label={`래들 개구부 실제 설계 도면 ${aperture.hall_id}`} preserveAspectRatio="xMidYMid meet">
      <title>공유 솔리드의 Z–Y 투영 · 신규 개구부와 기존 롤러 개구부 보존 · 구조 승인 대기</title>
      {solids.map(row => <rect key={row.id} data-ladle-solid-id={row.id} x={row.position_m[2] - row.size_m[2] / 2} y={-row.position_m[1] - row.size_m[1] / 2} width={row.size_m[2]} height={row.size_m[1]} fill={row.role === 'wall' ? routePalette.structuralSteel : routePalette.cranePaint} />)}
      <rect x={aperture.clear_bounds_m.min[2]} y={-aperture.clear_bounds_m.max[1]} width={aperture.clear_bounds_m.max[2] - aperture.clear_bounds_m.min[2]} height={aperture.clear_bounds_m.max[1] - aperture.clear_bounds_m.min[1]} fill="none" stroke={routePalette.selectionAmber} strokeWidth={detail ? .05 : .15} />
      {aperture.existing_openings.map(row => <rect key={row.id} x={row.bounds_m.min[2]} y={-row.bounds_m.max[1]} width={row.width_m} height={row.height_m} fill="none" stroke={routePalette.routeTeal} strokeWidth={.15} strokeDasharray=".8 .5" />)}
    </svg>
    <p>황갈색: 새 문틀·개구부 · 청록 점선: 기존 롤러 개구부 · 솔리드 {solids.length}개</p>
    <dl><dt>새 개구부 폭 / 높이</dt><dd>{metres(aperture.clear_bounds_m.max[2] - aperture.clear_bounds_m.min[2])} / {metres(aperture.clear_bounds_m.max[1] - aperture.clear_bounds_m.min[1])}</dd><dt>원본 프로파일 여유</dt><dd>{metres(aperture.source_clearance_m)}</dd><dt>구조·기초 승인</dt><dd>대기 · {aperture.structural_admission}</dd></dl>
  </div>;
}
