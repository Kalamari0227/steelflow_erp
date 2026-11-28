import type { CastStrandState } from './castStrandState';

export const CAST_STRAND_RECEIVER_GUIDE_PHASES = [
  { id: 'deploy', end_s: 2, label: '받침 삽입·착좌' },
  { id: 'load-transfer', end_s: 4, label: '기하 지지 하중 인계' },
  { id: 'load-hold', end_s: 5, label: '전량 지지 인계 유지·파지 보존' },
  { id: 'release', end_s: 6, label: '진공 해제·받침 지지 유지' },
  { id: 'retract', end_s: 8, label: '패드 0.3mm 분리·로드 고정' },
  { id: 'clear-pickup', end_s: 12, label: '파지부에서 접선 방향 이탈' },
  { id: 'clear-roll', end_s: 15, label: '원본 롤 바깥쪽 통로 진입' },
  { id: 'downstream', end_s: 21, label: '받침 지지 하류 이송' },
  { id: 'target-approach', end_s: 24, label: '두 번째 원본 롤 실제 면 접근' },
  { id: 'terminal', end_s: 25, label: '받침 보유·원본 대상 접촉 확인' },
] as const;
export type CastStrandReceiverGuidePhase = 'idle' | typeof CAST_STRAND_RECEIVER_GUIDE_PHASES[number]['id'];
export type CastStrandReceiverGuideState = {
  readonly status: 'idle' | 'running' | 'paused' | 'verifying' | 'finished';
  readonly elapsed_s: number; readonly duration_s: number; readonly total_elapsed_s: number;
  readonly phase: CastStrandReceiverGuidePhase; readonly receipt_verified: boolean;
};
export const CAST_STRAND_RECEIVER_GUIDE_DURATION_S = 25;
export const initialCastStrandReceiverGuide = (): CastStrandReceiverGuideState => ({
  status: 'idle', elapsed_s: 0, duration_s: CAST_STRAND_RECEIVER_GUIDE_DURATION_S, total_elapsed_s: 34, phase: 'idle', receipt_verified: false,
});
export const receiverGuidePhaseAt = (time: number): Exclude<CastStrandReceiverGuidePhase, 'idle'> =>
  CAST_STRAND_RECEIVER_GUIDE_PHASES.find(phase => time < phase.end_s)?.id ?? 'terminal';
export function sampleCastStrandReceiverGuide(time: number) {
  const fraction = (start: number, duration: number) => Math.max(0, Math.min(1, (time - start) / duration));
  return { deploy_fraction: fraction(0, 2), load_fraction: fraction(2, 2), gripReleased: time >= 5, pad_fraction: fraction(6, 2),
    leg_fractions: [fraction(8, 4), fraction(12, 3), fraction(15, 6), fraction(21, 3)] as const };
}
export function startCastStrandReceiverGuide(state: CastStrandState, admitted: boolean): CastStrandState {
  const first = state.first_withdrawal_receipt, post = state.post_finish, guide = state.receiver_guide;
  if (!admitted || state.status !== 'finished' || state.stage !== 'supported' || state.elapsed_s !== 31 || !first
    || first.binding_key !== state.bindingKey || first.epoch !== state.epoch || first.elapsed_s !== 31 || first.roll_angle_rad !== -.04
    || post.status !== 'finished' || !post.receipt_verified || post.elapsed_s !== 3 || post.total_elapsed_s !== 34 || post.additional_angle_rad !== -.03
    || guide.duration_s !== CAST_STRAND_RECEIVER_GUIDE_DURATION_S || guide.status !== 'idle' && guide.status !== 'paused' || !Number.isFinite(guide.elapsed_s)
    || guide.elapsed_s < 0 || guide.elapsed_s > guide.duration_s || guide.status === 'idle' && guide.elapsed_s !== 0) return state;
  return { ...state, receiver_guide: { ...guide, phase: receiverGuidePhaseAt(guide.elapsed_s), status: guide.elapsed_s === guide.duration_s ? 'verifying' : 'running' } };
}
export function advanceCastStrandReceiverGuide(guide: CastStrandReceiverGuideState, dt: number): CastStrandReceiverGuideState {
  // Visit the acceptance instant exactly so arbitrary RAF deltas cannot shorten the live full-load dwell.
  const elapsed = Math.min(CAST_STRAND_RECEIVER_GUIDE_DURATION_S, guide.elapsed_s < 4 ? 4 : Infinity, guide.elapsed_s + dt);
  return { ...guide, elapsed_s: elapsed, total_elapsed_s: 34 + elapsed, phase: receiverGuidePhaseAt(elapsed),
    status: elapsed === CAST_STRAND_RECEIVER_GUIDE_DURATION_S ? 'verifying' : 'running', receipt_verified: false };
}
