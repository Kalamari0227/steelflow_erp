export const BF_TAPPING_TIMING = { heat_s: 2, melt_end_s: 8, discharge_s: 12, runner_s: 6, fall_s: .2 } as const;
export type BFTappingView = 'overview' | 'section' | 'material' | 'source';
export type BFTappingQuantities = { solid: number; molten: number; runner: number; falling: number; received: number };
export type BFTappingPhase = 'landed' | 'melting' | 'received' | 'residual-drain' | 'tapping' | 'closed-drain' | 'held-closed';
export type BFTappingFrame = { time_s: number; conversion: number; released: number; received: number; quantities: BFTappingQuantities; phase: BFTappingPhase; cumulativeAt: (secondsAgo: number) => number; outflowAt: (secondsAgo: number) => number };
export type BFTappingState = {
  status: 'ready' | 'running' | 'paused' | 'finished';
  time_s: number;
  epoch: number;
  tapOpen: boolean;
  intervals: readonly { start_s: number; end_s: number | null }[];
};
export const initialBFTappingState = (): BFTappingState => ({ status: 'ready', time_s: 0, epoch: 0, tapOpen: false, intervals: [] });
const unit = (value: number) => Math.max(0, Math.min(1, value));

export function releasedBFTappingAt(state: BFTappingState, timeS: number): number {
  if (!Number.isFinite(timeS)) return 0;
  const released = unit(state.intervals.reduce((sum, interval) => sum + Math.max(0, Math.min(timeS, interval.end_s ?? state.time_s) - interval.start_s), 0) / BF_TAPPING_TIMING.discharge_s);
  // Canonical start + remaining * 12, subtraction and division can round below 1.
  // Normalize only the four adjacent values below 1 (2 * EPSILON), in every query;
  // a real partial release such as 1 - 1e-9 must retain its molten inventory.
  return released >= 1 - 2 * Number.EPSILON ? 1 : released;
}

export function sampleBFTapping(state: BFTappingState): BFTappingFrame {
  const conversion = unit((state.time_s - BF_TAPPING_TIMING.heat_s) / (BF_TAPPING_TIMING.melt_end_s - BF_TAPPING_TIMING.heat_s));
  const released = releasedBFTappingAt(state, state.time_s);
  const runnerExit = releasedBFTappingAt(state, state.time_s - BF_TAPPING_TIMING.runner_s);
  const received = releasedBFTappingAt(state, state.time_s - BF_TAPPING_TIMING.runner_s - BF_TAPPING_TIMING.fall_s);
  const quantities: BFTappingQuantities = { solid: 1 - conversion, molten: conversion - released, runner: released - runnerExit, falling: runnerExit - received, received };
  const phase = state.status === 'ready' ? 'landed' : conversion < 1 ? 'melting' : received === 1 ? 'received' : released === 1 ? 'residual-drain' : state.tapOpen ? 'tapping' : quantities.runner + quantities.falling > 0 ? 'closed-drain' : 'held-closed';
  return { time_s: state.time_s, conversion, released, received, quantities, phase,
    cumulativeAt: (secondsAgo: number) => releasedBFTappingAt(state, state.time_s - Math.max(0, secondsAgo)),
    outflowAt: (secondsAgo: number) => {
      const time = state.time_s - Math.max(0, secondsAgo);
      return releasedBFTappingAt(state, time) < 1 && state.intervals.some(interval => time >= interval.start_s && time < (interval.end_s ?? Infinity)) ? 1 / BF_TAPPING_TIMING.discharge_s : 0;
    },
  };
}

export function startBFTapping(state: BFTappingState, ready: boolean): BFTappingState {
  return ready && (state.status === 'ready' || state.status === 'paused') ? { ...state, status: 'running' } : state;
}
export function pauseBFTapping(state: BFTappingState): BFTappingState {
  return state.status === 'running' ? { ...state, status: 'paused' } : state;
}
export function setBFTappingTap(state: BFTappingState, open: boolean): BFTappingState {
  if (state.status === 'ready' || state.status === 'finished' || state.time_s < BF_TAPPING_TIMING.melt_end_s || state.tapOpen === open || open && sampleBFTapping(state).released >= 1) return state;
  return { ...state, tapOpen: open, intervals: open ? [...state.intervals, { start_s: state.time_s, end_s: null }] : state.intervals.map(interval => interval.end_s === null ? { ...interval, end_s: state.time_s } : interval) };
}
export function advanceBFTapping(state: BFTappingState, elapsedS: number, epoch = state.epoch): BFTappingState {
  if (state.status !== 'running' || epoch !== state.epoch || !Number.isFinite(elapsedS) || elapsedS <= 0) return state;
  if (!Number.isFinite(state.time_s + elapsedS)) return state;
  let next = { ...state, time_s: state.time_s + elapsedS };
  if (sampleBFTapping(next).released >= 1 && next.tapOpen) {
    const latest = next.intervals.at(-1);
    if (latest) {
      const before = releasedBFTappingAt(state, latest.start_s);
      const end = latest.start_s + (1 - before) * BF_TAPPING_TIMING.discharge_s;
      next = { ...next, tapOpen: false, intervals: next.intervals.map(interval => interval.end_s === null ? { ...interval, end_s: end } : interval) };
    }
  }
  if (sampleBFTapping(next).received >= 1) return { ...next, status: 'finished', time_s: (next.intervals.at(-1)?.end_s ?? next.time_s) + BF_TAPPING_TIMING.runner_s + BF_TAPPING_TIMING.fall_s, tapOpen: false };
  return next;
}
export function resetBFTapping(state: BFTappingState): BFTappingState {
  return { ...initialBFTappingState(), epoch: state.epoch + 1 };
}
