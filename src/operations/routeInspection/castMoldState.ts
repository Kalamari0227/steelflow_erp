import { CAST_MOLD_DESIGN as d, CAST_MOLD_PHASES } from './castMoldDesign';

export type CastMoldView = 'follow' | 'feed' | 'nozzle' | 'receiver' | 'section' | 'source';
export type CastMoldPhase = typeof CAST_MOLD_PHASES[number]['id'];
export type CastMoldVolumes = { readonly tundish: number; readonly nozzle: number; readonly air: number; readonly mold: number; readonly strand?: number };
export type CastMoldState = {
  readonly bindingKey: string; readonly epoch: number;
  readonly stage: 'waiting-receipt' | 'ready' | CastMoldPhase | 'received';
  readonly status: 'ready' | 'running' | 'paused' | 'verifying' | 'finished';
  readonly elapsed_s: number; readonly stop_at_s: number | null;
};
export const CAST_MOLD_DURATION_S = CAST_MOLD_PHASES.reduce((sum, row) => sum + row.duration_s, 0);
export const initialCastMoldState = (bindingKey = '', epoch = 0): CastMoldState => ({ bindingKey, epoch, stage: bindingKey ? 'ready' : 'waiting-receipt', status: 'ready', elapsed_s: 0, stop_at_s: null });
const clamp = (t: number) => Math.max(0, Math.min(1, t));
const smooth = (t: number) => { const u = clamp(t); return u * u * (3 - 2 * u); };
function phaseAt(time: number) {
  let start = 0;
  for (const phase of CAST_MOLD_PHASES) {
    const end = start + phase.duration_s;
    if (time < end || phase.id === 'settle') return { id: phase.id, start_s: start, end_s: end, fraction: clamp((time - start) / phase.duration_s) };
    start = end;
  }
  throw new RangeError('CAST mold phase schedule is empty');
}
export const castMoldDeparture = (time: number) => d.volume_m3 * clamp((time - d.feed_start_s) / d.feed_duration_s);
export const castMoldFallTime = (y: number) => (Math.sqrt(d.entry_down_speed ** 2 + 2 * d.gravity * Math.max(0, d.feed_entry_y - y)) - d.entry_down_speed) / d.gravity;
export const castMoldFlowY = (age: number) => d.feed_entry_y - d.entry_down_speed * age - d.gravity * age * age / 2;
export function castMoldArrivalEmission(time: number) {
  if (time <= d.feed_start_s + castMoldFallTime(d.mold_floor_y)) return d.feed_start_s;
  if (time >= d.feed_start_s + d.feed_duration_s + castMoldFallTime(d.mold_floor_y + d.volume_m3 / (d.mold_width * d.mold_depth))) return d.feed_start_s + d.feed_duration_s;
  let lo: number = d.feed_start_s, hi = d.feed_start_s + d.feed_duration_s;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2, height = d.mold_floor_y + castMoldDeparture(mid) / (d.mold_width * d.mold_depth);
    if (mid + castMoldFallTime(height) <= time) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
export function sampleCastMold(state: CastMoldState) {
  const time = Math.max(0, Math.min(CAST_MOLD_DURATION_S, state.elapsed_s)), phase = phaseAt(time);
  const bound = Boolean(state.bindingKey), owned = bound && state.stage !== 'ready' && state.stage !== 'waiting-receipt';
  const departed = owned ? castMoldDeparture(time) : 0, exited = owned ? castMoldDeparture(time - castMoldFallTime(d.nozzle_bottom_y)) : 0;
  const arrivedEmission = owned ? castMoldArrivalEmission(time) : d.feed_start_s, received = owned ? castMoldDeparture(arrivedEmission) : 0;
  const volumes: CastMoldVolumes = { tundish: bound ? d.volume_m3 - departed : 0, nozzle: departed - exited, air: exited - received, mold: received };
  const sweep = owned ? smooth((time - 2) / 5) : 0, depth = .1 + (d.feed_depth - .1) * sweep, length = volumes.tundish / (.0008 * .1 / depth * depth);
  const front = 538.60 + (d.feed_edge_x - 538.60) * sweep;
  return { owned, phase: phase.id, phase_fraction: phase.fraction, volumes, departed_m3: departed, arrived_emission_s: arrivedEmission,
    source: { front_x: front, length_m: length, depth_m: depth, height_m: d.volume_m3 / (d.source_length * depth), center_x: front + length / 2 },
    handoff: state.status === 'finished' && state.stage === 'received' ? 'RECEIVED_LOCAL_DESIGN' as const : 'PENDING' as const };
}
export function startCastMold(state: CastMoldState, admitted: boolean, phaseOnly = false): CastMoldState {
  if (!admitted || !state.bindingKey || state.stage === 'waiting-receipt' || state.status === 'running' || state.status === 'verifying' || state.status === 'finished') return state;
  return { ...state, stage: phaseAt(state.elapsed_s).id, status: 'running', stop_at_s: phaseOnly ? phaseAt(state.elapsed_s).end_s : null };
}
export const pauseCastMold = (state: CastMoldState): CastMoldState => state.status === 'running' || state.status === 'verifying' ? { ...state, status: 'paused' } : state;
export function advanceCastMold(state: CastMoldState, dt: number, token = { bindingKey: state.bindingKey, epoch: state.epoch }): CastMoldState {
  if (state.status !== 'running' || !Number.isFinite(dt) || dt <= 0 || token.bindingKey !== state.bindingKey || token.epoch !== state.epoch) return state;
  const limit = Math.min(CAST_MOLD_DURATION_S, state.stop_at_s ?? Infinity), elapsed = Math.min(limit, state.elapsed_s + dt);
  return { ...state, elapsed_s: elapsed, stage: phaseAt(elapsed).id, status: elapsed === CAST_MOLD_DURATION_S ? 'verifying' : elapsed === state.stop_at_s ? 'paused' : 'running', stop_at_s: elapsed === CAST_MOLD_DURATION_S ? null : state.stop_at_s };
}
export function confirmCastMold(state: CastMoldState, proof: { readonly bindingKey: string; readonly epoch: number; readonly received: boolean }): CastMoldState {
  return state.status === 'verifying' && state.elapsed_s === CAST_MOLD_DURATION_S && proof.received && proof.bindingKey === state.bindingKey && proof.epoch === state.epoch ? { ...state, stage: 'received', status: 'finished' } : state;
}
