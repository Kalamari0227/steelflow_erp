import { useEffect, useRef, useState } from 'react';
import { prepareRouteTrace, traceCursorAt } from './routeTrace';
import type { TraceCursor, TracePathInput, TraceStatus } from './routeTrace';

export type RouteTraceControlsProps = {
  readonly selectionKey: string;
  readonly paths: readonly TracePathInput[];
  readonly onCursor: (cursor: TraceCursor | null) => void;
  readonly initialSpeedMPerS?: number;
};

function useTraceReducedMotion(): boolean {
  const [reduced,setReduced] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update(); query.addEventListener('change',update);
    return () => query.removeEventListener('change',update);
  },[]);
  return reduced;
}

export function RouteTraceControls(props: RouteTraceControlsProps) {
  return <TraceSelection key={JSON.stringify([props.selectionKey,props.paths])} {...props} />;
}

function TraceSelection(props: RouteTraceControlsProps) {
  const [pathId,setPathId] = useState(props.paths[0]?.id ?? '');
  const path = props.paths.find(row => row.id === pathId);
  const duplicateIds = new Set(props.paths.map(row => row.id)).size !== props.paths.length;
  const notify = useRef(props.onCursor);
  notify.current = props.onCursor;
  useEffect(() => { notify.current(null); return () => notify.current(null); },[]);
  return <section aria-label="경로 기하 검토 커서" className="route-trace-controls">
    <h3>실제 경로 따라가기 · 기하 검토 커서</h3>
    <p>원본 미터 좌표를 확인하는 검토용 커서입니다. 실제 화물·설비 이동이나 운송 속도를 나타내지 않습니다.</p>
    {props.paths.length > 1 && <label>따라갈 실제 부분 경로 <select aria-label="따라갈 실제 부분 경로" value={pathId} onChange={event => setPathId(event.target.value)}>{props.paths.map((row,index) => <option key={`${index}:${row.id}`} value={row.id}>{index+1}. {row.id}</option>)}</select></label>}
    {duplicateIds ? <p role="alert">부분 경로 식별자가 중복되어 커서를 시작할 수 없습니다.</p>
      : path ? <TracePlayer key={path.id} selectionKey={props.selectionKey} paths={props.paths} path={path} onCursor={props.onCursor} initialSpeedMPerS={props.initialSpeedMPerS} />
        : <p role="status">따라갈 실제 구간을 선택하세요. 연결 누락 사이에는 커서를 이동하지 않습니다.</p>}
  </section>;
}

function TracePlayer({selectionKey,path,onCursor,initialSpeedMPerS=5}: RouteTraceControlsProps & {readonly path: TracePathInput}) {
  const [prepared] = useState(() => prepareRouteTrace(path));
  const trace = prepared.status === 'ready' ? prepared.trace : null;
  const [status,setStatus] = useState<TraceStatus>('ready'), [speedText,setSpeedText] = useState(String(initialSpeedMPerS));
  const [snapshot,setSnapshot] = useState<TraceCursor | null>(null), [consent,setConsent] = useState(false);
  const reduced = useTraceReducedMotion(), allowed = !reduced || consent;
  const speed = Number(speedText), validSpeed = speed >= .01 && speed <= 1000 && Number.isFinite(speed) && !!trace && Number.isFinite(trace.length_m/speed);
  const distance = useRef(0), notify = useRef(onCursor);
  notify.current = onCursor;

  function publish(value: number, state: TraceStatus, previewSpeed = speed): void {
    if (!trace) return;
    const cursor = traceCursorAt(trace,selectionKey,value,previewSpeed,state);
    distance.current = cursor.distance_m; setSnapshot(cursor); notify.current(cursor);
  }

  useEffect(() => { notify.current(null); return () => notify.current(null); },[]);
  useEffect(() => {
    if (!trace || status !== 'running') return;
    if (!allowed || !validSpeed) { setStatus('paused'); publish(distance.current,'paused',snapshot?.previewSpeed_m_per_s ?? 5); return; }
    let active = true, frameId = 0;
    const initialDistance = distance.current, started = performance.now();
    const frame = (now: number) => {
      if (!active) return;
      const next = Math.min(trace.length_m,initialDistance+Math.max(0,now-started)*speed/1000);
      const nextStatus = next >= trace.length_m ? 'finished' : 'running';
      publish(next,nextStatus);
      if (nextStatus === 'finished') setStatus('finished');
      else frameId = requestAnimationFrame(frame);
    };
    frameId = requestAnimationFrame(frame);
    return () => { active = false; cancelAnimationFrame(frameId); };
  },[trace,status,speed,allowed,validSpeed]);

  useEffect(() => {
    const hide = () => {
      if (document.hidden && status === 'running') { setStatus('paused'); publish(distance.current,'paused'); }
    };
    document.addEventListener('visibilitychange',hide);
    return () => document.removeEventListener('visibilitychange',hide);
  },[status,trace,speed]);

  if (prepared.status === 'refused' || !trace) return <p role="alert" data-trace-status="refused">경로 따라가기 거부: {prepared.status === 'refused' ? prepared.detail : '유효한 경로 없음'}</p>;
  const current = snapshot ?? traceCursorAt(trace,selectionKey,0,validSpeed ? speed : 5,'ready');
  const pause = () => { setStatus('paused'); publish(distance.current,'paused'); };
  const start = () => {
    if (!allowed || !validSpeed) return;
    const value = status === 'finished' ? 0 : distance.current;
    publish(value,'running'); setStatus('running');
  };
  const reset = () => { distance.current = 0; setStatus('ready'); setSnapshot(null); notify.current(null); };
  const labels: Readonly<Record<TraceStatus,string>> = {ready:'시작 대기',running:'기하 커서 진행 중',paused:'일시정지',finished:'마지막 실제 좌표 도착'};
  return <>
    <label>기하 검토 미리보기 속도 (m/s) <input aria-label="기하 검토 미리보기 속도 (m/s)" type="number" min="0.01" max="1000" step="any" value={speedText} onChange={event => {
      const next = Number(event.target.value), valid = next >= .01 && next <= 1000 && Number.isFinite(next) && Number.isFinite(trace.length_m/next);
      if (snapshot && valid) { const state = status === 'running' ? 'paused' : status; setStatus(state); publish(distance.current,state,next); }
      else if (status === 'running') pause();
      setSpeedText(event.target.value);
    }} /></label>
    <p>미리보기 설정 속도 · 실제 운전 속도 아님. {validSpeed ? `전체 구간 예상 ${new Intl.NumberFormat('ko-KR',{maximumFractionDigits:2}).format(trace.length_m/speed)}초` : '0.01–1000 m/s 범위의 유한한 속도를 입력하세요.'}</p>
    {reduced && <label><input type="checkbox" aria-label="동작 줄이기 환경에서 커서 이동 허용" checked={consent} onChange={event => setConsent(event.target.checked)} />동작 줄이기 환경에서 기하 커서 이동 허용</label>}
    <div role="group" aria-label="경로 커서 재생 제어">
      {status === 'running' ? <button onClick={pause}>경로 따라가기 일시정지</button>
        : <button disabled={!allowed || !validSpeed} onClick={start}>{status === 'paused' ? '경로 따라가기 계속' : '경로 따라가기 시작'}</button>}
      <button onClick={reset}>경로 따라가기 초기화</button>
    </div>
    <p role="status" aria-live="polite">{labels[status]} · {trace.pathId}</p>
    <output aria-label="경로 커서 위치" aria-live="off" data-trace-status={status} data-trace-path-id={trace.pathId}
      data-trace-distance-m={current.distance_m} data-trace-edge-id={current.edgeId} data-trace-length-m={trace.length_m}
      data-trace-speed-m-per-s={current.previewSpeed_m_per_s} data-trace-duration-s={current.duration_s}
      data-trace-x={current.position_m[0]} data-trace-y={current.position_m[1]} data-trace-z={current.position_m[2]}>
      {current.distance_m.toFixed(3)} / {trace.length_m.toFixed(3)} m · [{current.position_m.map(value => value.toFixed(3)).join(', ')}] m
    </output>
  </>;
}
