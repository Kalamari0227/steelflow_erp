import { useEffect, useRef, useState } from 'react';
import { advanceTransfer, canCloseTransferGate, initialTransferState, pauseTransfer, resetTransfer, sampleTransfer, setTransferGate, startTransfer, transferDuration } from './chargeTransferMotion';
import type { TransferMotion, TransferMotionState, TransferSample } from './chargeTransferMotion';

export type TransferPlaybackSnapshot = { readonly selectionKey: string; readonly planId: string; readonly state: TransferMotionState; readonly sample: TransferSample };
type Props = { readonly plan: TransferMotion; readonly selectionKey: string; readonly onSample: (sample: TransferPlaybackSnapshot | null) => void };
const statusText = { ready: '출발 준비', running: '설계 표본 이동 중', paused: '일시정지', gate_wait: '닫힘 신호 · 운반대에서 투입 대기', finished: '설계 표본 도착' } as const;

export function ChargeTransferControls(props: Props) { return <SampleControls key={`${props.selectionKey}|${props.plan.id}`} {...props} />; }

function SampleControls({ plan, selectionKey, onSample }: Props) {
  const [state, setState] = useState(initialTransferState), [speed, setSpeed] = useState(5);
  const [reduced, setReduced] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [motionAllowed, setMotionAllowed] = useState(false);
  const notify = useRef(onSample); notify.current = onSample;
  const allowed = !reduced || motionAllowed;
  const sample = sampleTransfer(plan, state.time_s);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => { setReduced(query.matches); if (query.matches) setState(pauseTransfer); };
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    notify.current({ selectionKey, planId: plan.id, state, sample: sampleTransfer(plan, state.time_s) });
  }, [plan, selectionKey, state]);
  useEffect(() => () => notify.current(null), []);
  useEffect(() => {
    const hide = () => { if (document.hidden) setState(pauseTransfer); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    if (state.status !== 'running' || !allowed) return;
    let frame = 0, previous: number | null = null, stopped = false;
    const tick = (now: number) => {
      if (stopped) return;
      const delta = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000) * speed;
      previous = now;
      setState(current => advanceTransfer(plan, current, delta));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { stopped = true; cancelAnimationFrame(frame); };
  }, [plan, state.status, speed, allowed]);
  return <section className="route-trace-controls" aria-label="원료 이송 설계 표본 제어">
    <h3>작은 원료 표본 · 설계 기구 경로</h3>
    <p>표본 외곽 {plan.sample_size_m.map(value => Math.round(value * 1000)).join(' × ')} mm. 설계 시간축을 검토하는 시연이며 산업 운전·하중 정격·처리량·보관 인계 승인은 대기 중입니다.</p>
    {plan.closed_stop_s !== null && <div role="group" aria-label="설계 표본의 원본 CHARGE 게이트">
      <button data-transfer-gate="closed" aria-pressed={state.gate === 'closed'} disabled={!canCloseTransferGate(plan, state)} onClick={() => setState(current => setTransferGate(plan, current, 'closed'))}>닫힘 · 원본 0초</button>
      <button data-transfer-gate="open" aria-pressed={state.gate === 'open'} onClick={() => setState(current => setTransferGate(plan, current, 'open'))}>국소 열림 · 원본 1.5초</button>
    </div>}
    {state.status === 'gate_wait' && <p role="status">닫힌 장입기 신호로 새 운반대에서 투입 전 대기합니다. 열림을 선택하면 같은 위치·시각에서 이어갑니다.</p>}
    {!canCloseTransferGate(plan, state) && <p>표본이 게이트를 통과하는 동안 원본 1.5초 열림 자세를 유지합니다.</p>}
    {reduced && <label><input type="checkbox" checked={motionAllowed} onChange={event => { setMotionAllowed(event.target.checked); setState(pauseTransfer); }} />원료 표본 이동 허용</label>}
    <div role="group" aria-label="원료 표본 재생">
      <button data-transfer-action="play" disabled={!allowed || state.status === 'running' || state.status === 'gate_wait' || state.status === 'finished'} onClick={() => setState(current => startTransfer(plan, current))}>{state.status === 'paused' ? '표본 이동 계속' : '표본 이동 시작'}</button>
      <button data-transfer-action="pause" disabled={state.status !== 'running' && state.status !== 'gate_wait'} onClick={() => setState(pauseTransfer)}>표본 일시정지</button>
      <button data-transfer-action="reset" onClick={() => setState(resetTransfer)}>표본 처음 위치</button>
    </div>
    <label>표본 재생 시간 배율 <select aria-label="표본 재생 시간 배율" value={speed} onChange={event => { setState(pauseTransfer); setSpeed(Number(event.target.value)); }}>{[1, 2, 5, 10, 20].map(value => <option key={value} value={value}>{value}배</option>)}</select></label>
    <output aria-label="원료 표본 상태" data-transfer-status={state.status} data-transfer-time-s={state.time_s} data-transfer-plan-id={plan.id} data-transfer-gate={state.gate} data-transfer-position={JSON.stringify(sample.position_m)}>
      <strong>{statusText[state.status]}</strong> · {sample.phase}<br />설계 시각 {state.time_s.toFixed(2)} / {transferDuration(plan).toFixed(2)}초 · 화면 재생 약 {(transferDuration(plan) / speed).toFixed(1)}초<br />실제 좌표 [{sample.position_m.map(value => value.toFixed(4)).join(', ')}] m
    </output>
  </section>;
}
