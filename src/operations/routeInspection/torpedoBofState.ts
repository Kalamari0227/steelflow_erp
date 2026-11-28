import type { BFTappingState } from './bfTappingState';
import { sampleBFTapping } from './bfTappingState';
import { sampleTorpedoBofMotion, TORPEDO_BOF_TRAVEL_S } from './torpedoBofMotion';

export const TORPEDO_BOF_TIMING = { discharge_s: 8, transit_s: 1.2 } as const;
export type TorpedoBofStage = 'waiting-load' | 'loaded' | 'outbound' | 'docked' | 'transfer' | 'return' | 'returned';
export type TorpedoBofView = 'overview' | 'follow' | 'discharge' | 'source';
export type TorpedoBofState = {
  readonly stage: TorpedoBofStage;
  readonly status: 'ready' | 'running' | 'paused' | 'finished';
  readonly epoch: number;
  readonly bindingKey: string;
  readonly motion_s: number;
  readonly transfer_s: number;
  readonly return_s: number;
  readonly gateOpen: boolean;
  readonly intervals: readonly { readonly start_s: number; readonly end_s: number | null }[];
};
export type TorpedoBofAdmission = {
  readonly tapping: BFTappingState;
  readonly bindingKey: string;
  readonly sourceReady: boolean;
  readonly hardwareReady: boolean;
};
export const initialTorpedoBofState = (bindingKey = '', epoch = 0): TorpedoBofState => ({ stage: 'waiting-load', status: 'ready', epoch, bindingKey, motion_s: 0, transfer_s: 0, return_s: 0, gateOpen: false, intervals: [] });
const unit = (value: number) => value >= 1 - 8 * Number.EPSILON ? 1 : Math.max(0, Math.min(1, value));
export function dischargedTorpedoBofAt(state: TorpedoBofState, timeS: number): number {
  return unit(state.intervals.reduce((sum, interval) => sum + Math.max(0, Math.min(timeS, interval.end_s ?? state.transfer_s) - interval.start_s), 0) / TORPEDO_BOF_TIMING.discharge_s);
}
export function sampleTorpedoBof(state: TorpedoBofState, receipt: number) {
  const departed = dischargedTorpedoBofAt(state, state.transfer_s), arrived = dischargedTorpedoBofAt(state, state.transfer_s - TORPEDO_BOF_TIMING.transit_s);
  const motion = sampleTorpedoBofMotion(state.stage === 'return' || state.stage === 'returned' ? TORPEDO_BOF_TRAVEL_S - state.return_s : state.motion_s);
  return { ...motion, stage: state.stage, gate: state.gateOpen ? 1 : 0, received: receipt, departed, arrived,
    quantities: { car: receipt - departed, transfer: departed - arrived, bof: arrived },
    cumulativeAt: (secondsAgo: number) => dischargedTorpedoBofAt(state, state.transfer_s - Math.max(0, secondsAgo)),
  };
}
export function torpedoBofDepartureReady(admission: TorpedoBofAdmission): boolean {
  const { tapping, sourceReady, hardwareReady, bindingKey } = admission, q = sampleBFTapping(tapping).quantities;
  return sourceReady && hardwareReady && bindingKey.length > 0 && tapping.status === 'finished' && !tapping.tapOpen && q.solid === 0 && q.molten === 0 && q.runner === 0 && q.falling === 0 && q.received === 1;
}
export function stageTorpedoBof(state: TorpedoBofState, admission: TorpedoBofAdmission): TorpedoBofState {
  if (state.bindingKey !== admission.bindingKey) return state.stage === 'waiting-load' ? initialTorpedoBofState(admission.bindingKey, state.epoch + 1) : pauseTorpedoBof(state);
  return state.stage === 'waiting-load' && torpedoBofDepartureReady(admission) ? { ...state, stage: 'loaded' } : state;
}
export function departTorpedoBof(state: TorpedoBofState, admission: TorpedoBofAdmission): TorpedoBofState {
  if (state.bindingKey !== admission.bindingKey || !torpedoBofDepartureReady(admission)) return state;
  return state.stage === 'loaded' ? { ...state, stage: 'outbound', status: 'running' } : state;
}
export function pauseTorpedoBof(state: TorpedoBofState): TorpedoBofState {
  return state.status === 'running' ? { ...state, status: 'paused' } : state;
}
export function resumeTorpedoBof(state: TorpedoBofState, admission: TorpedoBofAdmission): TorpedoBofState {
  return state.status === 'paused' && state.stage !== 'docked' && state.bindingKey === admission.bindingKey && torpedoBofDepartureReady(admission) ? { ...state, status: 'running' } : state;
}
export function setTorpedoBofGate(state: TorpedoBofState, open: boolean, dockReady: boolean): TorpedoBofState {
  if (!dockReady || state.motion_s !== TORPEDO_BOF_TRAVEL_S || state.stage !== 'docked' && state.stage !== 'transfer' || state.gateOpen === open || open && dischargedTorpedoBofAt(state, state.transfer_s) >= 1) return state;
  return { ...state, stage: 'transfer', status: state.stage === 'docked' ? 'running' : state.status, gateOpen: open, intervals: open ? [...state.intervals, { start_s: state.transfer_s, end_s: null }] : state.intervals.map(row => row.end_s === null ? { ...row, end_s: state.transfer_s } : row) };
}
export function advanceTorpedoBof(state: TorpedoBofState, elapsedS: number, token = { epoch: state.epoch, bindingKey: state.bindingKey }): TorpedoBofState {
  if (state.status !== 'running' || token.epoch !== state.epoch || token.bindingKey !== state.bindingKey || !Number.isFinite(elapsedS) || elapsedS <= 0) return state;
  switch (state.stage) {
    case 'outbound': {
      const time = Math.min(TORPEDO_BOF_TRAVEL_S, state.motion_s + elapsedS);
      return { ...state, motion_s: time, stage: time === TORPEDO_BOF_TRAVEL_S ? 'docked' : 'outbound', status: time === TORPEDO_BOF_TRAVEL_S ? 'paused' : 'running' };
    }
    case 'transfer': {
      if (!Number.isFinite(state.transfer_s + elapsedS)) return state;
      let next = { ...state, transfer_s: state.transfer_s + elapsedS };
      if (next.gateOpen && dischargedTorpedoBofAt(next, next.transfer_s) === 1) {
        const latest = next.intervals.at(-1);
        if (latest) {
          const end = latest.start_s + (1 - dischargedTorpedoBofAt(state, latest.start_s)) * TORPEDO_BOF_TIMING.discharge_s;
          next = { ...next, gateOpen: false, intervals: next.intervals.map(row => row.end_s === null ? { ...row, end_s: end } : row) };
        }
      }
      if (sampleTorpedoBof(next, 1).arrived < 1) return next;
      const finish = (next.intervals.at(-1)?.end_s ?? next.transfer_s) + TORPEDO_BOF_TIMING.transit_s;
      return advanceTorpedoBof({ ...next, stage: 'return', transfer_s: finish, gateOpen: false }, Math.max(0, next.transfer_s - finish), token);
    }
    case 'return': {
      const time = Math.min(TORPEDO_BOF_TRAVEL_S, state.return_s + elapsedS);
      return { ...state, return_s: time, stage: time === TORPEDO_BOF_TRAVEL_S ? 'returned' : 'return', status: time === TORPEDO_BOF_TRAVEL_S ? 'finished' : 'running' };
    }
    case 'waiting-load': case 'loaded': case 'docked': case 'returned': return state;
    default: return assertNever(state.stage);
  }
}
export function resetTorpedoBof(state: TorpedoBofState, admission: TorpedoBofAdmission): TorpedoBofState {
  return stageTorpedoBof(initialTorpedoBofState(admission.bindingKey, state.epoch + 1), admission);
}
function assertNever(value: never): never { throw new RangeError(`Unknown transport stage: ${String(value)}`); }
