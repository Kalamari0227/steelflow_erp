import { sampleTorpedoBof } from './torpedoBofState';
import type { TorpedoBofController } from './useTorpedoBof';
import type { TorpedoBofDetail } from './torpedoBofCamera';

export const torpedoBofStageLabels = { 'waiting-load': 'BF 적재 대기', loaded: '동일 차 적재 완료', outbound: '적재 차 이동', docked: 'BOF 정렬·잠금 완료', transfer: '하부 배출·잔류 낙하', return: '같은 빈 차 복귀', returned: 'BF 원위치 · 빈 차 정지' } as const;
export function TorpedoBofControls({ player, receipt, detail, onDetail, history = false }: { readonly player: TorpedoBofController; readonly receipt: number; readonly detail: TorpedoBofDetail; readonly onDetail: (view: TorpedoBofDetail) => void; readonly history?: boolean }) {
  const { state, view, ready } = player, frame = sampleTorpedoBof(state, receipt), q = frame.quantities;
  const gateAllowed = ready && (state.stage === 'docked' || state.stage === 'transfer') && frame.departed < 1;
  const playAllowed = ready && (state.stage === 'loaded' || state.status === 'paused' && state.stage !== 'docked');
  return <section className="route-viewport-controls" data-testid="torpedo-bof-controls" aria-label="동일 토페도 대차 BOF 이송 조작">
    <strong>{history && '선행 이력 · '}BF-A → BOF-A → 같은 빈 차 복귀</strong>
    <div className="ore-journey-toolbar" role="group" aria-label="토페도 이송 제어">
      <button data-testid="torpedo-bof-depart" disabled={!playAllowed || state.status === 'running' || state.status === 'finished'} onClick={player.start}>{state.stage === 'loaded' ? '적재 대차 출발' : '이송 이어서'}</button>
      <button data-testid="torpedo-bof-pause" disabled={state.status !== 'running'} onClick={player.pause}>이송 멈춤</button>
      <button data-testid="torpedo-bof-gate" disabled={!gateAllowed} aria-pressed={state.gateOpen} onClick={player.toggleGate}>{state.gateOpen ? '하부 배출 닫기' : 'BOF 하부 배출 허용'}</button>
      <button data-testid="torpedo-bof-reset" disabled={!player.canReset || state.stage === 'loaded' || state.stage === 'waiting-load'} onClick={player.reset}>적재 완료로 되감기</button>
      <label>이송 보기 <select aria-label="토페도 이송 보기" data-testid="torpedo-bof-view" value={view} onChange={event => {
        const next = event.target.value;
        if (next === 'overview' || next === 'follow' || next === 'discharge' || next === 'source') player.selectView(next);
      }}><option value="overview">BF·BOF 전체</option><option value="follow">같은 대차 따라보기</option><option value="discharge">출구·입구·낙하·바닥 단면</option><option value="source">원본 설비 보기</option></select></label>
    </div>
    {view === 'discharge' && <div role="group" aria-label="실물 배출 근접 보기">
      {(['context', 'outlet', 'pool'] as const).map(value => <button key={value} data-testid={`torpedo-bof-detail-${value}`} aria-pressed={detail === value} onClick={() => onDetail(value)} disabled={value === 'pool' && q.bof === 0}>{value === 'context' ? '출구·입구·전체 낙하' : value === 'outlet' ? '8mm 배출구 근접' : '원본 BOF 바닥 근접'}</button>)}
    </div>}
    <output data-testid="torpedo-bof-status" data-torpedo-bof-stage={state.stage} data-torpedo-bof-status={state.status} data-torpedo-bof-motion={frame.phase} data-torpedo-bof-epoch={state.epoch} data-torpedo-bof-time-s={state.motion_s + state.transfer_s + state.return_s} data-torpedo-bof-position={JSON.stringify(frame.position.toArray())}>
      {state.status === 'paused' && '일시정지 · '}{torpedoBofStageLabels[state.stage]}{state.stage === 'outbound' && (frame.phase === 'lift' ? ' · 지지 승강' : frame.phase === 'platform-lock' ? ' · 대차 수평 잠금' : frame.phase === 'lift-release' ? ' · 상부 인계·승강부 철수' : frame.phase === 'side-slide' || frame.phase === 'dock-slide' ? ' · 레일 플랫폼 횡이동' : '')}
    </output>
    <output data-testid="torpedo-bof-quantities" data-quantity-context={history ? 'history' : 'current'} data-torpedo-bof-quantities={JSON.stringify(q)} data-torpedo-bof-cumulative={JSON.stringify({ R: receipt, D: frame.departed, A: frame.arrived })}>
      {history && '선행 이송·수신 이력: '}차 {(q.car * 100).toFixed(2)}% · 낙하 중 {(q.transfer * 100).toFixed(2)}% · {history ? '당시 BOF 수신' : 'BOF 내부'} {(q.bof * 100).toFixed(2)}% · BF 누적 수취 {(receipt * 100).toFixed(2)}%{history && ' · 현재 보유량은 LF → 원본 턴디시 인계에서 확인합니다.'}
    </output>
    <p>동일 8mL 시료 · 물리 축척 1:1. 레일 플랫폼·승강·횡이동·하부 배출은 신규 설계이며 BOF는 원본입니다. 설계 재생으로 ERP 거래는 만들지 않습니다.</p>
    {state.stage === 'docked' && <p role="status">지지·정렬 완료. ‘BOF 하부 배출 허용’을 누르면 실제 원본 입구를 거쳐 내부 바닥으로 내립니다.</p>}
    {view === 'discharge' && <p>{history ? '선행 이송 설비·원본 BOF 바닥 비교입니다. 같은 용강의 현재 분포는 LF → 턴디시 인계에 표시합니다.' : detail === 'pool' ? '실제 원본 BOF 내부 바닥의 같은 시료를 근접 관찰합니다.' : '배출 관찰용 광학 단면입니다. 앞쪽 차폐만 카메라에서 잘라 보며 실제 원본 개구와 물리 형상은 유지합니다.'}</p>}
    {state.stage === 'returned' && <p role="status">BOF가 같은 시료를 모두 받았습니다. 같은 빈 차가 BF 적재 위치로 돌아왔으며 자동 재적재하지 않습니다.</p>}
    {player.error && <p role="alert">{player.error}</p>}
  </section>;
}
