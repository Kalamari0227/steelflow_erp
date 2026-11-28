import { useState } from 'react';
import type { PostBFRecord } from './postBFRecord';

export function PostBFReplayDetails({ replay }: { readonly replay: PostBFRecord['replay'] }) {
  const [materialId, setMaterialId] = useState('');
  const unit = replay.units.find(row => row.material_id === materialId) ?? replay.units[0];
  if (!unit) return null;
  return <details className="route-provenance" data-post-bf-replay-authority={replay.authority}>
    <summary>격리 검증 원장 · 실제 기록된 물질 버전과 인수</summary>
    <p>별도 SQLite에서 원본 스케줄러를 실행하고 저장한 검증 기록입니다. 현재 서비스의 실행이나 화면 속 20mm 시료의 물리 이동을 나타내지 않습니다.</p>
    {replay.units.length > 1 && <label>검증 물질 <select aria-label="격리 검증 물질 선택" value={unit.material_id} onChange={event => setMaterialId(event.target.value)}>{replay.units.map(row => <option key={row.material_id} value={row.material_id}>{row.material_id}</option>)}</select></label>}
    <output className="ore-journey-status" aria-label="격리 검증 물질 버전" data-post-bf-replay-material={unit.material_id} data-post-bf-replay-transfer={unit.transfer_id}>
      {unit.material_id}<br />ORE {unit.input_version_id} → HOT_METAL {unit.hot_metal_version_id} → LIQUID_STEEL {unit.bof_output_version_id}<br />전송 {unit.transfer_id}<br />실제 격리 실행의 출발 대기 {unit.dispatch_wait_ms}ms · BOF 도착 후 공정 시작 대기 {unit.bof_wait_ms}ms
    </output>
    <div className="route-source-table"><table><caption>격리 원장의 실제 이벤트 순서 · 검사 재생 시각과 독립</caption><thead><tr><th scope="col">원장 시각 ms</th><th scope="col">이벤트</th><th scope="col">논리 위치</th><th scope="col">이벤트 ID</th></tr></thead><tbody>{unit.events.map(event => <tr key={event.id} data-post-bf-replay-event={event.event_type}><td>{event.at_ms}</td><td>{event.event_type}</td><td>{event.from_location_id ?? '공정'} → {event.to_location_id ?? '공정'}</td><td>{event.id}</td></tr>)}</tbody></table></div>
    <p>격리 실행 {replay.run_id}<br />검증 원본 {replay.evidence_path}<br />SHA-256 {replay.evidence_sha256}</p>
  </details>;
}
