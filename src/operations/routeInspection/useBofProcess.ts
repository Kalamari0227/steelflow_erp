import { useCallback, useEffect, useRef, useState } from 'react';
import { bofProcessAdmissionReady, bofProcessBindingKey } from './bofProcessBinding';
import type { BofProcessAdmission, BofProcessOwner, BofProcessReceipt } from './bofProcessBinding';
import { advanceBofProcess, initialBofProcessState, pauseBofProcess, resetBofProcess, setBofProcessGate, startBofProcess } from './bofProcessState';
import type { BofProcessState, BofProcessView } from './bofProcessState';

type Context = Omit<BofProcessAdmission, 'ready' | 'receipt'> & { readonly viewportReady: boolean; readonly contextKey: string };
export function useBofProcess(context: Context) {
  const scope = `${context.contextKey}:${context.tapping.epoch}:${context.torpedo.epoch}`, liveScope = useRef(scope), generation = useRef(0); liveScope.current = scope;
  const [stored, setStored] = useState(() => ({ scope, state: initialBofProcessState() })), [view, setView] = useState<BofProcessView>('source');
  const [storedReceipt, setReceipt] = useState<{ readonly scope: string; readonly value: BofProcessReceipt } | null>(null), [error, setError] = useState('');
  const receipt = storedReceipt?.scope === scope ? storedReceipt.value : null;
  const admission = { ...context, receipt, ready: context.viewportReady };
  const ready = bofProcessAdmissionReady(admission);
  const state = stored.scope === scope && receipt && stored.state.bindingKey === bofProcessBindingKey(receipt) ? stored.state : initialBofProcessState('', stored.state.epoch + 1);
  const setState = useCallback((change: (state: BofProcessState) => BofProcessState) => {
    setStored(current => {
      const key = liveScope.current, base = current.scope === key ? current.state : initialBofProcessState('', current.state.epoch + 1), next = change(base);
      return current.scope === key && next === current.state ? current : { scope: key, state: next };
    });
  }, []);
  const onReceipt = useCallback((value: BofProcessReceipt | null, reason: string, owner: BofProcessOwner) => {
    if (liveScope.current !== scope || owner.contextKey !== context.contextKey || owner.tappingEpoch !== context.tapping.epoch || owner.torpedoEpoch !== context.torpedo.epoch) return;
    setError(reason);
    if (!value) { setReceipt(null); setState(pauseBofProcess); return; }
    if (!bofProcessAdmissionReady({ ...context, receipt: value, ready: context.viewportReady })) { setReceipt(null); setError('동일 시료·빈 차 복귀·BOF 수신 영수증이 일치하지 않습니다.'); return; }
    setReceipt({ scope, value });
    const key = bofProcessBindingKey(value);
    setState(current => current.bindingKey === key ? current : initialBofProcessState(key, current.epoch + 1));
  }, [scope, context.contextKey, context.tapping, context.torpedo, context.binding, context.viewportReady]);
  useEffect(() => { setReceipt(null); setError(''); setView('source'); setState(current => initialBofProcessState('', current.epoch + 1)); }, [scope]);
  useEffect(() => { if (!ready || view === 'source') setState(pauseBofProcess); }, [ready, view]);
  useEffect(() => {
    const hide = () => { if (document.hidden) setState(pauseBofProcess); };
    document.addEventListener('visibilitychange', hide); return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    if (!ready || view === 'source' || state.status !== 'running') return;
    const run = ++generation.current, token = { epoch: state.epoch, bindingKey: state.bindingKey };
    let frame = 0, previous: number | null = null;
    const tick = (now: number) => {
      if (generation.current !== run || liveScope.current !== scope) return;
      const delta = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      setState(current => advanceBofProcess(current, delta, token)); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick); return () => { generation.current++; cancelAnimationFrame(frame); };
  }, [ready, view, state.status, state.epoch, state.bindingKey, scope]);
  return { state, view, receipt, ready, error, onReceipt,
    start: () => { if (ready) { setView(current => current === 'source' ? 'design' : current); setState(current => startBofProcess(current, ready)); } },
    pause: () => setState(pauseBofProcess),
    toggleGate: () => { if (view !== 'source') setState(current => setBofProcessGate(current, !current.gateOpen, ready)); },
    reset: () => { if (ready) { setState(current => resetBofProcess(current, true)); setView('design'); } },
    selectView: (next: BofProcessView) => { if (next === 'source') setState(pauseBofProcess); setView(next); },
  };
}
export type BofProcessController = ReturnType<typeof useBofProcess>;
