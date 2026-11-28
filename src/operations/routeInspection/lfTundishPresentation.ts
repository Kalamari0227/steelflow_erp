import { sampleLfTundish } from './lfTundishState';
import type { LfTundishState } from './lfTundishState';
import type { CastMoldState } from './castMoldState';
import { castMoldPresentation } from './castMoldPresentation';
import type { CastStrandCaptionState } from './castStrandPresentation';

export const lfTundishLabels = { 'waiting-receipt': '현재 LF 정련 완료·원본 턴디시 확인 대기', ready: '같은 첫 래들 추출·운반 요청 대기', engage: '기존 포크 재접촉 · LF 지지에서 들기', extract: '같은 래들 서쪽 인출', bypass: '새 호이스트 요람으로 지지 인계', raise: '새 장치의 연속 지지로 상부 상승', travel: '새 상부 레일로 원본 CAST까지 운반', dock: '원본 열린 턴디시 위 횡이동', tilt: '같은 용강 수평 액면 · 열린 입술까지 기울임', pour: '열린 입술 위로 넘겨 실제 턴디시에 주입', drain: '빈 래들 · 마지막 낙하 잔량 수신', 'return-upright': '같은 빈 래들 직립 · 전량 수신 확인', received: '원본 턴디시 바닥에 같은 8mL 전량 수신' } as const;

export function lfTundishPresentation(state: LfTundishState, moldState?: CastMoldState, strandState?: CastStrandCaptionState) {
  const frame = sampleLfTundish(state), q = frame.volumes, ml = (volume: number) => (volume * 1e6).toFixed(3);
  const mold = moldState ? castMoldPresentation(moldState, strandState) : null;
  if (mold?.frame.owned) return { frame: { ...frame, volumes: { lf: 0, ladle: 0, air: mold.frame.volumes.air, tundish: mold.frame.volumes.tundish, nozzle: mold.frame.volumes.nozzle, mold: mold.frame.volumes.mold, ...mold.frame.volumes.strand === undefined ? {} : { strand: mold.frame.volumes.strand } } }, title: `LF → 턴디시 수신 이력 · ${mold.title}`, quantities: mold.quantities, owner: mold.owner };
  return { frame, title: `${state.status === 'paused' ? '일시정지 · ' : ''}${lfTundishLabels[state.stage]}${state.status === 'verifying' ? ' · 실제 수신 확인 중' : ''}`,
    quantities: `현재 LF ${ml(q.lf)}mL · 운반 래들 ${ml(q.ladle)}mL · 입술/낙하 ${ml(q.air)}mL · 원본 턴디시 ${ml(q.tundish)}mL · LIQUID_STEEL`,
    owner: frame.owned ? q.tundish === 8e-6 ? 'original_tundish' : 'lf_tundish' : state.bindingKey ? 'first_ladle_lf' : null };
}
