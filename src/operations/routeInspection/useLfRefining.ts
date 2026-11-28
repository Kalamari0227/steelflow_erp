import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LfRefiningAdmission, LfRefiningOwner, LfRefiningReceipt } from './lfRefiningBinding';
import { lfRefiningAdmissionReady, lfRefiningBindingKey } from './lfRefiningBinding';
import { firstLadleLfAdmissionReady, firstLadleLfBindingKey } from './firstLadleLfBinding';
import { advanceLfRefining, confirmLfRefining, initialLfRefiningState, pauseLfRefining, startLfRefining } from './lfRefiningState';
import type { LfRefiningState, LfRefiningView } from './lfRefiningState';

type Context = Omit<LfRefiningAdmission, 'ready' | 'receipt'> & { readonly viewportReady: boolean; readonly onActivate: () => void };
export function useLfRefining(context: Context) {
  const scope = `${context.bofState.bindingKey}:${context.bofState.epoch}:${context.lfState.bindingKey}:${context.lfState.epoch}`;
  const liveScope = useRef(scope), generation = useRef(0), commands = useRef(0); liveScope.current = scope;
  const [commandToken, setCommandToken] = useState(0), activation = useRef(context.onActivate); activation.current = context.onActivate;
  const [stored, setStored] = useState(() => ({ scope, state: initialLfRefiningState() }));
  const [storedReceipt, setReceipt] = useState<{ readonly scope: string; readonly value: LfRefiningReceipt } | null>(null), [error, setError] = useState('');
  const [view, setView] = useState<LfRefiningView>('sample'), [focused, setFocused] = useState(false);
  const upstreamReady = useMemo(() => firstLadleLfAdmissionReady({ ready: true, bofState: context.bofState, bofReceipt: context.bofReceipt, receipt: context.lfReceipt }) && context.lfState.stage === 'received' && context.lfState.status === 'finished' && Boolean(context.lfReceipt && context.lfState.bindingKey === firstLadleLfBindingKey(context.lfReceipt)), [context.bofState, context.bofReceipt, context.lfState, context.lfReceipt]);
  const receipt = upstreamReady && storedReceipt?.scope === scope ? storedReceipt.value : null;
  const bindingKey = useMemo(() => receipt ? lfRefiningBindingKey(receipt) : '', [receipt]);
  const state = useMemo(() => stored.scope === scope && bindingKey && stored.state.bindingKey === bindingKey ? stored.state : initialLfRefiningState('', stored.state.epoch + 1), [stored, scope, bindingKey]);
  const ready = useMemo(() => !error && lfRefiningAdmissionReady({ ...context, ready: context.viewportReady, receipt }), [error, context.viewportReady, context.bofState, context.bofReceipt, context.lfState, context.lfReceipt, receipt]);
  const live = useRef({ ready, focused, view }); live.current = { ready, focused, view };
  const invalidateCommands = useCallback(() => { commands.current++; generation.current++; setCommandToken(commands.current); }, []);
  const setState = useCallback((change: (current: LfRefiningState) => LfRefiningState) => {
    setStored(current => {
      const key = liveScope.current, base = current.scope === key ? current.state : initialLfRefiningState('', current.state.epoch + 1), next = change(base);
      return next === current.state && current.scope === key ? current : { scope: key, state: next };
    });
  }, []);
  const owns = useCallback((owner: LfRefiningOwner) => liveScope.current === scope && owner.lfBindingKey === context.lfState.bindingKey && owner.lfEpoch === context.lfState.epoch, [scope, context.lfState.bindingKey, context.lfState.epoch]);
  const onReceipt = useCallback((value: LfRefiningReceipt | null, reason: string, owner: LfRefiningOwner) => {
    if (!owns(owner)) return;
    setError(reason);
    if (!value) { if (!reason) setReceipt(null); setState(current => reason && current.status === 'finished' ? { ...current, stage: 'settle', status: 'paused' } : pauseLfRefining(current)); return; }
    if (!lfRefiningAdmissionReady({ ...context, ready: context.viewportReady, receipt: value })) { setError('현재 LF 안착·같은 8mL·원본 운동 영수증이 일치하지 않습니다.'); setState(pauseLfRefining); return; }
    setReceipt({ scope, value }); const key = lfRefiningBindingKey(value);
    setState(current => current.bindingKey === key ? current : initialLfRefiningState(key, current.epoch + 1));
  }, [owns, scope, context.viewportReady, context.bofState, context.bofReceipt, context.lfState, context.lfReceipt]);
  const onComplete = useCallback((proof: { readonly bindingKey: string; readonly epoch: number; readonly preserved: boolean }, owner: LfRefiningOwner) => {
    if (owns(owner) && live.current.ready && live.current.focused && live.current.view !== 'source' && !document.hidden) setState(current => confirmLfRefining(current, proof));
  }, [owns]);
  useEffect(() => { invalidateCommands(); setReceipt(null); setError(''); setFocused(false); setView('sample'); setState(current => initialLfRefiningState('', current.epoch + 1)); }, [scope]);
  useEffect(() => { if (!ready || !focused || view === 'source') setState(pauseLfRefining); }, [ready, focused, view]);
  useEffect(() => {
    const hide = () => { if (document.hidden) { generation.current++; setState(pauseLfRefining); } }, blur = () => { generation.current++; setState(pauseLfRefining); };
    document.addEventListener('visibilitychange', hide); window.addEventListener('blur', blur);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('blur', blur); };
  }, []);
  useEffect(() => {
    if (!ready || !focused || view === 'source' || state.status !== 'running') return;
    const run = ++generation.current, token = { bindingKey: state.bindingKey, epoch: state.epoch }; let frame = 0, previous: number | null = null;
    const tick = (now: number) => {
      if (generation.current !== run || liveScope.current !== scope || !live.current.ready || !live.current.focused || live.current.view === 'source' || document.hidden) return;
      const dt = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      setState(current => advanceLfRefining(current, dt, token)); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick); return () => { generation.current++; cancelAnimationFrame(frame); };
  }, [scope, ready, focused, view, state.status, state.epoch, state.bindingKey]);
  const request = useCallback((phaseOnly: boolean) => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || live.current.view === 'source' || !live.current.focused && state.stage !== 'ready' || document.hidden) return false;
    activation.current(); setFocused(true); setState(current => startLfRefining(current, true, phaseOnly)); return true;
  }, [scope, commandToken, state.stage]);
  const start = useCallback(() => request(false), [request]), step = useCallback(() => request(true), [request]);
  const pause = useCallback(() => { generation.current++; setState(pauseLfRefining); }, []);
  const leave = useCallback(() => { invalidateCommands(); setState(pauseLfRefining); setFocused(false); }, []);
  const selectView = useCallback((next: LfRefiningView) => { if (next === 'source') { invalidateCommands(); setState(pauseLfRefining); } activation.current(); setView(next); setFocused(true); }, []);
  const reset = useCallback(() => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || document.hidden) return;
    invalidateCommands(); activation.current(); setFocused(true); setView('sample'); setState(current => initialLfRefiningState(current.bindingKey, current.epoch + 1));
  }, [scope, commandToken]);
  return { state, receipt, ready, focused, view, error, start, step, pause, reset, leave, selectView, onReceipt, onComplete };
}
export type LfRefiningController = ReturnType<typeof useLfRefining>;
