import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LfTundishAdmission, LfTundishOwner, LfTundishReceipt } from './lfTundishBinding';
import { lfTundishAdmissionReady, lfTundishBindingKey } from './lfTundishBinding';
import { lfRefiningBindingKey } from './lfRefiningBinding';
import { advanceLfTundish, confirmLfTundish, initialLfTundishState, pauseLfTundish, startLfTundish } from './lfTundishState';
import type { LfTundishState, LfTundishView } from './lfTundishState';

type Context = Omit<LfTundishAdmission, 'ready' | 'receipt'> & { readonly viewportReady: boolean; readonly onActivate: () => void };
export function useLfTundish(context: Context) {
  const scope = `${context.refiningState.bindingKey}:${context.refiningState.epoch}`;
  const liveScope = useRef(scope), generation = useRef(0), commands = useRef(0); liveScope.current = scope;
  const [commandToken, setCommandToken] = useState(0), activation = useRef(context.onActivate); activation.current = context.onActivate;
  const [stored, setStored] = useState(() => ({ scope, state: initialLfTundishState() }));
  const [storedReceipt, setReceipt] = useState<{ readonly scope: string; readonly value: LfTundishReceipt } | null>(null), [error, setError] = useState('');
  const [view, setView] = useState<LfTundishView>('follow'), [focused, setFocused] = useState(false);
  const upstreamReady = Boolean(context.refiningReceipt && context.refiningState.status === 'finished' && context.refiningState.stage === 'refined' && context.refiningState.bindingKey === lfRefiningBindingKey(context.refiningReceipt));
  const receipt = upstreamReady && storedReceipt?.scope === scope ? storedReceipt.value : null;
  const bindingKey = useMemo(() => receipt ? lfTundishBindingKey(receipt) : '', [receipt]);
  const state = useMemo(() => stored.scope === scope && bindingKey && stored.state.bindingKey === bindingKey ? stored.state : initialLfTundishState('', stored.state.epoch + 1), [stored, scope, bindingKey]);
  const ready = useMemo(() => !error && lfTundishAdmissionReady({ ...context, ready: context.viewportReady, receipt }), [error, context.viewportReady, context.refiningState, context.refiningReceipt, receipt]);
  const live = useRef({ ready, focused, view }); live.current = { ready, focused, view };
  const invalidateCommands = useCallback(() => { commands.current++; generation.current++; setCommandToken(commands.current); }, []);
  const setState = useCallback((change: (current: LfTundishState) => LfTundishState) => {
    setStored(current => { const key = liveScope.current, base = current.scope === key ? current.state : initialLfTundishState('', current.state.epoch + 1), next = change(base); return next === current.state && current.scope === key ? current : { scope: key, state: next }; });
  }, []);
  const owns = useCallback((owner: LfTundishOwner) => liveScope.current === scope && owner.refiningBindingKey === context.refiningState.bindingKey && owner.refiningEpoch === context.refiningState.epoch, [scope, context.refiningState.bindingKey, context.refiningState.epoch]);
  const onReceipt = useCallback((value: LfTundishReceipt | null, reason: string, owner: LfTundishOwner) => {
    if (!owns(owner)) return;
    setError(reason);
    if (!value) { if (!reason) setReceipt(null); setState(current => reason && current.status === 'finished' ? { ...current, stage: 'return-upright', status: 'paused' } : pauseLfTundish(current)); return; }
    if (!lfTundishAdmissionReady({ ...context, ready: context.viewportReady, receipt: value })) { setError('현재 정련 완료·동일 래들·원본 턴디시 계약이 일치하지 않습니다.'); setState(pauseLfTundish); return; }
    setReceipt({ scope, value }); const key = lfTundishBindingKey(value);
    setState(current => current.bindingKey === key ? current : initialLfTundishState(key, current.epoch + 1));
  }, [owns, scope, context.viewportReady, context.refiningState, context.refiningReceipt]);
  const onComplete = useCallback((proof: { readonly bindingKey: string; readonly epoch: number; readonly received: boolean }, owner: LfTundishOwner) => {
    if (owns(owner) && live.current.ready && live.current.focused && live.current.view !== 'source' && !document.hidden) setState(current => confirmLfTundish(current, proof));
  }, [owns]);
  useEffect(() => { invalidateCommands(); setReceipt(null); setError(''); setFocused(false); setView('follow'); setState(current => initialLfTundishState('', current.epoch + 1)); }, [scope]);
  useEffect(() => { if (!ready || !focused || view === 'source') setState(pauseLfTundish); }, [ready, focused, view]);
  useEffect(() => {
    const hide = () => { if (document.hidden) { generation.current++; setState(pauseLfTundish); } }, blur = () => { generation.current++; setState(pauseLfTundish); };
    document.addEventListener('visibilitychange', hide); window.addEventListener('blur', blur);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('blur', blur); };
  }, []);
  useEffect(() => {
    if (!ready || !focused || view === 'source' || state.status !== 'running') return;
    const run = ++generation.current, token = { bindingKey: state.bindingKey, epoch: state.epoch }; let frame = 0, previous: number | null = null;
    const tick = (now: number) => {
      if (generation.current !== run || liveScope.current !== scope || !live.current.ready || !live.current.focused || live.current.view === 'source' || document.hidden) return;
      const dt = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      setState(current => advanceLfTundish(current, dt, token)); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick); return () => { generation.current++; cancelAnimationFrame(frame); };
  }, [scope, ready, focused, view, state.status, state.epoch, state.bindingKey]);
  const request = useCallback((phaseOnly: boolean) => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || live.current.view === 'source' || !live.current.focused && state.stage !== 'ready' || document.hidden) return false;
    activation.current(); setFocused(true); setState(current => startLfTundish(current, true, phaseOnly)); return true;
  }, [scope, commandToken, state.stage]);
  const start = useCallback(() => request(false), [request]), step = useCallback(() => request(true), [request]);
  const pause = useCallback(() => { generation.current++; setState(pauseLfTundish); }, []);
  const leave = useCallback(() => { invalidateCommands(); setState(pauseLfTundish); setFocused(false); }, []);
  const selectView = useCallback((next: LfTundishView) => { if (next === 'source') { invalidateCommands(); setState(pauseLfTundish); } activation.current(); setView(next); setFocused(true); }, []);
  const reset = useCallback(() => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || document.hidden) return;
    invalidateCommands(); activation.current(); setFocused(true); setView('pickup'); setState(current => initialLfTundishState(current.bindingKey, current.epoch + 1));
  }, [scope, commandToken]);
  return { state, receipt, ready, focused, view, error, start, step, pause, reset, leave, selectView, onReceipt, onComplete };
}
export type LfTundishController = ReturnType<typeof useLfTundish>;
