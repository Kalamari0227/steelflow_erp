import { LF_REFINING_DESIGN as d, LF_REFINING_PHASES } from './lfRefiningDesign';

export type LfRefiningPhase = typeof LF_REFINING_PHASES[number]['id'];
export type LfRefiningView = 'sample' | 'native' | 'source';
export type LfRefiningState = {
  readonly bindingKey: string; readonly epoch: number;
  readonly stage: 'waiting-receipt' | 'ready' | LfRefiningPhase | 'refined';
  readonly status: 'ready' | 'running' | 'paused' | 'verifying' | 'finished';
  readonly elapsed_s: number; readonly stop_at_s: number | null;
};
export const LF_REFINING_DURATION_S = LF_REFINING_PHASES.reduce((sum, phase) => sum + phase.duration_s, 0);
export const initialLfRefiningState = (bindingKey = '', epoch = 0): LfRefiningState => ({ bindingKey, epoch, stage: bindingKey ? 'ready' : 'waiting-receipt', status: 'ready', elapsed_s: 0, stop_at_s: null });
function phaseAt(time: number) {
  let start = 0;
  for (const phase of LF_REFINING_PHASES) {
    const end = start + phase.duration_s;
    if (time < end || phase.id === 'settle') return { id: phase.id, start_s: start, end_s: end, fraction: Math.max(0, Math.min(1, (time - start) / phase.duration_s)) };
    start = end;
  }
  throw new RangeError('LF refining phase schedule is empty');
}
export function sampleLfRefining(state: LfRefiningState) {
  const phase = phaseAt(state.elapsed_s);
  let nativeTime: number;
  switch (phase.id) {
    case 'native-raise': nativeTime = phase.fraction * 1.5; break;
    case 'local-refine': nativeTime = 1.5; break;
    case 'native-return': nativeTime = 1.5 + phase.fraction * 1.5; break;
    case 'settle': nativeTime = 3; break;
  }
  return { phase: phase.id, phase_fraction: phase.fraction, native_clip_time_s: nativeTime,
    circulation_angle_rad: Math.max(0, Math.min(6, state.elapsed_s - 1.5)) * Math.PI,
    circulation_active: phase.id === 'local-refine' && Boolean(state.bindingKey),
    volume_m3: state.bindingKey ? d.volume_m3 : 0, form: 'LIQUID_STEEL' as const,
    quantities: { lf: state.bindingKey ? 1 : 0, transit: 0, cast: 0 },
    next_equipment_id: state.stage === 'refined' && state.status === 'finished' ? d.next_equipment_id : null,
    physical_handoff: 'PENDING' as const,
  };
}
export function startLfRefining(state: LfRefiningState, admitted: boolean, phaseOnly = false): LfRefiningState {
  if (!admitted || !state.bindingKey || state.stage === 'waiting-receipt' || state.status === 'running' || state.status === 'verifying' || state.status === 'finished') return state;
  return { ...state, stage: phaseAt(state.elapsed_s).id, status: 'running', stop_at_s: phaseOnly ? phaseAt(state.elapsed_s).end_s : null };
}
export const pauseLfRefining = (state: LfRefiningState): LfRefiningState => state.status === 'running' || state.status === 'verifying' ? { ...state, status: 'paused' } : state;
export function advanceLfRefining(state: LfRefiningState, dt: number, token = { bindingKey: state.bindingKey, epoch: state.epoch }): LfRefiningState {
  if (state.status !== 'running' || !Number.isFinite(dt) || dt <= 0 || token.bindingKey !== state.bindingKey || token.epoch !== state.epoch) return state;
  const limit = Math.min(LF_REFINING_DURATION_S, state.stop_at_s ?? Infinity), tolerance = 64 * Number.EPSILON * Math.max(1, limit);
  let elapsed = Math.min(limit, state.elapsed_s + dt), boundary = 0;
  for (const phase of LF_REFINING_PHASES) { boundary += phase.duration_s; if (boundary <= limit && Math.abs(elapsed - boundary) <= tolerance) { elapsed = boundary; break; } }
  return { ...state, elapsed_s: elapsed, stage: phaseAt(elapsed).id, status: elapsed === LF_REFINING_DURATION_S ? 'verifying' : elapsed === state.stop_at_s ? 'paused' : 'running', stop_at_s: elapsed === LF_REFINING_DURATION_S ? null : state.stop_at_s };
}
export function confirmLfRefining(state: LfRefiningState, proof: { readonly bindingKey: string; readonly epoch: number; readonly preserved: boolean }): LfRefiningState {
  return state.status === 'verifying' && state.elapsed_s === LF_REFINING_DURATION_S && proof.preserved && proof.bindingKey === state.bindingKey && proof.epoch === state.epoch ? { ...state, stage: 'refined', status: 'finished' } : state;
}
