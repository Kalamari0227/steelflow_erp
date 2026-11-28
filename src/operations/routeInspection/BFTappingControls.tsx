import { BF_TAPPING_TIMING, sampleBFTapping } from './bfTappingState';
import type { BFTappingState, BFTappingView } from './bfTappingState';
import type { BFTappingBinding } from './useBFTapping';

const phaseLabels = { landed: '같은 원료 착지 · 빈 수신기', melting: '같은 ORE를 용탕으로 전환', received: 'BF 누적 수취 100% · 공급게이트 닫힘', 'residual-drain': '잔류 유로 배출', tapping: '출선 · 열린 수신기로 이동', 'closed-drain': '공급게이트 닫힘 · 이미 나온 용탕 배출', 'held-closed': '공급게이트 닫힘 · 노내 용탕 보류' };
export function BFTappingViewportControls({ state, view, ready, onStart, onPause, onReset, onTap, onView, history = false }: {
  state: BFTappingState; view: BFTappingView; ready: boolean; onStart: () => void; onPause: () => void; onReset: () => void; onTap: () => void; onView: (view: BFTappingView) => void;
  readonly history?: boolean;
}) {
  const frame = sampleBFTapping(state);
  return <div className="route-viewport-controls" role="group" aria-label="장면 옆 신규 출선 조작" data-testid="bf-tapping-viewport-controls">
    <button data-testid="bf-tapping-viewport-play" disabled={!ready || state.status === 'finished'} onClick={state.status === 'running' ? onPause : onStart}>{state.status === 'running' ? '출선 멈춤' : state.status === 'paused' ? '출선 이어서' : '용해 시작'}</button>
    <button data-testid="bf-tapping-viewport-tap" disabled={!ready || state.status !== 'running' || state.time_s < BF_TAPPING_TIMING.melt_end_s || frame.released >= 1} onClick={onTap}>{state.tapOpen ? '공급 닫기' : '공급 열기'}</button>
    <button data-testid="bf-tapping-viewport-reset" disabled={state.status === 'ready'} onClick={onReset}>시료 초기화</button>
    <label>보기 <select aria-label="장면 옆 출선 보기" value={view} onChange={event => {
      const next = event.target.value;
      if (next === 'overview' || next === 'section' || next === 'material' || next === 'source') onView(next);
    }}><option value="overview">신규 유로 전체</option><option value="section">노내·출구 단면</option><option value="material">재료 추적 · 낙하·수신 보기</option><option value="source">원본 설비 검사</option></select></label>
    <span>{history && '선행 출선 이력 · '}{phaseLabels[frame.phase]} · BF 누적 수취 {(frame.quantities.received * 100).toFixed(1)}%</span>
  </div>;
}
export function BFTappingControls({ state, view, ready, upstreamFinished, error, binding, onStart, onPause, onReset, onTap, onView, history = false }: {
  state: BFTappingState; view: BFTappingView; ready: boolean; upstreamFinished: boolean; error: string; binding: BFTappingBinding | null;
  onStart: () => void; onPause: () => void; onReset: () => void; onTap: () => void; onView: (view: BFTappingView) => void;
  readonly history?: boolean;
}) {
  const frame = sampleBFTapping(state), q = frame.quantities;
  return <section className="route-trace-controls" data-testid="bf-tapping-controls" aria-label="신규 고로 용해·출선 설계">
    <h3>{history && '선행 이력 · '}같은 20mm 원료 → 용탕 → 열린 수신기</h3>
    <p>신규 설계 시뮬레이션입니다. 원본 BF와 구분한 내화 유로·밸브·열린 소형 토페도 수신기로 같은 시료의 추적량을 옮깁니다. 실제 ERP 실행·재고 거래는 발생하지 않습니다.</p>
    <div role="group" aria-label="신규 출선 재생 제어">
      <button data-testid="bf-tapping-start" disabled={!ready || state.status === 'running' || state.status === 'finished'} onClick={onStart}>{state.status === 'paused' ? '용해·출선 이어서' : '같은 원료 용해 시작'}</button>
      <button data-testid="bf-tapping-tap-toggle" aria-pressed={state.tapOpen} disabled={!ready || state.status === 'ready' || state.status === 'paused' || state.status === 'finished' || state.time_s < BF_TAPPING_TIMING.melt_end_s || frame.released >= 1} onClick={onTap}>{state.tapOpen ? '설계 공급게이트 다시 닫기' : '설계 공급게이트 열기'}</button>
      <button data-testid="bf-tapping-pause" disabled={state.status !== 'running'} onClick={onPause}>용해·출선 일시정지</button>
      <button data-testid="bf-tapping-reset" disabled={state.status === 'ready'} onClick={onReset}>동일 BF 착지 시료로 초기화</button>
    </div>
    <div role="group" aria-label="출선 설계 카메라">
      {(['overview', 'section', 'material', 'source'] as const).map(value => <button key={value} data-testid={`bf-tapping-view-${value}`} aria-pressed={view === value} disabled={!upstreamFinished} onClick={() => onView(value)}>{value === 'overview' ? '신규 유로 전체' : value === 'section' ? '노내·출구 단면' : value === 'material' ? '재료 추적 · 낙하·수신 보기' : '원본 설비 검사'}</button>)}
    </div>
    <output data-testid="bf-tapping-status" aria-label="신규 출선 상태" data-bf-tapping-status={state.status} data-bf-tapping-phase={frame.phase} data-bf-tapping-time-s={state.time_s} data-bf-tapping-tap={state.tapOpen ? 'open' : 'closed'} data-bf-tapping-epoch={state.epoch}>
      <strong>{state.status === 'paused' ? '일시정지 · ' : ''}{phaseLabels[frame.phase]}</strong> · 설계 시각 {state.time_s.toFixed(2)}초
    </output>
    <output data-testid="bf-tapping-quantities" aria-label="보존 추적량" data-quantity-context={history ? 'history' : 'current'} data-bf-tapping-quantities={JSON.stringify(q)}>
      {history && '선행 출선 이력: '}고체 {(q.solid * 100).toFixed(2)}% · 노내 용탕 {(q.molten * 100).toFixed(2)}% · 유로 {(q.runner * 100).toFixed(2)}% · 낙하 {(q.falling * 100).toFixed(2)}% · BF 누적 수취 {(q.received * 100).toFixed(2)}% · BF 구간 합계 {Object.values(q).reduce((sum, value) => sum + value, 0).toFixed(6)}
    </output>
    <p>추적량 1 = 동일 원료 한 개입니다. 전체 물질 표시 부피는 원본 8 cm³이며, 질량·밀도·산업 수율·인증 용량을 뜻하지 않습니다. BF 누적 수취는 이력이므로 출발 뒤에도 유지합니다. {history ? '현재 같은 용강의 보유량은 후속 래들·LF·턴디시 인계 분포에서 확인합니다.' : '현재 차·낙하 중·BOF 재고는 이송 조작의 분포에서 확인합니다.'}</p>
    <p>공급게이트는 노내 포켓에서 새 유출을 제어합니다. 바깥 관통 출구는 열린 상태이며, 공급게이트를 닫아도 이미 유로에 나온 용탕은 수신기로 배출됩니다.</p>
    <p>원료와 유로는 대상 앞 4cm·뒤 8cm의 광학 단면으로 따라봅니다. 수신 중에는 출구·낙하·열린 입구·웅덩이를 함께 보고, 유동이 모두 배출된 뒤 실물 웅덩이를 근접 표시합니다. 노내 보기도 관찰용 시각 단면이며, 외부 출선구는 실제로 절삭한 통로입니다. 원본 보기에서는 전체 원형을 복원합니다.</p>
    {view === 'section' && <p>노내 관찰용 카메라 단면입니다. 외부 출구의 실제 절삭 기하는 ‘신규 유로 전체’에서 함께 확인할 수 있습니다.</p>}
    {frame.phase === 'held-closed' && <p role="status">용해가 끝났습니다. 닫힌 공급게이트가 보류 중이며 ‘설계 공급게이트 열기’로 출선을 시작합니다.</p>}
    {!upstreamFinished ? <p>먼저 같은 원료의 BF 노저 착지를 완료해 주세요.</p> : !ready && <p role="status">원본 BF·후속 자료·동일 착지 시료와 신규 기하를 확인하는 중입니다.</p>}
    {error && <p role="alert">{error}</p>}
    <details data-testid="bf-tapping-lineage"><summary>원료 계보와 설계 수신 기록</summary>
      <p>ORE → HOT_METAL은 승인된 설계 변환입니다. 원본 공정 정의는 출처이며 열역학 검증이나 실시간 실행 증명이 아닙니다. 수신은 이 화면의 설계 수신기까지입니다.</p>
      <output data-testid="bf-tapping-receipt" style={{ overflowWrap: 'anywhere' }} data-bf-tapping-receipt={JSON.stringify({ authority: 'local_design', live_execution: false, epoch: state.epoch, binding, form: frame.conversion === 1 ? 'HOT_METAL' : 'ORE', quantities: q })}>
        원본 시료 UUID {binding?.sample_uuid ?? '대기'} · 원래 부모 {binding?.parent_uuid ?? '대기'} · 동일 시료 {binding?.sample_id ?? '대기'} · {frame.conversion === 1 ? 'HOT_METAL' : frame.conversion > 0 ? 'ORE + HOT_METAL' : 'ORE'} · BF 누적 수취량 {q.received.toFixed(6)}
      </output>
    </details>
  </section>;
}
