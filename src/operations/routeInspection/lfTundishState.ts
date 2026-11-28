import { LF_TUNDISH_DESIGN as d, LF_TUNDISH_PHASES } from './lfTundishDesign';

export type LfTundishView = 'follow' | 'route' | 'pickup' | 'pour' | 'receiver' | 'source';
export type LfTundishPhase = typeof LF_TUNDISH_PHASES[number]['id'];
export type LfTundishState = {
  readonly bindingKey: string; readonly epoch: number;
  readonly stage: 'waiting-receipt' | 'ready' | LfTundishPhase | 'received';
  readonly status: 'ready' | 'running' | 'paused' | 'verifying' | 'finished';
  readonly elapsed_s: number; readonly stop_at_s: number | null;
};
export const LF_TUNDISH_DURATION_S = LF_TUNDISH_PHASES.reduce((sum, phase) => sum + phase.duration_s, 0);
export const LF_TUNDISH_POUR_START_S = LF_TUNDISH_PHASES.slice(0, 7).reduce((sum, phase) => sum + phase.duration_s, 0);
export const initialLfTundishState = (bindingKey = '', epoch = 0): LfTundishState => ({ bindingKey, epoch, stage: bindingKey ? 'ready' : 'waiting-receipt', status: 'ready', elapsed_s: 0, stop_at_s: null });
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function phaseAt(time: number) {
  let start = 0;
  for (const phase of LF_TUNDISH_PHASES) {
    const end = start + phase.duration_s;
    if (time < end || phase.id === 'return-upright') return { id: phase.id, start_s: start, end_s: end, fraction: clamp((time - start) / phase.duration_s) };
    start = end;
  }
  throw new RangeError('LF tundish phase schedule is empty');
}
export const lfTundishDeparture = (time: number) => d.volume_m3 * clamp((time - LF_TUNDISH_POUR_START_S) / 8);
export function lfTundishPourAngle(time: number) {
  const remaining = d.volume_m3 - lfTundishDeparture(time);
  return remaining <= 0 ? Math.PI / 2 : Math.atan(.000256 / remaining);
}
export function lfTundishLip(angle: number, outer = true) {
  const x = outer ? .05 : .04;
  return [d.pour_center_x + x * Math.cos(angle) + .10 * Math.sin(angle), d.travel_y + .10 * Math.cos(angle) - x * Math.sin(angle), d.pour_z] as const;
}
export function lfTundishArrivalTime(emission: number) {
  const lip = lfTundishLip(lfTundishPourAngle(emission));
  const height = d.receiver_floor_y + lfTundishDeparture(emission) / (d.receiver_width * d.receiver_depth);
  const down = .01 / d.lip_transit_s * Math.sin(lfTundishPourAngle(emission));
  return emission + d.lip_transit_s + (Math.sqrt(down * down + 2 * d.gravity * (lip[1] - height)) - down) / d.gravity;
}
export function sampleLfTundish(state: LfTundishState) {
  const time = Math.max(0, Math.min(LF_TUNDISH_DURATION_S, state.elapsed_s)), phase = phaseAt(time), u = smooth(phase.fraction);
  let x: number = d.start[0], y: number = d.start[1], z: number = d.start[2], angle = 0, forkTop: number = d.start[1], cradleY: number = d.start[1] - .02, oldCarrierX: number = d.extract_x + .5;
  const lift = .02;
  switch (phase.id) {
    case 'engage': y += lift * smooth((phase.fraction - .5) * 2); forkTop = phase.fraction <= .5 ? lerp(d.start[1] - .01, d.start[1], smooth(phase.fraction * 2)) : y; oldCarrierX = x; break;
    case 'extract': x = lerp(d.start[0], d.extract_x, u); y += lift; forkTop = y; oldCarrierX = x; break;
    case 'bypass': x = d.extract_x; cradleY = lerp(d.start[1] - .02, d.start[1] + .025, smooth(phase.fraction / .6)); y = Math.max(d.start[1] + .02, cradleY); forkTop = lerp(d.start[1] + .02, d.start[1], smooth((phase.fraction - .6) / .2)); oldCarrierX = lerp(d.extract_x, d.extract_x + .5, smooth((phase.fraction - .8) / .2)); break;
    case 'raise': x = d.extract_x; z = d.corridor_z; y = lerp(d.start[1] + .025, d.travel_y, u); break;
    case 'travel': x = lerp(d.extract_x, d.pour_center_x, u); y = d.travel_y; z = d.corridor_z; break;
    case 'dock':
      x = d.pour_center_x;
      y = phase.fraction < .25 ? lerp(d.travel_y, d.travel_y + .10, smooth(phase.fraction * 4)) : phase.fraction > .75 ? lerp(d.travel_y + .10, d.travel_y, smooth((phase.fraction - .75) * 4)) : d.travel_y + .10;
      z = lerp(d.corridor_z, d.pour_z, smooth((phase.fraction - .25) * 2));
      break;
    case 'tilt': x = d.pour_center_x; y = d.travel_y; z = d.pour_z; angle = d.first_spill_angle_rad * u; break;
    case 'pour': x = d.pour_center_x; y = d.travel_y; z = d.pour_z; angle = lfTundishPourAngle(time); break;
    case 'drain': x = d.pour_center_x; y = d.travel_y; z = d.pour_z; angle = Math.PI / 2; break;
    case 'return-upright': x = d.pour_center_x; y = d.travel_y; z = d.pour_z; angle = Math.PI / 2 * (1 - u); break;
  }
  const carrierOwned = phase.id !== 'engage' && phase.id !== 'extract' && (phase.id !== 'bypass' || cradleY >= d.start[1] + .02);
  if (carrierOwned) cradleY = y;
  const leftDock = phase.id !== 'engage' || phase.fraction > .5;
  const owned = Boolean(state.bindingKey) && state.stage !== 'ready' && state.stage !== 'waiting-receipt';
  const departed = owned ? lfTundishDeparture(time) : 0;
  let lastArrivalEmission = LF_TUNDISH_POUR_START_S;
  if (time >= lfTundishArrivalTime(LF_TUNDISH_POUR_START_S + 8)) lastArrivalEmission += 8;
  else if (time > lfTundishArrivalTime(LF_TUNDISH_POUR_START_S)) {
    let lo = LF_TUNDISH_POUR_START_S, hi = Math.min(time, LF_TUNDISH_POUR_START_S + 8);
    for (let i = 0; i < 44; i++) { const mid = (lo + hi) / 2; if (lfTundishArrivalTime(mid) <= time) lo = mid; else hi = mid; }
    lastArrivalEmission = (lo + hi) / 2;
  }
  const received = owned ? lfTundishDeparture(lastArrivalEmission) : 0;
  const volumes = { lf: owned && leftDock ? 0 : state.bindingKey ? d.volume_m3 : 0, ladle: owned && leftDock ? d.volume_m3 - departed : 0, air: departed - received, tundish: received };
  return { phase: phase.id, phase_fraction: phase.fraction, position_m: [x, y, z] as const, angle_rad: angle, owned, carrier_owned: carrierOwned && owned, cradle_y: cradleY, fork_top_y: forkTop, old_carrier_x: oldCarrierX, volumes, departed_m3: departed, arrived_emission_s: lastArrivalEmission,
    handoff: state.stage === 'received' && state.status === 'finished' ? 'RECEIVED_LOCAL_DESIGN' as const : 'PENDING' as const };
}
export function startLfTundish(state: LfTundishState, admitted: boolean, phaseOnly = false): LfTundishState {
  if (!admitted || !state.bindingKey || state.stage === 'waiting-receipt' || state.status === 'running' || state.status === 'verifying' || state.status === 'finished') return state;
  return { ...state, stage: phaseAt(state.elapsed_s).id, status: 'running', stop_at_s: phaseOnly ? phaseAt(state.elapsed_s).end_s : null };
}
export const pauseLfTundish = (state: LfTundishState): LfTundishState => state.status === 'running' || state.status === 'verifying' ? { ...state, status: 'paused' } : state;
export function advanceLfTundish(state: LfTundishState, dt: number, token = { bindingKey: state.bindingKey, epoch: state.epoch }): LfTundishState {
  if (state.status !== 'running' || !Number.isFinite(dt) || dt <= 0 || token.bindingKey !== state.bindingKey || token.epoch !== state.epoch) return state;
  const limit = Math.min(LF_TUNDISH_DURATION_S, state.stop_at_s ?? Infinity), tolerance = 64 * Number.EPSILON * Math.max(1, limit);
  let elapsed = Math.min(limit, state.elapsed_s + dt), boundary = 0;
  for (const phase of LF_TUNDISH_PHASES) { boundary += phase.duration_s; if (boundary <= limit && Math.abs(elapsed - boundary) <= tolerance) { elapsed = boundary; break; } }
  return { ...state, elapsed_s: elapsed, stage: phaseAt(elapsed).id, status: elapsed === LF_TUNDISH_DURATION_S ? 'verifying' : elapsed === state.stop_at_s ? 'paused' : 'running', stop_at_s: elapsed === LF_TUNDISH_DURATION_S ? null : state.stop_at_s };
}
export function confirmLfTundish(state: LfTundishState, proof: { readonly bindingKey: string; readonly epoch: number; readonly received: boolean }): LfTundishState {
  return state.status === 'verifying' && state.elapsed_s === LF_TUNDISH_DURATION_S && proof.received && proof.bindingKey === state.bindingKey && proof.epoch === state.epoch ? { ...state, stage: 'received', status: 'finished' } : state;
}
