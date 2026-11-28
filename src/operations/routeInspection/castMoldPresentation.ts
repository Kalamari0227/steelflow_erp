import { sampleCastMold } from './castMoldState';
import type { CastMoldState, CastMoldVolumes } from './castMoldState';
import type { CastStrandCaptionState } from './castStrandPresentation';
import { castStrandPresentation } from './castStrandPresentation';

export const castMoldLabels = { 'waiting-receipt': '현재 턴디시의 같은 8mL·원본 몰드 확인 대기', ready: '같은 용강의 바닥 압송·몰드 수신 요청 대기', engage: '신규 스위퍼 접촉 · 바닥 지지 유지', sweep: '능동 가이드·피스톤으로 지지된 패치를 입구까지 압송', feed: '열린 끝에서 중공 SEN으로 유한 주입 · 몰드 수신', drain: '턴디시 비움 · 노즐·낙하 마지막 잔량 도착', settle: '원본 몰드 내부 collector의 실제 전량 수신 확인', received: '원본 몰드 내부에 같은 8mL LIQUID_STEEL 전량 수신' } as const;
export function castMoldPresentation(state: CastMoldState, strandState?: CastStrandCaptionState) {
  const frame = sampleCastMold(state), q = frame.volumes, ml = (volume: number) => (volume * 1e6).toFixed(3);
  const strand = strandState ? castStrandPresentation(strandState) : null;
  if (strand?.frame.owned) {
    const volumes: CastMoldVolumes = { tundish: 0, nozzle: 0, air: 0, mold: 0, strand: 8e-6 };
    return { frame: { ...frame, volumes, form: strand.frame.form }, title: `몰드 전량 수신 이력 · ${strand.title}`, quantities: `현재 턴디시/피드 0.000mL · 중공 노즐 0.000mL · 낙하 0.000mL · ${strand.quantities}`, owner: strand.owner };
  }
  return { frame: { ...frame, form: 'LIQUID_STEEL' as const }, title: `${state.status === 'paused' ? '일시정지 · ' : ''}${castMoldLabels[state.stage]}${state.status === 'verifying' ? ' · 실제 수신 확인 중' : ''}`,
    quantities: `현재 턴디시/피드 ${ml(q.tundish)}mL · 중공 노즐 ${ml(q.nozzle)}mL · 낙하 ${ml(q.air)}mL · 원본 몰드 ${ml(q.mold)}mL · LIQUID_STEEL`,
    owner: frame.owned ? q.mold === 8e-6 ? 'original_mold' : 'cast_mold' : state.bindingKey ? 'original_tundish' : null };
}
