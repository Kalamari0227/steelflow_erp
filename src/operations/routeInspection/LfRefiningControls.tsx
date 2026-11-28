import { memo } from 'react';
import type { LfRefiningController } from './useLfRefining';
import { LF_REFINING_DURATION_S, sampleLfRefining } from './lfRefiningState';
import type { LfTundishSnapshot } from './lfTundishViewport';
import { lfTundishPresentation } from './lfTundishPresentation';
import { castMoldPresentation } from './castMoldPresentation';

export const lfRefiningLabels = { 'waiting-receipt': '같은 첫 래들 LF-A 안착 확인 대기', ready: 'LF-A 현장 정련 표현 준비', 'native-raise': '원본 전극 승강 · 상승', 'local-refine': '신규 국소 순환 · 같은 용강 제자리', 'native-return': '원본 전극 승강 · 복귀', settle: '같은 8mL 안정 · 제자리 확인', refined: '정련 표현 완료 · CAST-SLAB 인계 대기' } as const;
export const LfRefiningControls = memo(function LfRefiningControls({ player, tundish }: { readonly player: LfRefiningController; readonly tundish?: LfTundishSnapshot }) {
  const strand = tundish?.castMold?.castStrand?.state;
  const { state, ready } = player, frame = sampleLfRefining(state), mold = tundish?.castMold ? castMoldPresentation(tundish.castMold.state, strand) : null, transfer = tundish ? lfTundishPresentation(tundish.state, tundish.castMold?.state, strand).frame : null, delegated = transfer?.owned, done = state.status === 'finished';
  const q = delegated ? { lf: transfer.volumes.lf / 8e-6, transit: (transfer.volumes.ladle + transfer.volumes.air + (mold?.frame.owned ? mold.frame.volumes.nozzle : 0)) / 8e-6, cast: (transfer.volumes.tundish + (mold?.frame.owned ? mold.frame.volumes.mold + (mold.frame.volumes.strand ?? 0) : 0)) / 8e-6 } : frame.quantities;
  const handoff = delegated ? transfer.handoff : 'PENDING';
  const canStart = ready && player.view !== 'source' && (player.focused || state.stage === 'ready') && state.status !== 'running' && state.status !== 'verifying' && !done;
  return <section className="route-trace-controls" data-testid="lf-refining-controls" aria-label="LF-A 같은 용강 현장 정련 표현">
    <h3>{delegated && '선행 이력 · '}LF-A · 같은 8mL 현장 정련 표현</h3>
    <p data-testid="lf-refining-source">원본은 2차 정련 공정과 전극 승강입니다. 원본 전극은 이 작은 래들과 비접촉이며, 같은 용강 표면의 순환은 새 설명용 시각 표현입니다.</p>
    <div role="group" aria-label="LF 현장 정련 제어">
      <button data-testid="lf-refining-start" disabled={!canStart} onClick={player.start}>{state.stage === 'ready' ? 'LF 현장 정련 재생' : 'LF 정련 이어서'}</button>
      <button data-testid="lf-refining-step" disabled={!canStart} onClick={player.step}>다음 정련 단계까지</button>
      <button data-testid="lf-refining-pause" disabled={state.status !== 'running'} onClick={player.pause}>LF 정련 멈춤</button>
      <button data-testid="lf-refining-reset" disabled={!ready} onClick={player.reset}>LF 정련 처음으로</button>
      <label>정련 보기 <select data-testid="lf-refining-view" value={player.view} onChange={event => { const next = event.target.value; if (next === 'sample' || next === 'native' || next === 'source') player.selectView(next); }}><option value="sample">같은 8mL · 신규 국소 순환</option><option value="native">원본 전극 실제 승강</option><option value="source">원본 LF-A 전체 비교 · 자동 멈춤</option></select></label>
    </div>
    <output data-testid="lf-refining-status" data-lf-refining-stage={state.stage} data-lf-refining-status={state.status} data-lf-refining-epoch={state.epoch} data-lf-refining-elapsed-s={state.elapsed_s}>
      {state.status === 'paused' ? '일시정지 · ' : ''}{delegated && state.stage === 'refined' ? mold?.frame.owned ? 'LF 정련 완료 이력 · 중공 SEN·몰드 인계에 연동' : 'LF 정련 완료 이력 · 후속 운반/턴디시 수신에 연동' : lfRefiningLabels[state.stage]} · {state.elapsed_s.toFixed(2)} / {LF_REFINING_DURATION_S.toFixed(1)}초
    </output>
    <output data-testid="lf-refining-quantities" data-lf-refining-quantities={JSON.stringify(q)}>{mold?.frame.owned ? mold.quantities : <>현재 LF-A 같은 용강 {(q.lf * 8).toFixed(2)}mL · 운반/낙하 {(q.transit * 8).toFixed(2)}mL · CAST 턴디시 수신 {(q.cast * 8).toFixed(2)}mL · LIQUID_STEEL</>}</output>
    <p data-testid="lf-refining-handoff" data-lf-refining-next={frame.next_equipment_id ?? ''} data-lf-refining-physical-handoff={handoff}>{mold?.frame.owned ? 'LF 정련은 선행 이력 · 현재 같은 용강은 후속 중공 SEN·몰드 인계에서 관리합니다.' : delegated ? handoff === 'RECEIVED_LOCAL_DESIGN' ? 'LF 정련은 선행 이력 · 같은 8mL는 새 장치를 거쳐 원본 턴디시 바닥에 전량 수신했습니다.' : 'LF 정련은 선행 이력 · 현재 추출·운반·열린 입술 주입과 원본 턴디시 수신을 진행합니다.' : done ? '정련 표현 완료 · 다음 경로 CAST-SLAB. 같은 8mL는 LF-A 받침에 유지됩니다. 아래 새 장치의 추출·운반·주입을 별도로 요청합니다.' : '원본 다음 경로는 CAST-SLAB · 현재 LF 정련 표현 대기/진행 중입니다.'} 산업 정련·연속 주조 승인은 포함하지 않습니다.</p>
    <p>11초는 신규 로컬 재생시간입니다. 온도·성분·산업 정련 완료는 계산하지 않습니다. 원본 비교·탭 숨김·다른 공정 보기는 멈추며, 재개는 직접 요청합니다. 정련 초기화는 같은 LF 시료를 유지하고, 상류 초기화는 정련 계보와 완료를 무효화합니다.</p>
    {!ready && !player.error && <p role="status">같은 첫 래들의 LF-A 안착·지지·동일량과 원본 전극 자료를 확인하면 재생할 수 있습니다.</p>}
    {player.error && <p role="alert" data-testid="lf-refining-error">{player.error}</p>}
    <details><summary>같은 용강 계보·원본과 새 표현</summary><output data-testid="lf-refining-lineage" data-lf-refining-lineage={JSON.stringify({ receipt: player.receipt, epoch: state.epoch, current_owner: mold?.frame.owned ? mold.owner : delegated ? 'lf_tundish' : state.bindingKey ? 'first_ladle_lf' : null, source_sample_uuid: player.receipt?.docking.upstream.binding.sample_uuid ?? null, pool_uuid: player.receipt?.docking.pool.mesh_uuid ?? null, form: mold?.frame.form ?? 'LIQUID_STEEL', volume_m3: q.lf * 8e-6, downstream_volumes_m3: mold?.frame.owned ? mold.frame.volumes : null, next_equipment_id: frame.next_equipment_id, physical_handoff: handoff, live_execution: false })}>같은 원료 {player.receipt?.docking.upstream.binding.sample_uuid ?? '대기'} · 같은 pool {player.receipt?.docking.pool.mesh_uuid ?? '대기'} · 원본 전극 track / 신규 국소 순환 표현 · 실제 ERP 거래 없음</output></details>
  </section>;
});
