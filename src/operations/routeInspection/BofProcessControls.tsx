import type { BofProcessController } from './useBofProcess';
import { bofProcessGateCommandsReady, sampleBofProcess, sampleBofProcessGate } from './bofProcessState';
import type { FirstLadleLfSnapshot } from './firstLadleLfViewport';
import { sampleFirstLadleLf } from './firstLadleLfState';
import { lfTundishPresentation } from './lfTundishPresentation';

export const bofProcessLabels = { 'waiting-receipt': '동일 BOF 시료·빈 차 복귀 대기', ready: 'BOF 공정 시작 준비', processing: '용선 → 용강 공정 표시', processed: '용강 변환 완료 · 배출 허가 대기', discharging: '신규 저부 게이트 배출', draining: '이미 배출된 잔류 용강 이동', received: '첫 신규 래들 수신 완료' } as const;
export function BofProcessControls({ player, firstLadleLf }: { readonly player: BofProcessController; readonly firstLadleLf?: FirstLadleLfSnapshot }) {
  const { state, view, ready } = player, frame = sampleBofProcess(state), lfFrame = firstLadleLf ? sampleFirstLadleLf(firstLadleLf.state) : null;
  const transferPresentation = firstLadleLf?.refining?.tundish ? lfTundishPresentation(firstLadleLf.refining.tundish.state, firstLadleLf.refining.tundish.castMold?.state) : null, transfer = transferPresentation?.frame;
  const q = state.stage === 'waiting-receipt' ? { bof: 0, transit: 0, ladle: 0 } : { ...frame.quantities, ladle: lfFrame?.owned ? 0 : frame.quantities.ladle }, lfDone = lfFrame?.handoff === 'RECEIVED_LOCAL_DESIGN';
  const gateAllowed = ready && view !== 'source' && bofProcessGateCommandsReady(state) && frame.departed < 1, gate = sampleBofProcessGate(state);
  return <section className="route-trace-controls" data-testid="bof-process-controls" aria-label="BOF 이후 신규 저부배출 설계">
    <h3>{transfer?.owned && '선행 이력 · '}BOF 이후 신규 저부배출 설계 → 첫 래들 수신</h3>
    <p>원본 공정: 용선 HOT_METAL → 용강 LIQUID_STEEL. 같은 20mm 표본의 정규화 추적량 1 = 8mL입니다. 원본 6000ms에 대응하는 6초 합성 공정 표시이며 화학·열역학 계산은 아닙니다.</p>
    <p>직립 BOF의 파생 shell·lining에 낸 신규 8mm 저부 관통구·입구 게이트·첫 래들입니다. 수신 중에는 기존 고정 받침이 지지합니다. 원본 측면 출강구 재현이 아닙니다. 산소랜스는 원본 정지 자세입니다. 배출 8초·이동 1.2초는 신규 설계 재생시간입니다.</p>
    <div role="group" aria-label="BOF 후속 공정 제어">
      <button data-testid="bof-process-start" disabled={!ready || state.status === 'running' || state.status === 'finished' || state.stage === 'processed'} onClick={player.start}>{state.stage === 'ready' ? '같은 BOF 시료 변환 시작' : 'BOF 공정 이어서'}</button>
      <button data-testid="bof-process-pause" disabled={state.status !== 'running'} onClick={player.pause}>BOF 공정 멈춤</button>
      <button data-testid="bof-process-gate" disabled={!gateAllowed} aria-pressed={state.gateOpen} onClick={player.toggleGate}>{state.gateOpen ? 'BOF 입구 게이트 닫기' : 'BOF 입구 게이트 열기'}</button>
      <button data-testid="bof-process-reset" disabled={!ready || state.stage === 'ready'} onClick={player.reset}>BOF 로컬 재생 초기화</button>
      <label>BOF 보기 <select data-testid="bof-process-view" value={view} onChange={event => { const next = event.target.value; if (next === 'design' || next === 'outlet' || next === 'flow' || next === 'receiver' || next === 'source') player.selectView(next); }}><option value="design">신규 배출 설계 전체</option><option value="outlet">8mm 보어·게이트 광학 단면</option><option value="flow">낙하 유로 관찰 확대</option><option value="receiver">첫 래들 수신부</option><option value="source">원본 BOF 비교</option></select></label>
    </div>
    <p>보어 광학 단면과 낙하 유로 확대는 실제 시료 크기·양·경로를 유지한 관찰용 보기입니다.</p>
    <output data-testid="bof-process-status" data-bof-process-stage={state.stage} data-bof-process-status={state.status} data-bof-process-epoch={state.epoch} data-bof-process-form={frame.form} data-bof-process-clock={JSON.stringify({ process_s: state.process_s, flow_s: state.flow_s })}>
      {state.status === 'paused' ? '일시정지 · ' : ''}{bofProcessLabels[state.stage]} · {frame.form} · 공정 {state.process_s.toFixed(2)}초 · 배출/이동 {state.flow_s.toFixed(2)}초
    </output>
    <output data-testid="bof-process-gate-status" data-bof-gate-requested={String(gate.requested_open)} data-bof-gate-actual={String(gate.actual_open)} data-bof-gate-closing={String(gate.closing_clearance)}>{gate.closing_clearance ? '공급 중지 · 입구 잔류 통과 후 판 닫힘' : gate.actual_open ? '입구 판 열림' : '입구 판 닫힘'}</output>
    <output data-testid="bof-process-quantities" data-bof-process-inventory-owner={transferPresentation?.owner ?? (lfFrame?.owned ? 'first_ladle_lf' : 'bof_process')} data-bof-process-quantities={JSON.stringify(q)}>현재 BOF {(q.bof * 100).toFixed(2)}% · 보어/낙하 {(q.transit * 100).toFixed(2)}% · BOF 받침의 첫 래들 {(q.ladle * 100).toFixed(2)}%{transfer?.owned ? ' · 현재 보유량은 후속 용강 인계 장부에 연동합니다.' : lfFrame?.owned ? ' · 같은 8mL의 현재 소유권은 LF 이송 구간에 있습니다.' : ''}</output>
    <p data-testid="bof-process-lf-status">{transfer?.owned ? 'BOF 수신·LF 안착은 선행 이력이며 현재 같은 용강은 후속 LF·턴디시·중공 SEN·몰드 인계에서 관리합니다.' : lfDone ? '같은 첫 래들 LF-A 신규 받침 안착 확인. 아래 LF 현장 정련과 후속 턴디시 인계를 별도로 요청합니다.' : '다음 원본 공정 LF-A · 안착 미완료(PENDING). 첫 래들 수신은 LF 도착이 아닙니다.'} 질량·정격·산업 수율은 미확인이며 실제 ERP 실행·거래는 없습니다.</p>
    {!ready && <p role="status">같은 시료의 BF 출선·토페도 빈 차 복귀와 원본·실제 저부 기하를 확인해야 시작할 수 있습니다.</p>}
    {player.error && <p role="alert" data-testid="bof-process-error">{player.error}</p>}
    <details><summary>BOF 시료 계보·로컬 재생 수신 기록</summary><output data-testid="bof-process-receipt" style={{ overflowWrap: 'anywhere' }} data-bof-process-receipt={JSON.stringify({ authority: 'local_design', live_execution: false, receipt: player.receipt, epoch: state.epoch, form: frame.form, lf_physical_handoff: lfFrame?.handoff ?? 'PENDING' })}>동일 시료 {player.receipt?.binding.sample_uuid ?? '대기'} · 동일 BOF pool {player.receipt?.pool_uuid ?? '대기'} · 원래 부모 {player.receipt?.pool_parent_uuid ?? '대기'} · 초기화는 동일 수취 시료의 로컬 재생 복원입니다.</output></details>
  </section>;
}
