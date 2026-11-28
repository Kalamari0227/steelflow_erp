import type { OreHandoffRecord } from './oreHandoffRecord';

export type OreJourneyView = 'follow' | 'overview' | 'handoff' | 'bf-apparatus';
export const handoffCoordinates = (point: readonly number[]) => `[${point.map(value => value.toFixed(3)).join(', ')}]`;

export function OreHandoffInspection({ record, finished, view, onInspect, continued = false }: { readonly record: OreHandoffRecord; readonly finished: boolean; readonly view: OreJourneyView; readonly onInspect: () => void; readonly continued?: boolean }) {
  return <section className="ore-handoff-inspection" aria-label="CHARGE 이후 후속 인계 검사" data-ore-handoff-product={record.product_id} data-ore-handoff-transition={record.transition_id}>
    <h3>CHARGE 이후 · BF-A 원료 인계</h3>
    <p>선택 제품 {record.product_id} · {record.route_id} · {record.branch_id}<br />{record.transition_id}</p>
    <button data-ore-journey-view="handoff" disabled={!finished} aria-pressed={view === 'handoff'} aria-describedby="ore-handoff-scope" onClick={onInspect}>후속 인계 지점 보기</button>
    <p id="ore-handoff-scope" role="status">{continued ? '신규 투입 설계에서 원료가 이동했습니다. 후속 검사는 설계 장치를 숨기고 원본 설비와 접촉 소켓을 보여주며 원료 위치와 시각을 유지합니다.' : finished ? '원본 슈트에서 이송을 마쳤습니다. 후속 3D 검사에서 두 원본 설비와 접촉 지점을 확인할 수 있습니다.' : '연속 이송이 끝나면 후속 3D 검사를 열 수 있습니다. 같은 20mm 원료는 CHARGE 슈트까지만 이동합니다.'}</p>
    <dl>
      <dt>CHARGE 배출 소켓</dt><dd data-ore-handoff-anchor="charge" data-world-m={JSON.stringify(record.charge.world_m)}>{handoffCoordinates(record.charge.world_m)} m · exit / exit_contact</dd>
      <dt>BF 원료 입구 소켓</dt><dd data-ore-handoff-anchor="bf" data-world-m={JSON.stringify(record.bf.world_m)}>{handoffCoordinates(record.bf.world_m)} m · entry / entry_contact</dd>
    </dl>
    <p>위 좌표는 원본 GLB의 노드·회전·접촉 오프셋과 설비 배치를 합성한 월드 좌표(X, Y 높이, Z)입니다. 슈트 위 샘플의 정지 위치와 배출 소켓은 서로 다릅니다.</p>
    <p>원본 슈트는 수평이며 슈트를 밀어 보내는 구동·연결 운반 설비가 없습니다. 진행 방향 0.38m 뒤에는 30mm 돌출 접촉판도 있습니다. BF 입구는 약 58m 떨어져 7.98m 높습니다. 기존 연속 여정은 슈트에서 끝나며, 별도의 ‘신규 장치로 고로 투입’으로 조건부 설계를 실행할 수 있습니다.</p>
    <p>후속 경로는 {record.draft_length_m}m 초안 롤러입니다. 작업·운반 소켓 간 물리 연결과 원료 지지가 미검증 상태이며 소재 반입은 {record.material_admission}입니다. 그래프 표식은 물리 소켓이나 실제 이동을 뜻하지 않습니다.</p>
    <details><summary>그래프 표식·원본 자산 식별</summary>
      <ul>{record.graph_markers.map(row => <li key={row.id}>{row.id} · {handoffCoordinates(row.position_m)} m (그래프)</li>)}</ul>
      <p>{record.source_ids.join(' · ')}</p>
      {[record.charge, record.bf].map(row => <p key={row.owner_id}>{row.asset_id}<br />{row.path}<br />SHA-256 {row.sha256} · 원본 크기 1:1</p>)}
    </details>
  </section>;
}
