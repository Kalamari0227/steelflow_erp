import { BF_TRANSFER_CLOSED_STOP_S, BF_TRANSFER_DURATION_S } from './bfTransferMotion';

export type BFTransferState = {
  readonly time_s: number;
  readonly status: 'ready' | 'running' | 'paused' | 'gate_wait' | 'finished';
  readonly gate: 'closed' | 'cycle';
  readonly wait_observed: boolean;
};
export const initialBFTransferState = (): BFTransferState => ({ time_s: 0, status: 'ready', gate: 'closed', wait_observed: false });
export function startBFTransfer(state: BFTransferState): BFTransferState {
  if (state.status === 'finished') return state;
  return { ...state, status: state.gate === 'closed' && state.time_s >= BF_TRANSFER_CLOSED_STOP_S ? 'gate_wait' : 'running' };
}
export function pauseBFTransfer(state: BFTransferState): BFTransferState {
  return state.status === 'running' || state.status === 'gate_wait' ? { ...state, status: 'paused' } : state;
}
export function openBFTransferGate(state: BFTransferState): BFTransferState {
  if (state.status !== 'gate_wait' || !state.wait_observed || state.time_s !== BF_TRANSFER_CLOSED_STOP_S) return state;
  return { ...state, gate: 'cycle', status: 'running' };
}
export function advanceBFTransfer(state: BFTransferState, deltaS: number): BFTransferState {
  if (!Number.isFinite(deltaS) || deltaS < 0) throw new RangeError('고로 투입 재생 시각이 올바르지 않습니다.');
  if (state.status !== 'running') return state;
  const stop = state.gate === 'closed' ? BF_TRANSFER_CLOSED_STOP_S : BF_TRANSFER_DURATION_S;
  const time_s = Math.min(stop, state.time_s + deltaS), waiting = state.gate === 'closed' && time_s >= stop;
  return { ...state, time_s, status: time_s >= BF_TRANSFER_DURATION_S ? 'finished' : waiting ? 'gate_wait' : 'running', wait_observed: state.wait_observed || waiting };
}
