import { BOF_PROCESS_DESIGN } from './bofProcessDesign';

export const BOF_PROCESS_TIMING = { process_s: 6, discharge_s: 8, transit_s: 1.2 } as const;
export type BofProcessStage = 'waiting-receipt' | 'ready' | 'processing' | 'processed' | 'discharging' | 'draining' | 'received';
export type BofProcessView = 'design' | 'outlet' | 'flow' | 'receiver' | 'source';
export type BofProcessState = {
  readonly bindingKey: string;
  readonly epoch: number;
  readonly stage: BofProcessStage;
  readonly status: 'ready' | 'running' | 'paused' | 'finished';
  readonly process_s: number;
  readonly flow_s: number;
  readonly gateOpen: boolean;
  readonly intervals: readonly { readonly start_s: number; readonly end_s: number | null }[];
};
export const initialBofProcessState = (bindingKey = '', epoch = 0): BofProcessState => ({ bindingKey, epoch, stage: bindingKey ? 'ready' : 'waiting-receipt', status: 'ready', process_s: 0, flow_s: 0, gateOpen: false, intervals: [] });
const unit = (value: number) => value >= 1 - 8 * Number.EPSILON ? 1 : Math.max(0, Math.min(1, value));
export function dischargedBofProcessAt(state: BofProcessState, timeS: number): number {
  return unit(state.intervals.reduce((sum, row) => {
    const end = row.end_s ?? state.flow_s, time = timeS >= end - 8 * Number.EPSILON * Math.max(1, Math.abs(end)) ? end : timeS;
    return sum + Math.max(0, Math.min(time, end) - row.start_s);
  }, 0) / BOF_PROCESS_TIMING.discharge_s);
}
export function sampleBofProcess(state: BofProcessState) {
  const departed = dischargedBofProcessAt(state, state.flow_s), arrived = dischargedBofProcessAt(state, state.flow_s - BOF_PROCESS_TIMING.transit_s);
  const receipt = state.bindingKey ? 1 : 0;
  return { form: state.process_s === BOF_PROCESS_TIMING.process_s ? 'LIQUID_STEEL' as const : 'HOT_METAL' as const, conversion: state.process_s / BOF_PROCESS_TIMING.process_s,
    departed, arrived, quantities: { bof: receipt - departed, transit: departed - arrived, ladle: arrived },
    cumulativeAt: (secondsAgo: number) => dischargedBofProcessAt(state, state.flow_s - Math.max(0, secondsAgo)) };
}
export function sampleBofProcessGate(state: BofProcessState, geometry: { readonly poolFloorY: number; readonly receiverFloorY: number; readonly thickness_m: number } = { poolFloorY: BOF_PROCESS_DESIGN.floor_y, receiverFloorY: BOF_PROCESS_DESIGN.receiver_floor_y, thickness_m: BOF_PROCESS_DESIGN.gate_thickness }) {
  const passageS = BOF_PROCESS_TIMING.transit_s * geometry.thickness_m / (geometry.poolFloorY - geometry.receiverFloorY);
  const passage = dischargedBofProcessAt(state, state.flow_s) - dischargedBofProcessAt(state, state.flow_s - passageS);
  return { requested_open: state.gateOpen, actual_open: state.gateOpen || passage > 0, closing_clearance: !state.gateOpen && passage > 0, passage_s: passageS, passage_quantity: passage, lower_transit_quantity: sampleBofProcess(state).quantities.transit - passage };
}
export function bofProcessGateCommandsReady(state: BofProcessState): boolean {
  return state.process_s === BOF_PROCESS_TIMING.process_s && state.stage !== 'received' && (state.status !== 'paused' || state.stage === 'processed');
}
export function startBofProcess(state: BofProcessState, admitted: boolean): BofProcessState {
  if (!admitted || !state.bindingKey || state.status === 'finished' || state.status === 'running') return state;
  switch (state.stage) {
    case 'ready': return { ...state, stage: 'processing', status: 'running' };
    case 'processing': case 'discharging': case 'draining': return { ...state, status: 'running' };
    case 'waiting-receipt': case 'processed': case 'received': return state;
    default: return assertNever(state.stage);
  }
}
export function pauseBofProcess(state: BofProcessState): BofProcessState {
  return state.status === 'running' ? { ...state, status: 'paused' } : state;
}
export function setBofProcessGate(state: BofProcessState, open: boolean, admitted: boolean): BofProcessState {
  if (!admitted || !bofProcessGateCommandsReady(state) || state.gateOpen === open || open && sampleBofProcess(state).departed === 1) return state;
  const entering = state.stage === 'processed';
  return { ...state, gateOpen: open, stage: open ? 'discharging' : 'draining', status: entering ? 'running' : state.status,
    intervals: open ? [...state.intervals, { start_s: state.flow_s, end_s: null }] : state.intervals.map(row => row.end_s === null ? { ...row, end_s: state.flow_s } : row) };
}
export function advanceBofProcess(state: BofProcessState, elapsedS: number, token = { epoch: state.epoch, bindingKey: state.bindingKey }): BofProcessState {
  if (state.status !== 'running' || state.epoch !== token.epoch || state.bindingKey !== token.bindingKey || !Number.isFinite(elapsedS) || elapsedS <= 0) return state;
  switch (state.stage) {
    case 'processing': {
      const time = Math.min(BOF_PROCESS_TIMING.process_s, state.process_s + elapsedS);
      return { ...state, process_s: time, stage: time === BOF_PROCESS_TIMING.process_s ? 'processed' : 'processing', status: time === BOF_PROCESS_TIMING.process_s ? 'paused' : 'running' };
    }
    case 'discharging': case 'draining': {
      if (!Number.isFinite(state.flow_s + elapsedS)) return state;
      let next = { ...state, flow_s: state.flow_s + elapsedS };
      if (next.gateOpen && sampleBofProcess(next).departed === 1) {
        const latest = next.intervals.at(-1);
        if (latest) {
          const end = latest.start_s + (1 - dischargedBofProcessAt(state, latest.start_s)) * BOF_PROCESS_TIMING.discharge_s;
          next = { ...next, gateOpen: false, stage: 'draining', intervals: next.intervals.map(row => row.end_s === null ? { ...row, end_s: end } : row) };
        }
      }
      const frame = sampleBofProcess(next), finish = (next.intervals.at(-1)?.end_s ?? next.flow_s) + BOF_PROCESS_TIMING.transit_s;
      if (frame.arrived === 1 && !sampleBofProcessGate(next).actual_open) return { ...next, flow_s: finish, stage: 'received', status: 'finished', gateOpen: false };
      if (!next.gateOpen && frame.quantities.transit === 0) return { ...next, flow_s: finish, stage: 'processed', status: 'paused' };
      return next;
    }
    case 'waiting-receipt': case 'ready': case 'processed': case 'received': return state;
    default: return assertNever(state.stage);
  }
}
export function resetBofProcess(state: BofProcessState, admitted: boolean): BofProcessState {
  return admitted ? initialBofProcessState(state.bindingKey, state.epoch + 1) : state;
}
function assertNever(value: never): never { throw new RangeError(`Unknown BOF stage: ${String(value)}`); }
