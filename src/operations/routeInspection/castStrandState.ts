import { advanceCastStrandG08, castStrandG08PrefixSelected, castStrandG08PriorComplete, confirmCastStrandG08, initialCastStrandG08 } from './castStrandG08State';
import type { CastStrandG08Observation, CastStrandG08State, CastStrandInstallationProfile } from './castStrandG08State';
import { advanceCastStrandReceiverGuide, initialCastStrandReceiverGuide } from './castStrandReceiverGuideState';
import type { CastStrandReceiverGuideState } from './castStrandReceiverGuideState';
export { startCastStrandReceiverGuide } from './castStrandReceiverGuideState';
import { CAST_STRAND_DESIGN as d, CAST_STRAND_PHASES } from './castStrandDesign';

export type CastStrandView = 'follow' | 'mold' | 'contact' | 'section' | 'slot' | 'source' | 'guide' | 'guide-contact' | 'g08-mounted' | 'g08-close';
export type CastStrandPhase = typeof CAST_STRAND_PHASES[number]['id'];
export type CastStrandVolumes = { readonly mold_liquid: number; readonly solidifying: number; readonly carried_solid: number; readonly supported_strand: number };
export type CastStrandFirstReceipt = {
  readonly binding_key: string; readonly epoch: number; readonly elapsed_s: 31; readonly roll_angle_rad: -.04;
  readonly source_sample_uuid: string; readonly source_receiver_uuid: string; readonly source_geometry_uuid: string;
  readonly native_roll_uuid: string; readonly material_world_matrix: readonly number[]; readonly native_roll_world_matrix: readonly number[];
};
export type CastStrandPostFinish = {
  readonly status: 'idle' | 'running' | 'paused' | 'verifying' | 'finished'; readonly elapsed_s: number;
  readonly duration_s: 3; readonly additional_angle_rad: number; readonly total_elapsed_s: number; readonly receipt_verified: boolean;
};
export type CastStrandCompletionProof = {
  readonly bindingKey: string; readonly epoch: number; readonly supported: boolean;
  readonly g08_receiver?: CastStrandG08Observation | null;
  readonly first_withdrawal_receipt?: CastStrandFirstReceipt | null; readonly post_finish_supported?: boolean; readonly receiver_guide_supported?: boolean;
};
export type CastStrandState = {
  readonly bindingKey: string; readonly epoch: number;
  readonly installation_profile?: CastStrandInstallationProfile;
  readonly stage: 'waiting-receipt' | 'ready' | CastStrandPhase | 'supported';
  readonly status: 'ready' | 'running' | 'paused' | 'verifying' | 'finished';
  readonly elapsed_s: number; readonly stop_at_s: number | null;
  readonly receiver_guide: CastStrandReceiverGuideState;
  readonly g08_receiver: CastStrandG08State;
  readonly g08_display?: CastStrandG08Observation | null;
  readonly post_finish: CastStrandPostFinish; readonly first_withdrawal_receipt: CastStrandFirstReceipt | null;
};
export const CAST_STRAND_DURATION_S = CAST_STRAND_PHASES.reduce((sum, phase) => sum + phase.duration_s, 0);
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const progress = (time: number, start: number, duration: number) => clamp((time - start) / duration);
const lerp = (a: readonly [number, number, number], b: readonly [number, number, number], u: number): readonly [number, number, number] => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
function phaseAt(time: number) {
  let start = 0;
  for (const phase of CAST_STRAND_PHASES) {
    const end = start + phase.duration_s;
    if (time < end || phase.id === 'settle') return { id: phase.id, end_s: end };
    start = end;
  }
  throw new RangeError('Cast strand phase schedule is empty');
}
export const initialCastStrandState = (bindingKey = '', epoch = 0, installation_profile: CastStrandInstallationProfile = 'native-v5'): CastStrandState => ({ bindingKey, epoch, installation_profile, stage: bindingKey ? 'ready' : 'waiting-receipt', status: 'ready', elapsed_s: 0, stop_at_s: null,
  g08_display: null, g08_receiver: initialCastStrandG08(), receiver_guide: initialCastStrandReceiverGuide(), post_finish: { status: 'idle', elapsed_s: 0, duration_s: 3, additional_angle_rad: 0, total_elapsed_s: CAST_STRAND_DURATION_S, receipt_verified: false }, first_withdrawal_receipt: null });
export function sampleCastStrand(state: CastStrandState) {
  const owned = Boolean(state.bindingKey) && state.stage !== 'ready' && state.stage !== 'waiting-receipt';
  const time = owned ? Math.max(0, Math.min(CAST_STRAND_DURATION_S, state.elapsed_s)) : 0;
  const extraAngle = state.status === 'finished' && state.stage === 'supported' && state.post_finish.status !== 'idle' ? -Math.min(d.post_finish_max_angle_rad, Math.max(0, state.post_finish.elapsed_s) * -d.post_finish_speed_rad_s) : 0;
  const solidFraction = progress(time, 0, 4), rollAngle = d.roll_angle_rad * progress(time, 25, 4) + extraAngle;
  const lifted = lerp(d.initial_center_m, d.lift_center_m, progress(time, 6, 4));
  const lowered = lerp(lifted, d.contact_center_m, progress(time, 16, 8));
  const dx = lowered[0] - d.native_roll_center_m[0], dy = lowered[1] - d.native_roll_center_m[1];
  const position: readonly [number, number, number] = [d.native_roll_center_m[0] + dx * Math.cos(rollAngle) - dy * Math.sin(rollAngle), d.native_roll_center_m[1] + dx * Math.sin(rollAngle) + dy * Math.cos(rollAngle), lowered[2]];
  const volumes: CastStrandVolumes = !state.bindingKey ? { mold_liquid: 0, solidifying: 0, carried_solid: 0, supported_strand: 0 } : time === 0 ? { mold_liquid: d.volume_m3, solidifying: 0, carried_solid: 0, supported_strand: 0 } : time < 4 ? { mold_liquid: 0, solidifying: d.volume_m3, carried_solid: 0, supported_strand: 0 } : time < 24 ? { mold_liquid: 0, solidifying: 0, carried_solid: d.volume_m3, supported_strand: 0 } : { mold_liquid: 0, solidifying: 0, carried_solid: 0, supported_strand: d.volume_m3 };
  return { owned, phase: phaseAt(time).id, size_m: d.size_m, position_m: position, angle_rad: d.tip_z_rad * progress(time, 10, 4) + rollAngle, roll_angle_rad: rollAngle,
    solid_fraction: solidFraction, liquid_m3: state.bindingKey ? d.volume_m3 * (1 - solidFraction) : 0, solid_m3: state.bindingKey ? d.volume_m3 * solidFraction : 0, volumes,
    grip_fraction: progress(time, 4, 2), carrier_engaged: time >= 6, tray_offset_m: d.tray_stroke_m * progress(time, 14, 2), contact_expected: time >= 24,
    form: time === 0 ? 'LIQUID_STEEL' as const : time < 4 ? 'SOLIDIFYING_SAMPLE' as const : 'SOLIDIFIED_SAMPLE' as const,
    handoff: state.receiver_guide.status !== 'idle' ? state.receiver_guide.status === 'finished' && state.receiver_guide.receipt_verified ? 'LOCAL_RECEIVER_GUIDE_RETAINED_TARGET_CONTACT' as const : 'LOCAL_RECEIVER_GUIDE_IN_PROGRESS' as const : state.stage === 'supported' && state.status === 'finished' ? 'SUPPORTED_WITHDRAWN_LOCAL_DESIGN' as const : 'PENDING' as const };
}
export function startCastStrand(state: CastStrandState, admitted: boolean, phaseOnly = false): CastStrandState {
  if (!admitted || !state.bindingKey || state.stage === 'waiting-receipt' || state.status === 'running' || state.status === 'verifying' || state.status === 'finished') return state;
  return { ...state, stage: phaseAt(state.elapsed_s).id, status: 'running', stop_at_s: phaseOnly ? phaseAt(state.elapsed_s).end_s : null };
}
export const pauseCastStrand = (state: CastStrandState): CastStrandState => state.g08_receiver.status === 'running' || state.g08_receiver.status === 'verifying'
  ? { ...state, g08_receiver: { ...state.g08_receiver, status: 'paused' } } : state.receiver_guide.status === 'running' || state.receiver_guide.status === 'verifying'
  ? { ...state, receiver_guide: { ...state.receiver_guide, status: 'paused' } } : state.post_finish.status === 'running' || state.post_finish.status === 'verifying'
  ? { ...state, post_finish: { ...state.post_finish, status: 'paused' } } : state.status === 'running' || state.status === 'verifying' ? { ...state, status: 'paused' } : state;
export function startCastStrandPostFinish(state: CastStrandState, admitted: boolean): CastStrandState {
  const first = state.first_withdrawal_receipt, extra = state.post_finish;
  if (!admitted || state.status !== 'finished' || state.stage !== 'supported' || state.elapsed_s !== CAST_STRAND_DURATION_S || !first
    || first.binding_key !== state.bindingKey || first.epoch !== state.epoch || first.elapsed_s !== 31 || first.roll_angle_rad !== d.roll_angle_rad
    || extra.status !== 'idle' && extra.status !== 'paused' || !Number.isFinite(extra.elapsed_s) || extra.elapsed_s < 0 || extra.elapsed_s > d.post_finish_duration_s
    || extra.status === 'idle' && extra.elapsed_s !== 0) return state;
  return { ...state, post_finish: { ...extra, status: extra.elapsed_s === d.post_finish_duration_s ? 'verifying' : 'running' } };
}
export function advanceCastStrand(state: CastStrandState, dt: number, token = { bindingKey: state.bindingKey, epoch: state.epoch }): CastStrandState {
  if (!Number.isFinite(dt) || dt <= 0 || token.bindingKey !== state.bindingKey || token.epoch !== state.epoch) return state;
  if (state.g08_receiver.status !== 'idle') return castStrandG08PriorComplete(state) && (castStrandG08PrefixSelected(state) || Boolean(state.g08_receiver.mount_identity)) && state.g08_receiver.status === 'running'
    ? { ...state, g08_receiver: advanceCastStrandG08(state.g08_receiver, dt) } : state;
  if (state.status === 'finished' && state.receiver_guide.status === 'running') return { ...state, receiver_guide: advanceCastStrandReceiverGuide(state.receiver_guide, dt) };
  if (state.status === 'finished' && state.post_finish.status === 'running') {
    const elapsed = Math.min(d.post_finish_duration_s, state.post_finish.elapsed_s + dt);
    return { ...state, post_finish: { ...state.post_finish, elapsed_s: elapsed, additional_angle_rad: -Math.min(d.post_finish_max_angle_rad, elapsed * -d.post_finish_speed_rad_s), total_elapsed_s: CAST_STRAND_DURATION_S + elapsed, status: elapsed === d.post_finish_duration_s ? 'verifying' : 'running', receipt_verified: false } };
  }
  if (state.status !== 'running') return state;
  const elapsed = Math.min(CAST_STRAND_DURATION_S, state.stop_at_s ?? Infinity, state.elapsed_s + dt);
  return { ...state, elapsed_s: elapsed, stage: phaseAt(elapsed).id, status: elapsed === CAST_STRAND_DURATION_S ? 'verifying' : elapsed === state.stop_at_s ? 'paused' : 'running', stop_at_s: elapsed === CAST_STRAND_DURATION_S ? null : state.stop_at_s };
}
export function confirmCastStrand(state: CastStrandState, proof: CastStrandCompletionProof): CastStrandState {
  if (proof.bindingKey !== state.bindingKey || proof.epoch !== state.epoch) return state;
  if (proof.g08_receiver) return confirmCastStrandG08(state, proof.g08_receiver);
  if (state.receiver_guide.status === 'verifying' && state.receiver_guide.elapsed_s === state.receiver_guide.duration_s && proof.receiver_guide_supported)
    return { ...state, receiver_guide: { ...state.receiver_guide, status: 'finished', receipt_verified: true } };
  if (state.status === 'finished' && state.post_finish.status === 'verifying' && state.post_finish.elapsed_s === d.post_finish_duration_s && proof.post_finish_supported)
    return { ...state, post_finish: { ...state.post_finish, status: 'finished', receipt_verified: true } };
  return state.status === 'verifying' && state.elapsed_s === CAST_STRAND_DURATION_S && proof.supported ? { ...state, stage: 'supported', status: 'finished', first_withdrawal_receipt: proof.first_withdrawal_receipt ?? null } : state;
}
