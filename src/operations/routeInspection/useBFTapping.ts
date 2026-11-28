import { useCallback, useEffect, useRef, useState } from 'react';
import { advanceBFTapping, initialBFTappingState, pauseBFTapping, resetBFTapping, setBFTappingTap, startBFTapping } from './bfTappingState';
import type { BFTappingView } from './bfTappingState';

export type BFTappingBinding = { sample_uuid: string; parent_uuid: string | null; sample_id: string; source_bf_sha256: string; position_m: number[]; original_volume_m3: number };

export function useBFTapping(upstreamFinished: boolean, viewportReady: boolean, bindingKey: string) {
  const [state, setState] = useState(initialBFTappingState), [view, setView] = useState<BFTappingView>('overview');
  const [ready, setReady] = useState(false), [error, setError] = useState(''), [binding, setBinding] = useState<BFTappingBinding | null>(null);
  const currentKey = useRef(bindingKey), generation = useRef(0); currentKey.current = bindingKey;
  const onReady = useCallback((value: boolean, reason = '') => { if (currentKey.current !== bindingKey) return; setReady(value); setError(reason); if (!value) setState(pauseBFTapping); }, [bindingKey]);
  const onBinding = useCallback((value: BFTappingBinding | null) => { if (currentKey.current === bindingKey) setBinding(value); }, [bindingKey]);
  useEffect(() => { setState(resetBFTapping); setBinding(null); setReady(false); setView('overview'); }, [bindingKey]);
  useEffect(() => { if (!upstreamFinished || !viewportReady) setState(pauseBFTapping); }, [upstreamFinished, viewportReady]);
  useEffect(() => {
    const hide = () => { if (document.hidden) setState(pauseBFTapping); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    if (state.status !== 'running' || !ready || !viewportReady || !upstreamFinished || view === 'source') return;
    let frame = 0, previous: number | null = null;
    const epoch = state.epoch, run = ++generation.current;
    const tick = (now: number) => {
      if (generation.current !== run || currentKey.current !== bindingKey) return;
      const delta = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      setState(current => advanceBFTapping(current, delta, epoch)); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { generation.current++; cancelAnimationFrame(frame); };
  }, [state.status, state.epoch, ready, viewportReady, upstreamFinished, view, bindingKey]);
  const canStart = ready && viewportReady && upstreamFinished && binding !== null;
  return { state, view, ready: canStart, error, binding, onReady, onBinding,
    start: () => setState(current => startBFTapping(current, canStart)),
    pause: () => setState(pauseBFTapping),
    toggleTap: () => setState(current => setBFTappingTap(current, !current.tapOpen)),
    reset: () => setState(resetBFTapping),
    selectView: (next: BFTappingView) => { if (next === 'source') setState(pauseBFTapping); setView(next); },
  };
}
