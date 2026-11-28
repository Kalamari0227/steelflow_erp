import { transferDuration } from './chargeTransferMotion';
import type { TransferGate } from './chargeTransferMotion';
import type { FullOreMotion } from './fullOreMotion';

export type FullOreState = {
  readonly time_s: number;
  readonly gate: TransferGate;
  readonly status: 'ready' | 'running' | 'paused' | 'gate_wait' | 'finished' | 'cancelled';
  readonly wait_observed: boolean;
};

export function initialFullOreState(): FullOreState {
  return { time_s: 0, gate: 'closed', status: 'ready', wait_observed: false };
}

export function startFullOreJourney(plan: FullOreMotion, state: FullOreState): FullOreState {
  if (state.status === 'finished' || state.status === 'cancelled') return state;
  return { ...state, status: state.gate === 'closed' && plan.motion.closed_stop_s !== null && state.time_s >= plan.motion.closed_stop_s ? 'gate_wait' : 'running' };
}

export function pauseFullOreJourney(state: FullOreState): FullOreState {
  return state.status === 'running' || state.status === 'gate_wait' ? { ...state, status: 'paused' } : state;
}

export function cancelFullOreJourney(state: FullOreState): FullOreState {
  return state.status === 'finished' || state.status === 'cancelled' ? state : { ...state, status: 'cancelled' };
}

export function setFullOreGate(plan: FullOreMotion, state: FullOreState, gate: TransferGate): FullOreState {
  if (state.status === 'cancelled' || state.status === 'finished' || state.gate === gate) return state;
  const stop = plan.motion.closed_stop_s;
  if (stop === null) return state;
  if (gate === 'open') {
    if (state.status !== 'gate_wait' || !state.wait_observed || state.time_s !== stop) return state;
    return { ...state, gate, status: 'running' };
  }
  if (state.time_s > stop) return state;
  return { ...state, gate, status: state.time_s === stop && state.status === 'running' ? 'gate_wait' : state.status };
}

export function advanceFullOreJourney(plan: FullOreMotion, state: FullOreState, deltaS: number, speed = 1): FullOreState {
  if (!Number.isFinite(deltaS) || deltaS < 0 || !Number.isFinite(speed) || speed <= 0) throw new RangeError('전체 원료 재생 시간·속도가 올바르지 않습니다.');
  if (state.status !== 'running') return state;
  const end = transferDuration(plan.motion), stop = plan.motion.closed_stop_s;
  const limit = state.gate === 'closed' && stop !== null ? stop : end;
  const time_s = Math.min(limit, state.time_s + deltaS * speed);
  const waiting = state.gate === 'closed' && stop !== null && time_s >= stop;
  return { ...state, time_s, status: time_s >= end ? 'finished' : waiting ? 'gate_wait' : 'running', wait_observed: state.wait_observed || waiting };
}

export function fullOreSourceTime(state: FullOreState): 0 | 1.5 {
  return state.gate === 'open' ? 1.5 : 0;
}
