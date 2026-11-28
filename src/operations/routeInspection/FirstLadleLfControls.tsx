import type { FirstLadleLfController } from './useFirstLadleLf';
import { memo } from 'react';
import { FIRST_LADLE_LF_DURATION_S, sampleFirstLadleLf } from './firstLadleLfState';
import type { LfTundishSnapshot } from './lfTundishViewport';
import { lfTundishPresentation } from './lfTundishPresentation';
import { castMoldPresentation } from './castMoldPresentation';

export const firstLadleLfLabels = { 'waiting-receipt': 'BOF 전량 수신·LF 원본 지지 확인 대기', ready: '동일 첫 래들 이송 요청 대기', engage: '포크 상승 · 기존 바닥 접촉', lift: '같은 래들 20mm 들기', travel: '52.2m 경로 · 낮은 지지 이송', raise_for_dock: 'LF 앞 정지 · 도킹 높이 상승', approach: '원본 LF 신규 받침 위 접근', seat: '같은 래들 안착 · 지지 인계', release: '빈 포크 10mm 해제 · 접촉 확인', received: '같은 첫 래들 LF-A 신규 받침 안착' } as const;
export const FirstLadleLfControls = memo(function FirstLadleLfControls({ player, tundish }: { readonly player: FirstLadleLfController; readonly tundish?: LfTundishSnapshot }) {
  const strand = tundish?.castMold?.castStrand?.state;
  const { state, ready } = player, frame = sampleFirstLadleLf(state), mold = tundish?.castMold ? castMoldPresentation(tundish.castMold.state, strand) : null, transfer = tundish ? lfTundishPresentation(tundish.state, tundish.castMold?.state, strand).frame : null, delegated = transfer?.owned, finished = state.status === 'finished', q = delegated ? { bof: 0, transit: (transfer.volumes.air + (mold?.frame.owned ? mold.frame.volumes.nozzle : 0)) / 8e-6, ladle: transfer.volumes.ladle / 8e-6, lf: transfer.volumes.lf / 8e-6 } : frame.owned ? frame.quantities : { bof: 0, transit: 0, ladle: 0, lf: 0 };
  const canStart = ready && player.view !== 'source' && (player.focused || state.stage === 'ready') && state.status !== 'running' && state.status !== 'verifying' && !finished;
  return <section className="route-trace-controls" data-testid="first-ladle-lf-controls" aria-label="같은 첫 래들 LF-A 이송">
    <h3>{delegated && '선행 이력 · '}같은 첫 래들 → 원본 LF-A</h3>
    <p>BOF에서 받은 기존 래들과 같은 8mL 용강이 함께 움직입니다. 신규 운반차·포크·레일과 LF 받침을 사용하며 원본 LF의 cradle·전극·외형은 보존합니다.</p>
    <div role="group" aria-label="첫 래들 LF 이송 제어">
      <button data-testid="first-ladle-lf-start" disabled={!canStart} onClick={player.start}>{state.stage === 'ready' ? '같은 첫 래들 LF 이송 요청' : '첫 래들 LF 이송 이어서'}</button>
      <button data-testid="first-ladle-lf-step" disabled={!canStart} onClick={player.step}>다음 접점 단계까지</button>
      <button data-testid="first-ladle-lf-pause" disabled={state.status !== 'running'} onClick={player.pause}>첫 래들 이송 멈춤</button>
      <label>첫 래들 보기 <select data-testid="first-ladle-lf-view" value={player.view} onChange={event => { const next = event.target.value; if (next === 'follow' || next === 'route' || next === 'pickup' || next === 'dock' || next === 'source') player.selectView(next); }}><option value="follow">같은 래들·운반 기구 따라보기</option><option value="route">BOF → LF 52.2m 전체 경로</option><option value="pickup">BOF 고정 받침·포크 접점</option><option value="dock">원본 LF cradle·신규 받침 접점</option><option value="source">원본 LF-A 전체 비교 · 자동 멈춤</option></select></label>
    </div>
    <output data-testid="first-ladle-lf-status" data-first-ladle-lf-stage={state.stage} data-first-ladle-lf-status={state.status} data-first-ladle-lf-epoch={state.epoch} data-first-ladle-lf-elapsed-s={state.elapsed_s} data-first-ladle-lf-handoff={frame.handoff}>
      {state.status === 'paused' ? '일시정지 · ' : ''}{delegated && state.stage === 'received' ? mold?.frame.owned ? '첫 래들 LF-A 안착 이력 · 중공 SEN·몰드 인계에 연동' : '첫 래들 LF-A 안착 이력 · 후속 턴디시 인계에 연동' : firstLadleLfLabels[state.stage]} · {state.elapsed_s.toFixed(2)} / {FIRST_LADLE_LF_DURATION_S.toFixed(1)}초
    </output>
    <output data-testid="first-ladle-lf-quantities" data-first-ladle-lf-quantities={JSON.stringify(q)}>{mold?.frame.owned ? mold.quantities : <>현재 같은 래들 이송 {(q.ladle * 8).toFixed(2)}mL · LF-A 같은 래들 {(q.lf * 8).toFixed(2)}mL{delegated && <> · 낙하 {(transfer.volumes.air * 1e6).toFixed(2)}mL · 원본 턴디시 {(transfer.volumes.tundish * 1e6).toFixed(2)}mL</>} · LIQUID_STEEL</>}</output>
    <p data-testid="first-ladle-lf-handoff">{delegated ? 'LF-A 안착은 선행 수신 이력입니다. 같은 용강의 현재 보유량은 후속 운반·턴디시 수신에 연동합니다.' : finished ? '동일 8mL 용강 · 첫 래들 LF-A 신규 받침 안착 확인. 아래 LF 현장 정련 표현을 별도로 재생합니다.' : 'LF-A 안착 미완료(PENDING). BOF 첫 래들 수신과 LF 도착은 별도 단계입니다.'} 원본 위상 경로·산업 정격 승인은 미확인이고 실제 ERP 거래는 없습니다.</p>
    <p>{FIRST_LADLE_LF_DURATION_S.toFixed(1)}초는 신규 설계의 로컬 재생시간입니다. 원본 비교·탭 숨김은 자동 멈춤이며 이어서는 명시 요청합니다. 다시 시작하려면 BOF 로컬 재생 또는 상류를 초기화합니다.</p>
    {!ready && !player.error && <p role="status">BOF 전량 수신·게이트 잔류 소거와 원본 LF 실제 삼각형·지지 검사를 마치면 요청할 수 있습니다.</p>}
    {player.error && <p role="alert" data-testid="first-ladle-lf-error">{player.error}</p>}
    <details><summary>같은 래들 계보·LF 로컬 영수증</summary><output data-testid="first-ladle-lf-receipt" data-first-ladle-lf-receipt={JSON.stringify({ receipt: player.receipt, epoch: state.epoch, current_owner: mold?.frame.owned ? mold.owner : delegated ? 'lf_tundish' : frame.owned ? 'first_ladle_lf' : 'bof_process', receipt_is_history: Boolean(delegated), volumes_m3: mold?.frame.owned ? mold.frame.volumes : transfer?.volumes ?? null, lf_physical_handoff: frame.handoff, authority: 'local_design', live_execution: false })}>같은 20mm 원료 {player.receipt?.upstream.binding.sample_uuid ?? '대기'} · 같은 첫 래들 pool {player.receipt?.pool.mesh_uuid ?? '대기'} · 원본 LF-A {player.receipt?.native_lf_sha256 ?? '검증 대기'}</output></details>
  </section>;
});
