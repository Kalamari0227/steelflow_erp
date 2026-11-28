import { useEffect, useRef, useState } from 'react';

export type InspectorMode = 'idle' | 'running' | 'paused' | 'blocked' | 'complete';
export type InspectorTime = { mode: InspectorMode; elapsedMs: number; wallMs: number; cycle: number; durationMs: number };

/** Live wall time drives the existing 0..64 authorized family sample clock, at 1x. */
export function useInspectorClock(enabled: boolean, durationMs: number) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error('carbon:clock: authorized positive phase duration required');
  const live = useRef<InspectorTime>({ mode: 'idle', elapsedMs: 0, wallMs: performance.now(), cycle: 0, durationMs });
  const [time, setTime] = useState(live.current);
  useEffect(() => {
    if (!enabled) return;
    let frame = 0, publishedAt = 0;
    const tick = (now: number) => {
      const previous = live.current;
      const elapsedMs = previous.mode === 'running' ? Math.min(durationMs, previous.elapsedMs + Math.max(0, now - previous.wallMs)) : previous.elapsedMs;
      live.current = { ...previous, elapsedMs, wallMs: now, mode: elapsedMs === durationMs ? 'complete' : previous.mode };
      if (now - publishedAt >= 50 || live.current.mode !== previous.mode) { publishedAt = now; setTime(live.current); }
      frame = requestAnimationFrame(tick);
    };
    live.current = { ...live.current, wallMs: performance.now() };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [enabled, durationMs]);
  const act = (mode: InspectorMode) => {
    const now = performance.now(), old = live.current;
    const elapsedMs = old.mode === 'running' ? Math.min(durationMs, old.elapsedMs + now - old.wallMs) : old.elapsedMs;
    const reset = mode === 'idle' || mode === 'running' && (old.mode === 'idle' || old.mode === 'complete');
    live.current = { mode, elapsedMs: reset ? 0 : elapsedMs, wallMs: now, cycle: reset && mode === 'running' ? old.cycle + 1 : old.cycle, durationMs };
    setTime(live.current);
    return { before: old, after: live.current, acceptedAtWallMs: now };
  };
  return { time, index: Math.min(64, Math.floor(time.elapsedMs / durationMs * 64)), act };
}
