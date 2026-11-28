import { useEffect, useMemo, useState } from 'react';
import { RouteViewport } from './RouteViewport';
import { ChargeTransferControls } from './ChargeTransferControls';
import type { TransferPlaybackSnapshot } from './ChargeTransferControls';
import { loadTransferArtifact } from './chargeTransferArtifact';
import { TransferSourceError } from './chargeTransferSource';
import { parseChargeTransferDesign, transferMechanismMotion } from './chargeTransferDesign';
import type { ChargeTransferDesign } from './chargeTransferDesign';
import type { TransferSceneInput, TransferView } from './chargeTransferScene';
import type { FactoryRoute, InspectionView, RouteTopology, RouteTransition } from './routeTopology';

type Receipt = { design: ChargeTransferDesign; sha256: string; baselineSha256: string };
const names = { terminal: '마지막 덱 → 원본 장입기', corner0: '북측 첫 모서리 · 12 → 14 m', corner1: '북측 둘째 모서리 · 14 → 12 m' };

export function ChargeTransferPreview({ data, route, leg, view, onSelectStage }: { data: RouteTopology; route: FactoryRoute; leg?: RouteTransition; view: InspectionView; onSelectStage: (id: string) => void }) {
  const [receipt, setReceipt] = useState<Receipt | null>(null), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  const [mechanismId, setMechanismId] = useState('terminal'), [focus, setFocus] = useState<TransferView>('mechanism'), [localScope, setLocalScope] = useState<InspectionView | null>(null);
  const [snapshot, setSnapshot] = useState<TransferPlaybackSnapshot | null>(null);
  useEffect(() => {
    let active = true;
    setError(''); setReceipt(null); setSnapshot(null);
    void loadTransferArtifact().then(artifact => {
      const design = parseChargeTransferDesign(artifact, data);
      if (active) setReceipt({ design, sha256: artifact.sha256, baselineSha256: artifact.baselineSha256 });
    }).catch((reason: unknown) => { if (active) setError(reason instanceof TransferSourceError ? reason.message : '신규 이송 설계 자료를 읽지 못했습니다. 연결과 원본 파일을 확인한 뒤 다시 읽어 주세요.'); });
    return () => { active = false; };
  }, [data, attempt]);
  useEffect(() => { setLocalScope(null); }, [view]);
  const occurrence = receipt?.design.occurrences.find(row => row.id === leg?.id && row.product_id === route.product_id && row.branch_id === leg.branch_id);
  const mechanism = receipt?.design.mechanisms.find(row => row.id === mechanismId);
  const motion = useMemo(() => receipt && mechanism ? transferMechanismMotion(receipt.design, mechanism) : null, [receipt, mechanism]);
  const selectionKey = `${receipt?.sha256 ?? ''}|${route.id}|${leg?.id ?? ''}|${mechanismId}`;
  const transfer = useMemo<TransferSceneInput | undefined>(() => receipt && mechanism && motion && occurrence ? { design: receipt.design, mechanism, motion, sha256: receipt.sha256, qualified: true, focus } : undefined, [receipt, mechanism, motion, occurrence, focus]);
  const chooseFocus = (value: TransferView) => { setFocus(value); setLocalScope('focus'); };
  return <section className="route-transfer-preview" aria-label="원료 이송 설계 표본" data-transfer-source-sha256={receipt?.sha256}>
    <h2>원료 이송 설계 표본</h2>
    <p>신규 설계 기구와 작은 원료 표본의 기하 검토입니다. 원래 없던 두 모서리 인계와 장입기 우회 설계를 별도로 표시합니다. 구조·구동·하중 정격·처리량·산업 운전 승인은 대기 중입니다.</p>
    {error ? <div role="alert"><p>{error}</p><p>표본 재생을 중단했습니다. 기존 공장·원본 누락 구간 검사는 아래에서 계속 사용할 수 있습니다.</p><button onClick={() => setAttempt(value => value + 1)}>이송 설계 자료 다시 읽기</button></div> : !receipt ? <p role="status">현재 기준 원본과 신규 기구 자료를 대조하는 중입니다.</p> : !occurrence ? <p role="alert">이 선택은 원본 13개 제품·26개 공정/해상 원료 연결에 포함되지 않습니다. 설계 표본을 재생하지 않습니다.</p> : <>
      <label>설계 기구 <select aria-label="원료 이송 설계 기구" value={mechanismId} onChange={event => { setSnapshot(null); setMechanismId(event.target.value); setFocus('mechanism'); setLocalScope('focus'); }}>{(['terminal', 'corner0', 'corner1'] as const).map(id => <option key={id} value={id}>{names[id]}</option>)}</select></label>
      <div className="route-view-buttons" role="group" aria-label="원료 이송 설계 시점">
        <button data-transfer-view="mechanism" onClick={() => chooseFocus('mechanism')}>기구 전체 보기</button>
        <button data-transfer-view="sample" onClick={() => chooseFocus('sample')}>표본 따라보기</button>
        <button data-transfer-view="hopper" onClick={() => chooseFocus('hopper')}>원본 장입기 확대</button>
        <button data-transfer-view="factory" onClick={() => setLocalScope('factory')}>공장 맥락 보기</button>
      </div>
      <p>공유 원본의 실제 덱·도로·철도·인접 설비와 함께 표시합니다. 파란 경로는 제출된 신규 기구의 조건부 검증 표본 경로입니다. 원래 누락된 구간을 운영 경로로 연결하지 않습니다.</p>
    </>}
    <RouteViewport data={data} route={route} leg={leg} edgeId="" eastLegId="" traceCursor={null} view={localScope ?? view} onSelectStage={onSelectStage} transfer={transfer} transferSample={snapshot?.selectionKey === selectionKey ? snapshot : null} />
    {transfer && motion && <ChargeTransferControls selectionKey={selectionKey} plan={motion} onSample={setSnapshot} />}
    {receipt && <details className="route-provenance"><summary>신규 설계 출처·조건부 검증 범위</summary>
      <p>기하 검증 조건부 통과 · 원본 직접 연결 거부 유지 · 운영 승인 0 · 발행 0. 대표 표본 질량·새 기구 허용 하중·처리량은 미정입니다. 표본 시간은 기구 설계 예시이며 실제 처리 주기가 아닙니다.</p>
      <p>닫힘은 원본 0초 신호에 따라 새 분할 바닥 운반대에서 투입 전 대기합니다. 원본 게이트 자체의 막힘 근거는 별도입니다. 열림은 원본 1.5초 자세를 유지하고 같은 표본이 원본 슈트 표면에 도착합니다.</p>
      <p>북측 벽은 원본 홀 경계와 제출된 벽 두께·개구부를 이용한 재구성입니다. 프레임과 개구부의 구조 승인은 대기 중입니다. 원본의 두 모서리 누락과 마지막 직결 약 110 m 누락은 기존 검사에 그대로 남습니다.</p>
      <dl><dt>설계 파일</dt><dd>shared/miniature-charge-bypass.json</dd><dt>설계 SHA-256</dt><dd>{receipt.sha256}</dd><dt>기준 경로 SHA-256</dt><dd>{receipt.baselineSha256}</dd><dt>원본 연결</dt><dd>{receipt.design.source_connection_ids.length}제품 · {receipt.design.occurrences.length}공정/해상 연결</dd><dt>선택 원본 연결 ID</dt><dd>{occurrence?.source_connection_id ?? '적용 범위 밖'}</dd><dt>제출된 기구 부품</dt><dd>{receipt.design.geometry.length}개 · 원본 CHARGE GLB 별도</dd></dl>
      <ul>{receipt.design.sources.map(row => <li key={row.path}>{row.path}<small>{row.sha256}</small></li>)}</ul>
      {!!receipt.design.historical_sources?.length && <details><summary>기존 컨베이어의 과거 원본 근거</summary><p>기준 원료 덱이 이미 참조하던 실제 과거 자산입니다. 신규 기구·현재 작업 트리 자산과 구분하며, 이 화면에서 복사하거나 새로 발행하지 않습니다.</p><ul>{receipt.design.historical_sources.map(row => <li key={row.source_path}>{row.source_path}<small>원본 위치: {row.resolved_path}</small><small>SHA-256: {row.sha256}</small></li>)}</ul></details>}
    </details>}
  </section>;
}
