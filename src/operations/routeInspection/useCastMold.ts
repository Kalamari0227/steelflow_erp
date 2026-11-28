import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CastMoldAdmission, CastMoldOwner, CastMoldReceipt } from './castMoldBinding';
import { castMoldAdmissionReady, castMoldBindingKey } from './castMoldBinding';
import { lfTundishBindingKey } from './lfTundishBinding';
import { advanceCastMold, confirmCastMold, initialCastMoldState, pauseCastMold, startCastMold } from './castMoldState';
import type { CastMoldState, CastMoldView } from './castMoldState';

type Context = Omit<CastMoldAdmission, 'ready' | 'receipt'> & { readonly viewportReady: boolean; readonly onActivate: () => void };
export function useCastMold(context: Context) {
  const scope = `${context.tundishState.bindingKey}:${context.tundishState.epoch}`;
  const liveScope = useRef(scope), generation = useRef(0), commands = useRef(0); liveScope.current = scope;
  const [commandToken, setCommandToken] = useState(0), activation = useRef(context.onActivate); activation.current = context.onActivate;
  const [stored, setStored] = useState(() => ({ scope, state: initialCastMoldState() }));
  const [storedReceipt, setReceipt] = useState<{ readonly scope: string; readonly value: CastMoldReceipt } | null>(null), [error, setError] = useState('');
  const [view, setView] = useState<CastMoldView>('section'), [focused, setFocused] = useState(false);
  const upstreamReady = Boolean(context.tundishReceipt && context.tundishState.status === 'finished' && context.tundishState.stage === 'received' && context.tundishState.bindingKey === lfTundishBindingKey(context.tundishReceipt));
  const receipt = upstreamReady && storedReceipt?.scope === scope ? storedReceipt.value : null;
  const bindingKey = useMemo(() => receipt ? castMoldBindingKey(receipt) : '', [receipt]);
  const state = useMemo(() => stored.scope === scope && bindingKey && stored.state.bindingKey === bindingKey ? stored.state : initialCastMoldState('', stored.state.epoch + 1), [stored, scope, bindingKey]);
  const ready = useMemo(() => !error && castMoldAdmissionReady({ ...context, ready: context.viewportReady, receipt }), [error, context.viewportReady, context.tundishState, context.tundishReceipt, receipt]);
  const live = useRef({ ready, focused, view }); live.current = { ready, focused, view };
  const invalidateCommands = useCallback(() => { commands.current++; generation.current++; setCommandToken(commands.current); }, []);
  const setState = useCallback((change: (current: CastMoldState) => CastMoldState) => {
    setStored(current => { const key = liveScope.current, base = current.scope === key ? current.state : initialCastMoldState('', current.state.epoch + 1), next = change(base); return next === current.state && current.scope === key ? current : { scope: key, state: next }; });
  }, []);
  const owns = useCallback((owner: CastMoldOwner) => liveScope.current === scope && owner.tundishBindingKey === context.tundishState.bindingKey && owner.tundishEpoch === context.tundishState.epoch, [scope, context.tundishState.bindingKey, context.tundishState.epoch]);
  const onReceipt = useCallback((value: CastMoldReceipt | null, reason: string, owner: CastMoldOwner) => {
    if (!owns(owner)) return;
    setError(reason);
    if (!value) { if (!reason) setReceipt(null); setState(current => reason && current.status === 'finished' ? { ...current, stage: 'settle', status: 'paused' } : pauseCastMold(current)); return; }
    if (!castMoldAdmissionReady({ ...context, ready: context.viewportReady, receipt: value })) { setError('현재 턴디시 전량 수신·동일 용강·원본 몰드 계약이 일치하지 않습니다.'); setState(pauseCastMold); return; }
    setReceipt({ scope, value }); const key = castMoldBindingKey(value);
    setState(current => current.bindingKey === key ? current : initialCastMoldState(key, current.epoch + 1));
  }, [owns, scope, context.viewportReady, context.tundishState, context.tundishReceipt]);
  const onComplete = useCallback((proof: { readonly bindingKey: string; readonly epoch: number; readonly received: boolean }, owner: CastMoldOwner) => {
    if (owns(owner) && live.current.ready && live.current.focused && live.current.view !== 'source' && !document.hidden) setState(current => confirmCastMold(current, proof));
  }, [owns]);
  useEffect(() => { invalidateCommands(); setReceipt(null); setError(''); setFocused(false); setView('section'); setState(current => initialCastMoldState('', current.epoch + 1)); }, [scope]);
  useEffect(() => { if (!ready || !focused || view === 'source') setState(pauseCastMold); }, [ready, focused, view]);
  useEffect(() => {
    const hide = () => { if (document.hidden) { generation.current++; setState(pauseCastMold); } }, blur = () => { generation.current++; setState(pauseCastMold); };
    document.addEventListener('visibilitychange', hide); window.addEventListener('blur', blur);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('blur', blur); };
  }, []);
  useEffect(() => {
    if (!ready || !focused || view === 'source' || state.status !== 'running') return;
    const run = ++generation.current, token = { bindingKey: state.bindingKey, epoch: state.epoch }; let frame = 0, previous: number | null = null;
    const tick = (now: number) => {
      if (generation.current !== run || liveScope.current !== scope || !live.current.ready || !live.current.focused || live.current.view === 'source' || document.hidden) return;
      const dt = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      setState(current => advanceCastMold(current, dt, token)); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick); return () => { generation.current++; cancelAnimationFrame(frame); };
  }, [scope, ready, focused, view, state.status, state.epoch, state.bindingKey]);
  const request = useCallback((phaseOnly: boolean) => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || live.current.view === 'source' || !live.current.focused && state.stage !== 'ready' || document.hidden) return false;
    activation.current(); setFocused(true); setState(current => startCastMold(current, true, phaseOnly)); return true;
  }, [scope, commandToken, state.stage]);
  const start = useCallback(() => request(false), [request]), step = useCallback(() => request(true), [request]);
  const pause = useCallback(() => { generation.current++; setState(pauseCastMold); }, []);
  const leave = useCallback(() => { invalidateCommands(); setState(pauseCastMold); setFocused(false); }, []);
  const selectView = useCallback((next: CastMoldView) => { if (next === 'source') { invalidateCommands(); setState(pauseCastMold); } activation.current(); setView(next); setFocused(true); }, []);
  const reset = useCallback(() => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || document.hidden) return;
    invalidateCommands(); activation.current(); setFocused(true); setView('feed'); setState(current => initialCastMoldState(current.bindingKey, current.epoch + 1));
  }, [scope, commandToken]);
  return useMemo(() => ({ state, receipt, ready, focused, view, error, start, step, pause, reset, leave, selectView, onReceipt, onComplete }), [state, receipt, ready, focused, view, error, start, step, pause, reset, leave, selectView, onReceipt, onComplete]);
}
export type CastMoldController = ReturnType<typeof useCastMold>;

