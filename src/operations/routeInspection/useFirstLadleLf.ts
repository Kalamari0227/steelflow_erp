import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FirstLadleLfAdmission, FirstLadleLfOwner, FirstLadleLfReceipt } from './firstLadleLfBinding';
import { firstLadleLfAdmissionReady, firstLadleLfBindingKey } from './firstLadleLfBinding';
import { advanceFirstLadleLf, confirmFirstLadleLf, initialFirstLadleLfState, pauseFirstLadleLf, startFirstLadleLf } from './firstLadleLfState';
import type { FirstLadleLfState, FirstLadleLfView } from './firstLadleLfState';

type Context = Pick<FirstLadleLfAdmission, 'bofState' | 'bofReceipt'> & { readonly viewportReady: boolean; readonly onActivate?: () => void };
export function useFirstLadleLf(context: Context) {
  const scope = `${context.bofState.bindingKey}:${context.bofState.epoch}`, liveScope = useRef(scope), generation = useRef(0), commandGeneration = useRef(0); liveScope.current = scope;
  const [commandToken, setCommandToken] = useState(0), activation = useRef(context.onActivate); activation.current = context.onActivate;
  const invalidateCommands = useCallback(() => { commandGeneration.current++; setCommandToken(commandGeneration.current); }, []);
  const [stored, setStored] = useState(() => ({ scope, state: initialFirstLadleLfState() }));
  const [storedReceipt, setReceipt] = useState<{ readonly scope: string; readonly value: FirstLadleLfReceipt } | null>(null), [error, setError] = useState('');
  const [view, setView] = useState<FirstLadleLfView>('follow'), [focused, setFocused] = useState(false);
  const receipt = storedReceipt?.scope === scope ? storedReceipt.value : null;
  const state = useMemo(() => stored.scope === scope && receipt && stored.state.bindingKey === firstLadleLfBindingKey(receipt) ? stored.state : initialFirstLadleLfState('', stored.state.epoch + 1), [stored, scope, receipt]);
  const ready = !error && firstLadleLfAdmissionReady({ ready: context.viewportReady, bofState: context.bofState, bofReceipt: context.bofReceipt, receipt });
  const live = useRef({ ready, focused, view }); live.current = { ready, focused, view };
  const setState = useCallback((change: (state: FirstLadleLfState) => FirstLadleLfState) => {
    setStored(current => {
      const key = liveScope.current, base = current.scope === key ? current.state : initialFirstLadleLfState('', current.state.epoch + 1), next = change(base);
      return next === current.state && current.scope === key ? current : { scope: key, state: next };
    });
  }, []);
  const owns = useCallback((owner: FirstLadleLfOwner) => liveScope.current === scope && owner.processBindingKey === context.bofState.bindingKey && owner.bofEpoch === context.bofState.epoch, [scope, context.bofState.bindingKey, context.bofState.epoch]);
  const onReceipt = useCallback((value: FirstLadleLfReceipt | null, reason: string, owner: FirstLadleLfOwner) => {
    if (!owns(owner)) return;
    setError(reason);
    if (!value) { if (!reason) setReceipt(null); setState(pauseFirstLadleLf); return; }
    if (!firstLadleLfAdmissionReady({ ready: context.viewportReady, bofState: context.bofState, bofReceipt: context.bofReceipt, receipt: value })) { setError('동일 첫 래들·BOF 완료·원본 LF 접촉 영수증이 일치하지 않습니다.'); setState(pauseFirstLadleLf); return; }
    setReceipt({ scope, value }); const key = firstLadleLfBindingKey(value);
    setState(current => current.bindingKey === key ? current : initialFirstLadleLfState(key, current.epoch + 1));
  }, [owns, context.viewportReady, context.bofState, context.bofReceipt, scope]);
  const onDocked = useCallback((proof: { readonly bindingKey: string; readonly epoch: number; readonly docked: boolean }, owner: FirstLadleLfOwner) => {
    if (owns(owner) && live.current.ready && live.current.focused && live.current.view !== 'source' && !document.hidden) setState(current => confirmFirstLadleLf(current, proof));
  }, [owns]);
  useEffect(() => { invalidateCommands(); setReceipt(null); setError(''); setFocused(false); setView('follow'); setState(current => initialFirstLadleLfState('', current.epoch + 1)); }, [scope]);
  useEffect(() => { if (!ready || !focused || view === 'source') setState(pauseFirstLadleLf); }, [ready, focused, view]);
  useEffect(() => {
    const hide = () => { if (document.hidden) setState(pauseFirstLadleLf); }, blur = () => setState(pauseFirstLadleLf);
    document.addEventListener('visibilitychange', hide); window.addEventListener('blur', blur);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('blur', blur); };
  }, []);
  useEffect(() => {
    if (!ready || !focused || view === 'source' || state.status !== 'running') return;
    const run = ++generation.current, token = { bindingKey: state.bindingKey, epoch: state.epoch }; let frame = 0, previous: number | null = null;
    const tick = (now: number) => {
      if (generation.current !== run || liveScope.current !== scope) return;
      const dt = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      setState(current => advanceFirstLadleLf(current, dt, token)); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick); return () => { generation.current++; cancelAnimationFrame(frame); };
  }, [scope, ready, focused, view, state.status, state.epoch, state.bindingKey]);
  const request = useCallback((phaseOnly: boolean): boolean => {
    if (scope !== liveScope.current || commandToken !== commandGeneration.current || !live.current.ready || live.current.view === 'source' || !live.current.focused && state.stage !== 'ready' || document.hidden) return false;
    activation.current?.(); setFocused(true); setState(current => startFirstLadleLf(current, true, phaseOnly)); return true;
  }, [scope, commandToken, state.stage]);
  const start = useCallback(() => request(false), [request]), step = useCallback(() => request(true), [request]), pause = useCallback(() => setState(pauseFirstLadleLf), []);
  const leave = useCallback(() => { invalidateCommands(); setState(pauseFirstLadleLf); setFocused(false); }, []);
  const selectView = useCallback((next: FirstLadleLfView) => { if (next === 'source') { invalidateCommands(); setState(pauseFirstLadleLf); } activation.current?.(); setView(next); setFocused(true); }, []);
  return { state, view, focused, receipt, ready, error, onReceipt, onDocked,
    start, step, pause, leave, selectView,
  };
}
export type FirstLadleLfController = ReturnType<typeof useFirstLadleLf>;
