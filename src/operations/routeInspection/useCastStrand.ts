import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { castStrandG08ObservationKey, castStrandG08ObservationMatches, castStrandG08ReadyObservation, castStrandG08SupportMatches, confirmCastStrandG08, invalidateCastStrandG08Support, compactCastStrandG08Display, retainCastStrandG08Display, snapshotCastStrandG08Observation, startCastStrandG08 } from './castStrandG08State';
import type { CastStrandG08Observation, CastStrandInstallationProfile } from './castStrandG08State';
import { castMoldBindingKey } from './castMoldBinding';
import { castStrandAdmissionReady, castStrandBindingKey } from './castStrandBinding';
import type { CastStrandAdmission, CastStrandOwner, CastStrandReceipt } from './castStrandBinding';
import { advanceCastStrand, confirmCastStrand, initialCastStrandState, pauseCastStrand, startCastStrand, startCastStrandPostFinish, startCastStrandReceiverGuide } from './castStrandState';
import type { CastStrandCompletionProof, CastStrandState, CastStrandView } from './castStrandState';

type Context = Omit<CastStrandAdmission, 'ready' | 'receipt'> & { readonly viewportReady: boolean; readonly onActivate: () => void };
export function useCastStrand(context: Context) {
  const [installationProfile, setInstallationProfile] = useState<CastStrandInstallationProfile>('native-v5');
  const profileRef = useRef(installationProfile); profileRef.current = installationProfile;
  const initialState = useCallback((key = '', epoch = 0) => initialCastStrandState(key, epoch, profileRef.current), []);
  const installationScope = `${context.moldState.bindingKey}:${context.moldState.epoch}`, installationBound = useRef<string | null>(null);
  const scope = `${installationScope}:${installationProfile}`, liveScope = useRef(scope); liveScope.current = scope;
  const generation = useRef(0), commands = useRef(0), activation = useRef(context.onActivate); activation.current = context.onActivate;
  const [commandToken, setCommandToken] = useState(0), [stored, setStored] = useState(() => ({ scope, state: initialState() }));
  const [storedReceipt, setReceipt] = useState<{ readonly scope: string; readonly value: CastStrandReceipt } | null>(null), [error, setError] = useState('');
  const [view, setView] = useState<CastStrandView>('follow'), [focused, setFocused] = useState(false), [sourceTime_s, setSourceTime] = useState(0), [sourcePlaying, setSourcePlaying] = useState(false);
  const upstreamReady = Boolean(context.moldReceipt && context.moldState.status === 'finished' && context.moldState.stage === 'received' && context.moldState.bindingKey === castMoldBindingKey(context.moldReceipt));
  const receipt = upstreamReady && storedReceipt?.scope === scope ? storedReceipt.value : null;
  const bindingKey = useMemo(() => receipt ? castStrandBindingKey(receipt) : '', [receipt]);
  const state = useMemo(() => stored.scope === scope && bindingKey && stored.state.bindingKey === bindingKey ? stored.state : initialState('', stored.state.epoch + 1), [stored, scope, bindingKey]);
  const admitted = useMemo(() => castStrandAdmissionReady({ ...context, ready: context.viewportReady, receipt }), [context.viewportReady, context.moldState, context.moldReceipt, receipt]);
  const ready = !error && admitted;
  const installationLocked = Boolean(storedReceipt?.scope === scope || installationBound.current === installationScope);
  const live = useRef({ ready, admitted, focused, view, state, installationLocked, installationScope }); live.current = { ready, admitted, focused, view, state, installationLocked, installationScope };
  const applied = useRef<CastStrandState | null>(null);
  const lastDisplay = useRef<CastStrandG08Observation | null>(null);
  const physical = useRef<{ readonly state: CastStrandState; readonly observation: CastStrandG08Observation | null; readonly key: string } | null>(null);
  const [observedG08, setObservedG08] = useState<typeof physical.current>(null);
  const publication = useRef({ state: null as CastStrandState | null, key: '' });
  const [g08PreparationError, setG08PreparationError] = useState('');
  const executionAllowed = useCallback(() => liveScope.current === scope && live.current.ready && live.current.focused && live.current.view !== 'source' && !document.hidden, [scope]);
  const pauseApplied = useCallback((current: CastStrandState): CastStrandState => {
    const previous = applied.current;
    const pending = current.status === 'running' || current.status === 'verifying' || current.post_finish.status === 'running' || current.post_finish.status === 'verifying'
      || current.receiver_guide.status === 'running' || current.receiver_guide.status === 'verifying' || current.g08_receiver.status === 'running' || current.g08_receiver.status === 'verifying';
    const base = pending && previous?.bindingKey === current.bindingKey && previous.epoch === current.epoch ? previous : current;
    const terminal = base.installation_profile === 'original-guide-only' ? confirmCastStrandG08(base, lastDisplay.current) : base;
    return retainCastStrandG08Display(pauseCastStrand(terminal), lastDisplay.current);
  }, []);
  const invalidate = useCallback(() => { commands.current++; generation.current++; setCommandToken(commands.current); setSourcePlaying(false); }, []);
  const setState = useCallback((change: (current: CastStrandState) => CastStrandState) => {
    setStored(current => { const key = liveScope.current, base = current.scope === key ? current.state : initialState('', current.state.epoch + 1), next = change(base); return next === current.state && current.scope === key ? current : { scope: key, state: next }; });
  }, []);
  const onApplied = useCallback((value: CastStrandState, observation: CastStrandG08Observation | null = null, preparationError = '') => {
    if (value !== live.current.state || liveScope.current !== scope || !executionAllowed() && !(value.g08_receiver.status !== 'idle' && observation === null && preparationError)) return;
    if (value.g08_receiver.status !== 'idle' && (!castStrandG08ReadyObservation(value, observation) || observation.physical_support_verified !== true || !castStrandG08SupportMatches(value, observation))) {
      lastDisplay.current = null; invalidate(); setError('G08 실제 시편·프로그램·사전검증 영수증이 현재 상태와 일치하지 않습니다. 마지막 확인된 지지 자세를 유지합니다.');
      setState(current => invalidateCastStrandG08Support(pauseApplied(current))); return;
    }
    applied.current = value;
    const actual = castStrandG08ObservationMatches(value, observation) ? observation : null;
    const key = castStrandG08ObservationKey(actual);
    const accepted = { state: value, key, observation: physical.current?.key === key ? physical.current.observation : snapshotCastStrandG08Observation(actual) };
    physical.current = accepted;
    if (value.g08_receiver.status !== 'idle' && actual?.physical_support_verified === true) {
      const display = compactCastStrandG08Display(actual);
      if (castStrandG08ObservationKey(lastDisplay.current) !== castStrandG08ObservationKey(display)) lastDisplay.current = display;
      setState(current => executionAllowed() && current === value ? retainCastStrandG08Display(current, lastDisplay.current) : current);
    }
    if (publication.current.key !== key || key && publication.current.state !== value) {
      publication.current = { state: value, key }; setObservedG08(accepted);
    }
    setG08PreparationError(current => current === preparationError ? current : preparationError);
  }, [scope, executionAllowed, invalidate, setState, pauseApplied]);
  const owns = useCallback((owner: CastStrandOwner) => liveScope.current === scope && owner.moldBindingKey === context.moldState.bindingKey && owner.moldEpoch === context.moldState.epoch, [scope, context.moldState.bindingKey, context.moldState.epoch]);
  const onReceipt = useCallback((value: CastStrandReceipt | null, reason: string, owner: CastStrandOwner) => {
    if (!owns(owner)) return; setError(reason);
    if (!value) {
      invalidate(); if (!reason) { lastDisplay.current = null; setReceipt(null); }
      setState(current => {
        const supported = applied.current;
        const held = retainCastStrandG08Display(pauseApplied(reason && supported?.bindingKey === current.bindingKey && supported.epoch === current.epoch ? supported : current), reason ? lastDisplay.current : null);
        return !lastDisplay.current ? invalidateCastStrandG08Support(held) : held;
      }); return;
    }
    if (!castStrandAdmissionReady({ ...context, ready: context.viewportReady, receipt: value })) { lastDisplay.current = null; invalidate(); setError('현재 몰드 실제 수신·동일 시편·원본 롤 계약이 일치하지 않습니다.'); setState(pauseApplied); return; }
    installationBound.current = installationScope; setReceipt({ scope, value }); const key = castStrandBindingKey(value); setState(current => current.bindingKey === key ? current : initialState(key, current.epoch + 1));
  }, [owns, scope, context.viewportReady, context.moldState, context.moldReceipt]);
  const onComplete = useCallback((proof: CastStrandCompletionProof, owner: CastStrandOwner) => {
    if (!owns(owner) || !executionAllowed()) return;
    const run = generation.current;
    setState(current => run === generation.current && owns(owner) && executionAllowed() && applied.current === current ? confirmCastStrand(current, proof) : current);
  }, [owns, executionAllowed]);
  useEffect(() => { invalidate(); lastDisplay.current = null; applied.current = null; physical.current = null; setObservedG08(null); publication.current = { state: null, key: '' }; setG08PreparationError(''); setReceipt(null); setError(''); setFocused(false); setView('follow'); setSourceTime(0); setState(current => initialState('', current.epoch + 1)); }, [scope]);
  useEffect(() => { if (!ready || !focused || view === 'source') { invalidate(); setState(pauseApplied); } if (!ready || !focused || view !== 'source') setSourcePlaying(false); }, [ready, focused, view]);
  useEffect(() => {
    const stop = () => { invalidate(); setState(pauseApplied); }, hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide); window.addEventListener('blur', stop);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('blur', stop); };
  }, []);
  useEffect(() => {
    if (!ready || !focused || view === 'source' || state.status !== 'running' && state.post_finish.status !== 'running' && state.receiver_guide.status !== 'running' && state.g08_receiver.status !== 'running') return;
    const run = ++generation.current, token = { bindingKey: state.bindingKey, epoch: state.epoch }; let frame = 0, previous: number | null = null, pendingSeconds = 0;
    const tick = (now: number) => {
      if (generation.current !== run || liveScope.current !== scope || !live.current.ready || !live.current.focused || live.current.view === 'source' || document.hidden) return;
      const dt = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      // G08 publishes at most20 requested poses/s. Waiting for real presentation never accrues catch-up time.
      let step = dt;
      if (live.current.state.g08_receiver.status === 'running') {
        if (applied.current !== live.current.state) { pendingSeconds = 0; frame = requestAnimationFrame(tick); return; }
        pendingSeconds = Math.min(.1, pendingSeconds + dt);
        if (pendingSeconds < .05) { frame = requestAnimationFrame(tick); return; }
        step = pendingSeconds; pendingSeconds = 0;
      }
      // Recheck when React executes the queued update, after possible focus/reset invalidation.
      setState(current => {
        if (generation.current !== run || !executionAllowed() || current !== live.current.state) return current;
        if ((current.receiver_guide.status === 'running' || current.g08_receiver.status === 'running') && applied.current !== current) return current;
        return advanceCastStrand(current, step, token);
      }); frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick); return () => { generation.current++; cancelAnimationFrame(frame); };
  }, [scope, ready, focused, view, state.status, state.post_finish.status, state.receiver_guide.status, state.g08_receiver.status, state.epoch, state.bindingKey, executionAllowed]);
  useEffect(() => {
    if (!sourcePlaying || !ready || !focused || view !== 'source') return;
    const command = commands.current; let frame = 0, previous: number | null = null, valid = true;
    const tick = (now: number) => { if (!valid || commands.current !== command || document.hidden || liveScope.current !== scope || live.current.view !== 'source' || !live.current.focused) return; const dt = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now; setSourceTime(current => valid && commands.current === command && !document.hidden && liveScope.current === scope && live.current.ready && live.current.focused && live.current.view === 'source' ? (current + dt) % 3 : current); frame = requestAnimationFrame(tick); };
    frame = requestAnimationFrame(tick); return () => { valid = false; cancelAnimationFrame(frame); };
  }, [scope, sourcePlaying, ready, focused, view]);
  const request = useCallback((phaseOnly: boolean) => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || live.current.view === 'source' || !live.current.focused && state.stage !== 'ready' || document.hidden) return false;
    activation.current(); setFocused(true); const run = generation.current; setState(current => run === generation.current && live.current.ready && live.current.view !== 'source' && !document.hidden ? startCastStrand(current, true, phaseOnly) : current); return true;
  }, [scope, commandToken, state.stage]);
  const start = useCallback(() => request(false), [request]), step = useCallback(() => request(true), [request]);
  const startPostFinish = useCallback(() => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || !live.current.focused || live.current.view === 'source' || document.hidden) return false;
    const run = generation.current; setState(current => run === generation.current && executionAllowed() ? startCastStrandPostFinish(current, true) : current); return true;
  }, [scope, commandToken, executionAllowed]);
  const startReceiverGuide = useCallback(() => {
    if (scope !== liveScope.current || commandToken !== commands.current || !live.current.ready || !live.current.focused || live.current.view === 'source' || document.hidden) return false;
    const run = generation.current; setState(current => run === generation.current && executionAllowed() ? startCastStrandReceiverGuide(current, true) : current); return true;
  }, [scope, commandToken, executionAllowed]);
  const startG08Receiver = useCallback(() => {
    if (commandToken !== commands.current || !executionAllowed()) return false;
    const run = generation.current;
    setState(current => run === generation.current && executionAllowed() && physical.current?.state === current
      ? startCastStrandG08(current, true, physical.current.observation) : current);
    return true;
  }, [commandToken, executionAllowed]);
  const pause = useCallback(() => { invalidate(); setState(pauseApplied); }, []);
  const leave = useCallback(() => { invalidate(); setState(pauseApplied); setFocused(false); }, []);
  const selectView = useCallback((next: CastStrandView) => { if (next === 'source') { invalidate(); setState(pauseApplied); } else setSourcePlaying(false); activation.current(); setView(next); setFocused(true); }, []);
  const reset = useCallback(() => { if (scope !== liveScope.current || commandToken !== commands.current || !live.current.admitted || document.hidden) return; invalidate(); lastDisplay.current = null; setError(''); activation.current(); setFocused(true); setView('mold'); setSourceTime(0); setState(current => initialState(current.bindingKey, current.epoch + 1)); }, [scope, commandToken]);
  const sourcePlay = useCallback(() => { if (live.current.ready && live.current.focused && live.current.view === 'source' && !document.hidden) setSourcePlaying(true); }, []);
  const sourcePause = useCallback(() => invalidate(), []);
  const sourceSeek = useCallback((time: number) => { if (!Number.isFinite(time)) return; invalidate(); setSourceTime(Math.max(0, Math.min(3, time))); }, []);
  const selectInstallationProfile = useCallback((next: CastStrandInstallationProfile) => {
    if (live.current.installationLocked || installationBound.current === live.current.installationScope || next === profileRef.current || next !== 'native-v5' && next !== 'original-guide-only') return false;
    invalidate(); lastDisplay.current = null; setInstallationProfile(next); return true;
  }, []);
  const g08Observation = observedG08?.state === state ? observedG08.observation : null;
  return useMemo(() => ({ state, installationProfile, installationLocked, selectInstallationProfile, resetReady: admitted, g08PreparationError, g08Observation, startG08Receiver, receipt, ready, focused, view, error, sourceTime_s, sourcePlaying, start, step, startPostFinish, startReceiverGuide, pause, reset, leave, selectView, sourcePlay, sourcePause, sourceSeek, onReceipt, onComplete, onApplied }), [state, installationProfile, installationLocked, selectInstallationProfile, admitted, g08PreparationError, g08Observation, startG08Receiver, receipt, ready, focused, view, error, sourceTime_s, sourcePlaying, start, step, startPostFinish, startReceiverGuide, pause, reset, leave, selectView, sourcePlay, sourcePause, sourceSeek, onReceipt, onComplete, onApplied]);
}
export type CastStrandController = ReturnType<typeof useCastStrand>;
