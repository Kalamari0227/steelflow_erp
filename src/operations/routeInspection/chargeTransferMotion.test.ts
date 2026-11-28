import { describe, expect, it } from 'vitest';
import { advanceTransfer, canCloseTransferGate, initialTransferState, pauseTransfer, resetTransfer, sampleTransfer, setTransferGate, startTransfer, transferMotionSchema } from './chargeTransferMotion';

const plan = transferMotionSchema.parse({ id: 'bounded-controller-fixture', sample_size_m: [.04, .04, .04], closed_stop_s: 6, frames: [
  { time_s: 0, sample_m: [0, 1, 0], phase: 'receive', parts: { lift: { position_m: [0, .9, 0], yaw_rad: 0 } } },
  { time_s: 2, sample_m: [0, 3, 0], phase: 'lift', parts: { lift: { position_m: [0, 2.9, 0], yaw_rad: 0 } } },
  { time_s: 4, sample_m: [2, 3, 0], phase: 'deliver', parts: { lift: { position_m: [0, 2.9, 0], yaw_rad: 0 } } },
  { time_s: 6, sample_m: [2, 2.34, 0], phase: 'gate', parts: { lift: { position_m: [0, 2.9, 0], yaw_rad: 0 } } },
  { time_s: 8, sample_m: [2, 1.52, 0], phase: 'landed', parts: { lift: { position_m: [0, 2.9, 0], yaw_rad: 0 } } },
] });

describe('qualified transfer sample time control', () => {
  it('holds the exact safe gate point indefinitely, then resumes from the same point when opened', () => {
    const waiting = advanceTransfer(plan, startTransfer(plan, initialTransferState()), 100);
    expect(waiting).toEqual({ time_s: 6, gate: 'closed', status: 'gate_wait' });
    expect(advanceTransfer(plan, waiting, 100)).toBe(waiting);
    const released = setTransferGate(plan, waiting, 'open');
    expect(released.time_s).toBe(waiting.time_s);
    expect(sampleTransfer(plan, released.time_s).position_m).toEqual([2, 2.34, 0]);
    const finished = advanceTransfer(plan, released, 100);
    expect(finished).toEqual({ time_s: 8, gate: 'open', status: 'finished' });
    expect(sampleTransfer(plan, finished.time_s).position_m).toEqual([2, 1.52, 0]);
  });

  it('keeps an explicitly paused gate wait paused when opened and resets only on explicit reset', () => {
    const waiting = advanceTransfer(plan, startTransfer(plan, initialTransferState()), 100);
    const opened = setTransferGate(plan, pauseTransfer(waiting), 'open');
    expect(advanceTransfer(plan, opened, 100)).toEqual({ time_s: 6, gate: 'open', status: 'paused' });
    expect(advanceTransfer(plan, startTransfer(plan, opened), .5).time_s).toBe(6.5);
    expect(resetTransfer(opened)).toEqual({ time_s: 0, gate: 'open', status: 'ready' });
  });

  it('refuses closing through a sample in transit and retains the moving carrier pose', () => {
    const open = setTransferGate(plan, initialTransferState(), 'open');
    const crossing = advanceTransfer(plan, startTransfer(plan, open), 7);
    expect(canCloseTransferGate(plan, crossing)).toBe(false);
    expect(setTransferGate(plan, crossing, 'closed')).toBe(crossing);
    expect(sampleTransfer(plan, 1)).toMatchObject({ position_m: [0, 2, 0], parts: { lift: { position_m: [0, 1.9, 0] } } });
  });
  it('uses the submitted gravity time law for the sample while moving parts remain linear', () => {
    const gravity = transferMotionSchema.parse({ ...plan, closed_stop_s: null, frames: [
      { time_s: 0, sample_m: [2, 10, 0], phase: 'drop', interpolation: 'gravity', parts: { leaf: { position_m: [0, 10, 0], yaw_rad: 0 } } },
      { time_s: 4, sample_m: [2, 2, 0], phase: 'landed', parts: { leaf: { position_m: [2, 10, 0], yaw_rad: 0 } } },
    ] });
    expect(sampleTransfer(gravity, 2)).toMatchObject({ position_m: [2, 8, 0], parts: { leaf: { position_m: [1, 10, 0] } } });
  });

  it.each([
    { ...plan, sample_size_m: [.041, .04, .04] },
    { ...plan, closed_stop_s: 9 },
    { ...plan, frames: plan.frames.map((frame, index) => index === 1 ? { ...frame, time_s: 0 } : frame) },
    { ...plan, frames: plan.frames.map((frame, index) => index === 1 ? { ...frame, parts: {} } : frame) },
  ])('rejects a malformed finite sample or incomplete motion timeline', input => {
    expect(transferMotionSchema.safeParse(input).success).toBe(false);
  });
});
