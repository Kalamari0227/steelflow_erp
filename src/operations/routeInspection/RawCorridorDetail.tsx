import { rawCorridor } from './routeGeometry';
import type { GeometryPath } from './routeGeometry';
import type { RouteTopology } from './routeTopology';

export function RawCorridorDetail({ data, paths, onLoadingPreview, onJourneyPreview }: { data: RouteTopology; paths: readonly GeometryPath[]; onLoadingPreview?: () => void; onJourneyPreview?: () => void }) {
  const sourceIds = new Set(paths.flatMap(path => path.edges.flatMap(edge => edge.source_edge_id ?? [])));
  const raw = rawCorridor(data);
  if (!raw || !sourceIds.size) return null;
  const runs = raw.runs.filter(row => sourceIds.has(row.edge_id));
  return <section aria-label="원료 물리 덱 분리 경로"><h3>원료 컨베이어 · 분리된 실제 설계 덱</h3>
    <p>각 덱 끝에서 커서가 멈춥니다. 모서리의 이송·낙차 인계가 미확인이므로 다음 부분 경로를 직접 선택하고 다시 시작하세요. 명목 참조 중심선과 실제 물리 덱 좌표는 구분합니다. 참조선은 이동 경로가 아닙니다.</p>
    <ol>{runs.map(row => <li key={row.id} data-raw-deck-id={row.id}><strong>{row.deck_length_m} m · 덱 높이 {row.deck_top_m} m</strong><small>시작 [{row.deck_start_m.map(v => v.toFixed(3)).join(', ')}] → 끝 [{row.deck_end_m.map(v => v.toFixed(3)).join(', ')}] m</small><small>원본 위상 간선: {row.edge_id} · 물리 덱은 별도 검사 경로</small></li>)}</ol>
    {onLoadingPreview && runs.some(run => run.id === raw.runs[0]?.id) && <button data-ore-loader-entry="first-belt" onClick={onLoadingPreview}>야적장 → 첫 벨트 투입 검사</button>}
    {onJourneyPreview && <button data-ore-journey-entry="ore" onClick={onJourneyPreview}>같은 원료로 CHARGE까지 연속 보기</button>}
    <details><summary>모서리·소재 인계 확인 대기 {raw.transitions.length}곳</summary><ul>{raw.transitions.map(row => <li key={row.id}><strong>{row.gap_distance_m === null ? '소재 적재·장입 인계 미확인' : `실제 인계 공백 ${row.gap_distance_m.toFixed(3)} m`}</strong>{row.incoming_deck_end_m && row.outgoing_deck_start_m && <small>[{row.incoming_deck_end_m.join(', ')}] → [{row.outgoing_deck_start_m.join(', ')}] m</small>}<p>{row.reason}</p><small>{row.id} · {row.status}</small></li>)}</ul></details>
  </section>;
}
