import { z } from 'zod';

const xyz = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const pose = z.object({ position_m: xyz, yaw_rad: z.number().finite(), size_m: xyz.refine(size => size.every(v => v > 0)).optional() });
export const transferMotionSchema = z.object({
  id: z.string().min(1),
  sample_size_m: xyz.refine(size => size.every(v => v > 0 && v <= .04), '대표 표본은 각 변 40mm 이하여야 합니다.'),
  closed_stop_s: z.number().finite().nonnegative().nullable(),
  frames: z.array(z.object({ time_s: z.number().finite().nonnegative(), sample_m: xyz, phase: z.string(), interpolation: z.enum(['linear', 'gravity']).default('linear'), parts: z.record(z.string(), pose) })).min(2),
}).superRefine((plan, context) => {
  const first = plan.frames[0], last = plan.frames.at(-1);
  if (first?.time_s !== 0 || !last || last.time_s <= 0) context.addIssue({ code: 'custom', message: '표본 시간축 시작·끝이 올바르지 않습니다.' });
  const ids = Object.keys(first?.parts ?? {}).sort().join('|');
  for (const [index, frame] of plan.frames.entries()) {
    if (index > 0 && frame.time_s <= (plan.frames[index - 1]?.time_s ?? Infinity)) context.addIssue({ code: 'custom', path: ['frames', index], message: '표본 단계의 시간이 증가하지 않습니다.' });
    if (Object.keys(frame.parts).sort().join('|') !== ids) context.addIssue({ code: 'custom', path: ['frames', index], message: '이동 기구의 단계별 자세가 누락되었습니다.' });
  }
  if (plan.closed_stop_s !== null && (!last || plan.closed_stop_s >= last.time_s)) context.addIssue({ code: 'custom', message: '게이트 대기 시점이 표본 경로 밖에 있습니다.' });
});
export type TransferMotion = z.infer<typeof transferMotionSchema>;
export type TransferGate = 'closed' | 'open';
export type TransferMotionStatus = 'ready' | 'running' | 'paused' | 'gate_wait' | 'finished';
export type TransferMotionState = { readonly time_s: number; readonly gate: TransferGate; readonly status: TransferMotionStatus };
export type TransferSample = { readonly position_m: readonly [number, number, number]; readonly phase: string; readonly parts: Readonly<Record<string, z.infer<typeof pose>>> };

export function initialTransferState(): TransferMotionState { return { time_s: 0, gate: 'closed', status: 'ready' }; }
export function transferDuration(plan: TransferMotion): number { return plan.frames.at(-1)?.time_s ?? 0; }
export function resetTransfer(state: TransferMotionState): TransferMotionState { return { ...state, time_s: 0, status: 'ready' }; }
export function pauseTransfer(state: TransferMotionState): TransferMotionState { return state.status === 'running' || state.status === 'gate_wait' ? { ...state, status: 'paused' } : state; }
export function startTransfer(plan: TransferMotion, state: TransferMotionState): TransferMotionState {
  if (state.status === 'finished') return state;
  return { ...state, status: state.gate === 'closed' && plan.closed_stop_s !== null && state.time_s >= plan.closed_stop_s ? 'gate_wait' : 'running' };
}
export function canCloseTransferGate(plan: TransferMotion, state: TransferMotionState): boolean {
  return plan.closed_stop_s === null || state.time_s <= plan.closed_stop_s || state.status === 'finished';
}
export function setTransferGate(plan: TransferMotion, state: TransferMotionState, gate: TransferGate): TransferMotionState {
  if (gate === 'closed' && !canCloseTransferGate(plan, state)) return state;
  return { ...state, gate, status: gate === 'open' && state.status === 'gate_wait' ? 'running' : state.status };
}
export function advanceTransfer(plan: TransferMotion, state: TransferMotionState, deltaS: number): TransferMotionState {
  if (state.status !== 'running') return state;
  if (!Number.isFinite(deltaS) || deltaS < 0) throw new RangeError('표본 시간 간격이 올바르지 않습니다.');
  const end = transferDuration(plan), limit = state.gate === 'closed' && plan.closed_stop_s !== null ? plan.closed_stop_s : end;
  const time = Math.min(limit, state.time_s + deltaS);
  return { ...state, time_s: time, status: time >= end ? 'finished' : time >= limit ? 'gate_wait' : 'running' };
}

const lerp = (from: readonly [number, number, number], to: readonly [number, number, number], fraction: number): [number, number, number] => [from[0] + (to[0] - from[0]) * fraction, from[1] + (to[1] - from[1]) * fraction, from[2] + (to[2] - from[2]) * fraction];
export function sampleTransfer(plan: TransferMotion, timeS: number): TransferSample {
  if (!Number.isFinite(timeS)) throw new RangeError('표본 시각이 올바르지 않습니다.');
  const time = Math.max(0, Math.min(transferDuration(plan), timeS));
  const exact = plan.frames.find(frame => frame.time_s === time);
  if (exact) return { position_m: exact.sample_m, phase: exact.phase, parts: exact.parts };
  const index = plan.frames.findIndex((frame, index) => index > 0 && frame.time_s >= time);
  const next = index < 0 ? plan.frames.at(-1) : plan.frames[index], previous = plan.frames[Math.max(0, index - 1)];
  if (!previous || !next) throw new RangeError('표본 단계가 없습니다.');
  const fraction = next.time_s === previous.time_s ? 0 : (time - previous.time_s) / (next.time_s - previous.time_s);
  const parts: Record<string, z.infer<typeof pose>> = {};
  for (const [id, a] of Object.entries(previous.parts)) {
    const b = next.parts[id];
    if (!b) throw new RangeError(`기구 자세가 누락되었습니다: ${id}`);
    parts[id] = { position_m: lerp(a.position_m, b.position_m, fraction), yaw_rad: a.yaw_rad + (b.yaw_rad - a.yaw_rad) * fraction, ...(a.size_m && b.size_m ? { size_m: lerp(a.size_m, b.size_m, fraction) } : {}) };
  }
  const sampleFraction = previous.interpolation === 'gravity' ? fraction * fraction : fraction;
  return { position_m: lerp(previous.sample_m, next.sample_m, sampleFraction), phase: fraction >= 1 ? next.phase : previous.phase, parts };
}
