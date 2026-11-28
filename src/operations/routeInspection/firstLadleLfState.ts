import { FIRST_LADLE_LF_DESIGN as d, FIRST_LADLE_LF_PHASES } from './firstLadleLfDesign';

export type FirstLadleLfPhase = typeof FIRST_LADLE_LF_PHASES[number]['id'];
export type FirstLadleLfView = 'follow' | 'route' | 'pickup' | 'dock' | 'source';
export type FirstLadleLfState = {
  readonly bindingKey: string;
  readonly epoch: number;
  readonly stage: 'waiting-receipt' | 'ready' | FirstLadleLfPhase | 'received';
  readonly status: 'ready' | 'running' | 'paused' | 'verifying' | 'finished';
  readonly elapsed_s: number;
  readonly stop_at_s: number | null;
};
export const FIRST_LADLE_LF_DURATION_S = FIRST_LADLE_LF_PHASES.reduce((sum, phase) => sum + phase.duration_s, 0);
export const initialFirstLadleLfState = (bindingKey = '', epoch = 0): FirstLadleLfState => ({ bindingKey, epoch, stage: bindingKey ? 'ready' : 'waiting-receipt', status: 'ready', elapsed_s: 0, stop_at_s: null });
const smooth = (value: number) => { const t = Math.max(0, Math.min(1, value)); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, fraction: number) => a + (b - a) * fraction;
function phaseAt(time: number) {
  let start = 0;
  for (const phase of FIRST_LADLE_LF_PHASES) {
    const end = start + phase.duration_s;
    if (time < end || phase.id === 'release') return { id: phase.id, start_s: start, end_s: end, fraction: smooth((time - start) / phase.duration_s) };
    start = end;
  }
  throw new RangeError('LF phase schedule is empty');
}
export function sampleFirstLadleLf(state: FirstLadleLfState, dockTop = d.cradle_top_y + d.dock_height) {
  const phase = phaseAt(state.elapsed_s), t = phase.fraction;
  let x: number = d.start_x, bottom: number = d.underside_y, forkTop: number = .475;
  switch (phase.id) {
    case 'engage': forkTop = lerp(.475, .48, t); break;
    case 'lift': bottom = lerp(.48, .50, t); forkTop = bottom; break;
    case 'travel': x = lerp(d.start_x, d.raise_x, t); bottom = .50; forkTop = bottom; break;
    case 'raise_for_dock': x = d.raise_x; bottom = lerp(.50, dockTop + .02, t); forkTop = bottom; break;
    case 'approach': x = lerp(d.raise_x, d.end_x, t); bottom = dockTop + .02; forkTop = bottom; break;
    case 'seat': x = d.end_x; bottom = lerp(dockTop + .02, dockTop, t); forkTop = bottom; break;
    case 'release': x = d.end_x; bottom = dockTop; forkTop = lerp(dockTop, dockTop - .01, t); break;
  }
  const owned = state.stage !== 'waiting-receipt' && state.stage !== 'ready', received = state.stage === 'received' && state.status === 'finished';
  return { phase: phase.id, phase_fraction: t, bowl_position_m: [x, bottom, d.z] as const, fork_top_m: forkTop,
    wheel_angle_rad: -(x - d.start_x) / d.wheel_radius, owned, volume_m3: state.bindingKey ? d.volume_m3 : 0,
    handoff: received ? 'RECEIVED_LOCAL_DESIGN' as const : 'PENDING' as const,
    quantities: { bof: 0, transit: 0, ladle: state.bindingKey && !received ? 1 : 0, lf: received ? 1 : 0 },
    support: phase.id === 'engage' && t < 1 ? 'BOF_FIXED_STAND' as const : phase.id === 'release' ? 'LF_NEW_DOCK' as const : 'NEW_CARRIER_FORKS' as const };
}
export function startFirstLadleLf(state: FirstLadleLfState, admitted: boolean, phaseOnly = false): FirstLadleLfState {
  if (!admitted || !state.bindingKey || state.stage === 'waiting-receipt' || state.status === 'running' || state.status === 'finished' || state.status === 'verifying') return state;
  return { ...state, stage: phaseAt(state.elapsed_s).id, status: 'running', stop_at_s: phaseOnly ? phaseAt(state.elapsed_s).end_s : null };
}
export const pauseFirstLadleLf = (state: FirstLadleLfState): FirstLadleLfState => state.status === 'running' || state.status === 'verifying' ? { ...state, status: 'paused' } : state;
export function advanceFirstLadleLf(state: FirstLadleLfState, dt: number, token = { bindingKey: state.bindingKey, epoch: state.epoch }): FirstLadleLfState {
  if (state.status !== 'running' || !Number.isFinite(dt) || dt <= 0 || token.bindingKey !== state.bindingKey || token.epoch !== state.epoch) return state;
  const limit = Math.min(FIRST_LADLE_LF_DURATION_S, state.stop_at_s ?? Infinity), tolerance = 64 * Number.EPSILON * Math.max(1, limit);
  let elapsed = Math.min(limit, state.elapsed_s + dt), boundary = 0;
  for (const phase of FIRST_LADLE_LF_PHASES) { boundary += phase.duration_s; if (boundary <= limit && Math.abs(elapsed - boundary) <= tolerance) { elapsed = boundary; break; } }
  if (elapsed === FIRST_LADLE_LF_DURATION_S) return { ...state, elapsed_s: elapsed, stage: 'release', status: 'verifying', stop_at_s: null };
  return { ...state, elapsed_s: elapsed, stage: phaseAt(elapsed).id, status: elapsed === state.stop_at_s ? 'paused' : 'running' };
}
export function confirmFirstLadleLf(state: FirstLadleLfState, proof: { readonly bindingKey: string; readonly epoch: number; readonly docked: boolean }): FirstLadleLfState {
  return state.status === 'verifying' && state.elapsed_s === FIRST_LADLE_LF_DURATION_S && proof.docked && proof.bindingKey === state.bindingKey && proof.epoch === state.epoch ? { ...state, stage: 'received', status: 'finished' } : state;
}
