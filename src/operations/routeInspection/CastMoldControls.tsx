import { memo } from 'react';
import type { CastMoldController } from './useCastMold';
import { CAST_MOLD_DURATION_S } from './castMoldState';
import { castMoldPresentation } from './castMoldPresentation';
import type { CastStrandSnapshot } from './castStrandViewport';
import { sampleCastStrand } from './castStrandState';

export const CastMoldControls = memo(function CastMoldControls({ player, castStrand }: { readonly player: CastMoldController; readonly castStrand?: CastStrandSnapshot }) {
  const { state, ready } = player, presentation = castMoldPresentation(state, castStrand?.state), done = state.status === 'finished', delegated = castStrand && sampleCastStrand(castStrand.state).owned;
  const canStart = ready && player.view !== 'source' && (player.focused || state.stage === 'ready') && state.status !== 'running' && state.status !== 'verifying' && !done;
  return <section className="route-trace-controls" data-testid="cast-mold-controls" aria-label="같은 용강 턴디시·중공 노즐·원본 몰드 수신">
    <h3>{delegated && '선행 수신 이력 · '}같은 8mL · 턴디시 → 신규 중공 SEN → 원본 몰드 내부</h3>
    <p>로컬 새 설계: 원본의 막힌 SEN을 이 모드에서만 중공 노즐로 대체합니다. 능동 가이드·스위퍼와 바닥 높이의 받침 선반이 같은 패치를 열린 끝까지 밀어 넣습니다. 자연 확산·상향 유동 표현이 아닙니다.</p>
    <div role="group" aria-label="턴디시 몰드 신규 인계 제어">
      <button data-testid="cast-mold-start" disabled={!canStart} onClick={player.start}>{state.stage === 'ready' ? '같은 용강 노즐·몰드 인계 요청' : '노즐·몰드 인계 이어서'}</button>
      <button data-testid="cast-mold-step" disabled={!canStart} onClick={player.step}>다음 압송·수신 단계까지</button>
      <button data-testid="cast-mold-pause" disabled={state.status !== 'running'} onClick={player.pause}>몰드 인계 멈춤</button>
      <button data-testid="cast-mold-reset" disabled={!ready} onClick={player.reset}>같은 8mL 턴디시 바닥부터 다시 보기</button>
      <label>몰드 인계 보기 <select data-testid="cast-mold-view" value={player.view} onChange={event => { const value = event.target.value; if (value === 'follow' || value === 'feed' || value === 'nozzle' || value === 'receiver' || value === 'section' || value === 'source') player.selectView(value); }}><option value="follow">신규 장치·전체 인계</option><option value="feed">원본 바닥·능동 스위퍼·열린 입구</option><option value="nozzle">중앙 bore·실제 유동 표시 단면</option><option value="receiver">원본 몰드 내부·8mL 실제 액면</option><option value="section">표시 단면 · 물리 기하 보존</option><option value="source">온전한 원본 SEN · 금색 별도 신규 설계 · 자동 멈춤</option></select></label>
    </div>
    <output data-testid="cast-mold-status" data-cast-mold-stage={state.stage} data-cast-mold-status={state.status} data-cast-mold-epoch={state.epoch} data-cast-mold-elapsed-s={state.elapsed_s}>{presentation.title} · {state.elapsed_s.toFixed(2)} / {CAST_MOLD_DURATION_S}초</output>
    <output data-testid="cast-mold-quantities" data-cast-mold-quantities={JSON.stringify(presentation.frame.volumes)}>{presentation.quantities}</output>
    <p data-testid="cast-mold-handoff" data-cast-mold-physical-handoff={presentation.frame.handoff}>{delegated ? '몰드 전량 수신은 선행 이력입니다. 현재 같은 시편의 고화·첫 원본 롤 지지 인출은 후속 제어와 단일 소유권 장부에 연동합니다.' : done ? '같은 LIQUID_STEEL 8mL를 원본 몰드 내부의 새 collector에 실제 전량 수신 · 상류/노즐/낙하 0mL.' : '마지막 유한 잔량의 실제 바닥 도착·체적·벽 containment 확인 후 수신을 발행합니다.'} 완제품 SLAB·검사·재고·출하 처리는 포함하지 않습니다.</p>
    <p>{player.view === 'source' ? '원본 비교: 원본 고체 SEN과 모든 원본 벽이 온전합니다. 금색 중공물은 +1.15m 옆에 분리한 신규 설계 비교물이며 용강을 복제하지 않습니다.' : player.view === 'nozzle' ? '노즐 중앙 표시 단면: 원래 크기의 bore와 같은 용강의 실제 유한막을 봅니다. 앞쪽 세라믹과 카메라 앞뒤 설비는 표시만 절단하며 물리 기하는 보존합니다.' : player.view === 'section' ? '표시 단면: 앞쪽 신규 세라믹을 클리핑하고 원본 벽은 투명한 별도 표시 사본으로 봅니다. 충돌·지지 검사는 온전한 실제 기하를 계속 사용합니다.' : '새 노즐은 원본 slide frame 위 네 지지 다리와 열린 seat에 받칩니다. collector 바닥도 같은 원본 frame과 직접 접촉합니다.'} 18초는 새 국소 설계 재생시간입니다. 원본 비교·탭 숨김·다른 공정 보기는 일시정지하며 재개는 직접 요청합니다.</p>
    {!ready && !player.error && <p role="status">현재 턴디시 전량 수신·같은 패치 UUID·실제 원본 몰드 지지를 확인하면 요청할 수 있습니다.</p>}
    {player.error && <p role="alert" data-testid="cast-mold-error">{player.error}</p>}
    <details><summary>같은 용강·원본과 새 설계의 계보</summary><output data-testid="cast-mold-lineage" data-cast-mold-lineage={JSON.stringify({ receipt: player.receipt, epoch: state.epoch, source_sample_uuid: player.receipt?.source_sample_uuid ?? null, source_pool_uuid: player.receipt?.source_pool_uuid ?? null, current_owner: presentation.owner, form: presentation.frame.form, receipt_is_history: Boolean(delegated), volumes_m3: presentation.frame.volumes, authority: 'local_design', live_execution: false })}>같은 표본 {player.receipt?.source_sample_uuid ?? '대기'} · 같은 수신 패치 {player.receipt?.source_pool_uuid ?? '대기'} · 실제 ERP 거래 없음</output></details>
  </section>;
});
