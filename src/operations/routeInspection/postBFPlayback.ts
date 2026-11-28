import type { PostBFRecord } from './postBFRecord';

export const POST_BF_PHASES = [
  { id: 'landed', label: 'BF 착지 · 원본 노저', duration_s: 2 },
  { id: 'gate', label: 'BF 원본 장입 게이트', duration_s: 2 },
  { id: 'conversion', label: '공정 규칙 · ORE → HOT_METAL', duration_s: 6 },
  { id: 'drill', label: '원본 출선 드릴 동작', duration_s: 3 },
  { id: 'runner', label: '실제 러너 검사', duration_s: 3 },
  { id: 'exit', label: '출구 · 물리 경계', duration_s: 3 },
  { id: 'vehicle-reference', label: '토피도 원본 참조', duration_s: 3 },
  { id: 'bof-boundary', label: '다음 BOF · 인수 미확정', duration_s: 3 },
  { id: 'WAITING', label: '모의 인계 · BF 버퍼 대기', duration_s: 1 },
  { id: 'LOADING', label: '모의 인계 · 출발 크레인 적재', duration_s: 1 },
  { id: 'IN_TRANSIT', label: '모의 인계 · 토피도 운반', duration_s: 3 },
  { id: 'UNLOADING', label: '모의 인계 · 도착 크레인 하역', duration_s: 1 },
  { id: 'ARRIVED', label: '모의 인계 · BOF 입력 도착', duration_s: 2 },
] as const;
export type PostBFPhase = typeof POST_BF_PHASES[number]['id'];
export type PostBFState = {
  readonly time_s: number;
  readonly status: 'ready' | 'running' | 'paused' | 'boundary';
};
export type PostBFGuard = { readonly upstreamFinished: boolean; readonly sourceReady: boolean };
export const POST_BF_DURATION_S = POST_BF_PHASES.reduce((sum, phase) => sum + phase.duration_s, 0);
export function postBFPhases(record: PostBFRecord | null) {
  return POST_BF_PHASES.map(phase => ({ ...phase, duration_s: phase.id === 'conversion' ? record?.conversion.erp_duration_s ?? phase.duration_s : Math.max(phase.duration_s, (record?.custody.phases.find(row => row.status === phase.id)?.duration_ms ?? 0) / 1000) }));
}
export const postBFDuration = (record: PostBFRecord | null) => postBFPhases(record).reduce((sum, phase) => sum + phase.duration_s, 0);
export const initialPostBFState = (): PostBFState => ({ time_s: 0, status: 'ready' });
export function samplePostBF(timeS: number, record: PostBFRecord | null = null) {
  let start = 0;
  for (const phase of postBFPhases(record)) {
    const end = start + phase.duration_s;
    if (timeS < end || phase.id === 'ARRIVED') return { ...phase, elapsed_s: Math.max(0, Math.min(phase.duration_s, timeS - start)), start_s: start };
    start = end;
  }
  throw new RangeError('고로 후속 검사 단계가 없습니다.');
}
export function startPostBF(state: PostBFState, guard: PostBFGuard): PostBFState {
  if (!guard.upstreamFinished || !guard.sourceReady || state.status === 'boundary') return state;
  return { ...state, status: 'running' };
}
export function pausePostBF(state: PostBFState): PostBFState {
  return state.status === 'running' ? { ...state, status: 'paused' } : state;
}
export function advancePostBF(state: PostBFState, deltaS: number, record: PostBFRecord | null = null): PostBFState {
  if (!Number.isFinite(deltaS) || deltaS < 0) throw new RangeError('고로 후속 검사 시각이 올바르지 않습니다.');
  if (state.status !== 'running') return state;
  const duration = postBFDuration(record), time_s = Math.min(duration, state.time_s + deltaS);
  return { time_s, status: time_s === duration ? 'boundary' : 'running' };
}
export function inspectPostBFPhase(state: PostBFState, phaseId: PostBFPhase, record: PostBFRecord | null = null): PostBFState {
  if (state.status === 'ready') return state;
  let time_s = 0;
  for (const phase of postBFPhases(record)) {
    if (phase.id === phaseId) return { time_s, status: 'paused' };
    time_s += phase.duration_s;
  }
  return state;
}
