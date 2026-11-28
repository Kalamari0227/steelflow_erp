import type { LfTundishSnapshot } from './lfTundishViewport';
import { castMoldPresentation } from './castMoldPresentation';
import { lfTundishPresentation } from './lfTundishPresentation';
import { castStrandPresentation } from './castStrandPresentation';
import { CAST_STRAND_RECEIVER_GUIDE_PHASES } from './castStrandReceiverGuideState';

export function oreJourneyCastingCaption(context: { readonly active: boolean; readonly tundish: LfTundishSnapshot | undefined; readonly priorTitle: string; readonly priorDetail: string }) {
  const { tundish, active, priorTitle, priorDetail } = context, mold = tundish?.castMold, strand = mold?.castStrand;
  const strandTransfer = strand ? castStrandPresentation(strand.state) : null, moldTransfer = mold ? castMoldPresentation(mold.state, strand?.state) : null;
  const transfer = tundish ? lfTundishPresentation(tundish.state, mold?.state, strand?.state) : null;
  const strandFocused = Boolean(active && strand?.focused && strand.state.bindingKey), moldFocused = Boolean(active && mold?.focused && mold.state.bindingKey), tundishFocused = Boolean(active && tundish?.focused && tundish.state.bindingKey);
  const g08Active = strand?.state.g08_receiver && strand.state.g08_receiver.status !== 'idle';
  if (strandFocused && strand && strandTransfer && (strand.view === 'g08-mounted' || strand.view === 'g08-close')) return {
    title: `G08 · ${strand.view === 'g08-mounted' ? '실제 장착부 전체 보기' : '같은 시편·실제 접촉 근접 보기'} · ${strandTransfer.title}`,
    detail: strandTransfer.quantities, owner: strandTransfer.owner, mold_volumes: moldTransfer?.frame.volumes,
    tundish_volumes: transfer?.frame.volumes, strand_volumes: strandTransfer.frame.volumes,
  };
  // Once G08 is active the guide59 view is historical; its frozen clock/owner must not replace current support.
  if (strandFocused && strand && strandTransfer && !g08Active && (strand.view === 'guide' || strand.view === 'guide-contact')) {
    const guide = strand.state.receiver_guide, phase = CAST_STRAND_RECEIVER_GUIDE_PHASES.find(row => row.id === guide.phase)?.label ?? '설치·정차 대기';
    return { title: `신규 국소 수신 가이드 · ${strand.view === 'guide' ? '전체 경로' : '실제 접촉 근접'} · ${phase} · ${guide.elapsed_s.toFixed(2)}/${guide.duration_s}초`,
      detail: `회색 같은 8mL 시편 · 노란 기존 파지 · 청록 신규 받침 · 두 원본 롤 보존 | ${strandTransfer.quantities}`,
      owner: strandTransfer.owner, mold_volumes: moldTransfer?.frame.volumes, tundish_volumes: transfer?.frame.volumes, strand_volumes: strandTransfer.frame.volumes };
  }
  if (!g08Active && strandFocused && strand?.view === 'slot' && strandTransfer) return {
    title: strandTransfer.frame.owned ? `슬롯 통과 종단면 Z=10.035m · ${strand.state.elapsed_s.toFixed(2)}초` : '실제 수신 판·liner 근접 · 슬롯 단면 대기',
    detail: strandTransfer.frame.owned ? `앞쪽 접촉 패드·선택 부품 · 실제 경계 1px 표시 · 같은 시편 ${(Object.values(strandTransfer.frame.volumes).reduce((sum, volume) => sum + volume, 0) * 1e6).toFixed(3)}mL` : '원본 받침·collector 유지 · 국소 대체판 단면은 시작 후 표시',
    owner: strandTransfer.owner, mold_volumes: moldTransfer?.frame.volumes, tundish_volumes: transfer?.frame.volumes, strand_volumes: strandTransfer.frame.volumes,
  };
  const title = strandFocused && strand && strandTransfer ? `${strand.view === 'source' ? '원본 GLB 몰드 진동 비교 · 국소 상태 보존 · ' : strand.view === 'contact' ? g08Active ? '원본 롤 접촉·반력 관측 · ' : '원본 지지 롤 · Z=10m 표시 단면 · ' : strand.view === 'section' ? '수신 판·liner·슬롯 근접 보기 · ' : ''}${strandTransfer.title}`
    : moldFocused && mold && moldTransfer ? `${mold.view === 'source' ? '원본 고체 SEN · 별도 금색 신규 설계 비교 · ' : mold.view === 'section' ? '표시 단면 · 물리 기하 보존 · ' : ''}${moldTransfer.title}`
    : tundishFocused && tundish && transfer ? `${tundish.view === 'source' ? '원본 CAST-SLAB 비교 · ' : ''}${transfer.title}` : transfer?.frame.owned ? `${priorTitle} · 선행 이력` : priorTitle;
  const detail = strandFocused && strandTransfer ? `${strand?.view === 'contact' ? '청록 롤 · 진한 주황 시편 · 1px 파생 윤곽선 · 전면 기구 표시 절단 | ' : ''}${strandTransfer.quantities}` : moldFocused && moldTransfer ? moldTransfer.quantities : transfer && (tundishFocused || transfer.frame.owned) ? `${!tundishFocused ? `현재 단계: ${transfer.title} · ` : ''}${transfer.quantities}` : priorDetail;
  return { title, detail, owner: strandTransfer?.frame.owned ? strandTransfer.owner : moldFocused ? moldTransfer?.owner : transfer?.owner, mold_volumes: mold?.state.bindingKey ? moldTransfer?.frame.volumes : undefined, tundish_volumes: tundish?.state.bindingKey ? transfer?.frame.volumes : undefined, strand_volumes: strand?.state.bindingKey ? strandTransfer?.frame.volumes : undefined };
}
