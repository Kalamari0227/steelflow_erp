import { useCallback, useEffect, useState } from 'react';
import type { RouteTopology } from './routeTopology';
import { loadPostBFRecord } from './postBFRecord';
import type { PostBFRecord } from './postBFRecord';
import { advancePostBF, initialPostBFState, pausePostBF } from './postBFPlayback';

export function usePostBFPlayer(topology: RouteTopology, productId: string, upstreamFinished: boolean, viewportReady: boolean) {
  const [state, setState] = useState(initialPostBFState), [record, setRecord] = useState<PostBFRecord | null>(null);
  const [ready, setReady] = useState(false), [error, setError] = useState(''), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!upstreamFinished) return;
    let active = true;
    setError('');
    void loadPostBFRecord(topology, productId).then(value => {
      if (active) { setRecord(value); if (!value) setError('이 제품에는 출처로 확인된 BF 후속 공정이 없습니다.'); }
    }).catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : '고로 후속 자료를 확인하지 못했습니다.'); });
    return () => { active = false; };
  }, [topology, productId, upstreamFinished, attempt]);
  const onReady = useCallback((value: boolean, reason = '') => { setReady(value); if (!value) setState(pausePostBF); setError(reason); }, []);
  useEffect(() => { if (!viewportReady || !upstreamFinished) setState(pausePostBF); }, [viewportReady, upstreamFinished]);
  useEffect(() => {
    const hide = () => { if (document.hidden) setState(pausePostBF); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    if (state.status !== 'running' || !ready || !viewportReady || !upstreamFinished) return;
    let frame = 0, previous: number | null = null;
    const tick = (now: number) => {
      const delta = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      setState(current => advancePostBF(current, delta, record)); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [state.status, ready, viewportReady, upstreamFinished, record]);
  return { state, setState, record, ready: ready && viewportReady, error, onReady, retry: () => setAttempt(value => value + 1) };
}
