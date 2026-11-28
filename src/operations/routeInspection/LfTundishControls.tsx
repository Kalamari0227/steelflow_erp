import { memo } from 'react';
import type { LfTundishController } from './useLfTundish';
import { LF_TUNDISH_DURATION_S } from './lfTundishState';
import { lfTundishPresentation } from './lfTundishPresentation';
import type { CastMoldSnapshot } from './castMoldViewport';
import { sampleCastMold } from './castMoldState';
import { castMoldPresentation } from './castMoldPresentation';
export { lfTundishLabels } from './lfTundishPresentation';

export const LfTundishControls = memo(function LfTundishControls({ player, castMold }: { readonly player: LfTundishController; readonly castMold?: CastMoldSnapshot }) {
  const { state, ready } = player, presentation = lfTundishPresentation(state, castMold?.state, castMold?.castStrand?.state), frame = presentation.frame, done = state.status === 'finished', q = frame.volumes, delegated = castMold && sampleCastMold(castMold.state).owned;
  const canStart = ready && player.view !== 'source' && (player.focused || state.stage === 'ready') && state.status !== 'running' && state.status !== 'verifying' && !done;
  return <section className="route-trace-controls" data-testid="lf-tundish-controls" aria-label="같은 정련 용강을 원본 턴디시로 운반·주입">
    <h3>{delegated && '선행 이력 · '}LF-A → 원본 CAST-SLAB 턴디시 · 같은 8mL</h3>
    <p>원본 래들·LF·열린 턴디시와 새 레일·호이스트·틸팅 요람을 연결합니다. 같은 용강은 약 88.21°에서 열린 입술에 도달한 뒤 벽 상면을 넘어 낙하합니다.</p>
    <div role="group" aria-label="LF 턴디시 신규 운반·주입 제어">
      <button data-testid="lf-tundish-start" disabled={!canStart} onClick={player.start}>{state.stage === 'ready' ? '같은 래들 추출·턴디시 주입 요청' : '턴디시 이송·주입 이어서'}</button>
      <button data-testid="lf-tundish-step" disabled={!canStart} onClick={player.step}>다음 운반·주입 단계까지</button>
      <button data-testid="lf-tundish-pause" disabled={state.status !== 'running'} onClick={player.pause}>턴디시 인계 멈춤</button>
      <button data-testid="lf-tundish-reset" disabled={!ready} onClick={player.reset}>같은 용강 LF 도킹부터 다시 보기</button>
      <label>턴디시 보기 <select data-testid="lf-tundish-view" value={player.view} onChange={event => { const next = event.target.value; if (next === 'follow' || next === 'route' || next === 'pickup' || next === 'pour' || next === 'receiver' || next === 'source') player.selectView(next); }}><option value="follow">같은 래들·연속 지지 따라보기</option><option value="route">새 상부 운반장치 전체</option><option value="pickup">LF 인출·호이스트 인계 접점</option><option value="pour">열린 입술·낙하·실제 바닥 수신</option><option value="receiver">원본 바닥의 8mL 액면 근접</option><option value="source">원본 CAST 전체 비교 · 자동 멈춤</option></select></label>
    </div>
    <output data-testid="lf-tundish-status" data-lf-tundish-stage={state.stage} data-lf-tundish-status={state.status} data-lf-tundish-epoch={state.epoch} data-lf-tundish-elapsed-s={state.elapsed_s}>{presentation.title} · {state.elapsed_s.toFixed(2)} / {LF_TUNDISH_DURATION_S}초</output>
    <output data-testid="lf-tundish-quantities" data-lf-tundish-quantities={JSON.stringify(q)}>{presentation.quantities}</output>
    <p data-testid="lf-tundish-handoff" data-lf-tundish-physical-handoff={frame.handoff}>{delegated ? '턴디시 전량 수신은 선행 이력이며 현재 같은 용강은 후속 중공 SEN·몰드 인계에 연동합니다.' : done ? '원본 턴디시의 실제 바닥 패치에 전량 수신 확인 · 같은 빈 래들 0mL · 낙하 잔류 0mL.' : '추출·운반·열린 입술 주입과 마지막 방울의 실제 바닥 도착을 확인한 뒤 전량 수신합니다.'} 신규 로컬 설계 수신이며 후속 연속 주조·산업 정격·ERP 처리는 포함하지 않습니다.</p>
    <p>수신 액면은 원본 바닥 0.1 × 0.1m 패치의 최대 깊이 0.8mm입니다. {LF_TUNDISH_DURATION_S}초는 새 장치의 재생시간입니다. 원본 비교·탭 숨김·다른 공정 보기는 자동 멈춤, 이어서는 직접 요청합니다. 다시 보기는 로컬 시료의 수신량을 되돌리고 같은 LF 시료에서 시작합니다.</p>
    {!ready && !player.error && <p role="status">현재 LF 도킹·정련 완료, 같은 래들 계보와 원본 턴디시의 열린 바닥 패치를 확인하면 요청할 수 있습니다.</p>}
    {player.error && <p role="alert" data-testid="lf-tundish-error">{player.error}</p>}
    <details><summary>같은 용강·원본 수신 계보</summary><output data-testid="lf-tundish-lineage" data-lf-tundish-lineage={JSON.stringify({ receipt: player.receipt, epoch: state.epoch, current_owner: presentation.owner, receipt_is_history: Boolean(delegated), downstream_volumes_m3: delegated ? castMoldPresentation(castMold.state, castMold.castStrand?.state).frame.volumes : null, source_sample_uuid: player.receipt?.refining.docking.upstream.binding.sample_uuid ?? null, pool_uuid: player.receipt?.pool_uuid ?? null, volumes_m3: q, physical_handoff: frame.handoff, authority: 'local_design', live_execution: false })}>같은 표본 {player.receipt?.refining.docking.upstream.binding.sample_uuid ?? '대기'} · 같은 pool {player.receipt?.pool_uuid ?? '대기'} · 실제 ERP 거래 없음</output></details>
  </section>;
});
