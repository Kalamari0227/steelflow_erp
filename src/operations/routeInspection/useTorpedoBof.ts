import { useCallback, useEffect, useRef, useState } from 'react';
import type { BFTappingState } from './bfTappingState';
import type { BFTappingBinding } from './useBFTapping';
import { advanceTorpedoBof, departTorpedoBof, initialTorpedoBofState, pauseTorpedoBof, resetTorpedoBof, resumeTorpedoBof, setTorpedoBofGate, stageTorpedoBof, torpedoBofDepartureReady } from './torpedoBofState';
import type { TorpedoBofState, TorpedoBofView } from './torpedoBofState';
import { torpedoBofBindingKey } from './torpedoBofBinding';
import type { TorpedoBofBinding, TorpedoBofOwner } from './torpedoBofBinding';

export function useTorpedoBof(tapping: BFTappingState, sample: BFTappingBinding | null, context: { readonly key: string; readonly viewportReady: boolean }) {
  const scope = `${context.key}:${tapping.epoch}`, currentScope = useRef(scope), tappingEpoch = useRef(tapping.epoch), generation = useRef(0);
  currentScope.current = scope; tappingEpoch.current = tapping.epoch;
  const [stored, setStored] = useState(() => ({ scope, state: initialTorpedoBofState() })), [view, setView] = useState<TorpedoBofView>('follow');
  const state = stored.scope === scope ? stored.state : initialTorpedoBofState('', stored.state.epoch + 1);
  const setState = useCallback((update: (current: TorpedoBofState) => TorpedoBofState) => {
    setStored(current => {
      const liveScope = currentScope.current, base = current.scope === liveScope ? current.state : initialTorpedoBofState('', current.state.epoch + 1), next = update(base);
      return current.scope === liveScope && next === current.state ? current : { scope: liveScope, state: next };
    });
  }, []);
  const [bindingReceipt, setBindingReceipt] = useState<{ readonly contextKey: string; readonly binding: TorpedoBofBinding } | null>(null), [hardwareReady, setHardwareReady] = useState(false), [error, setError] = useState('');
  const binding = bindingReceipt?.contextKey === context.key && bindingReceipt.binding.tapping_epoch === tapping.epoch ? bindingReceipt.binding : null;
  const onReady = useCallback((ready: boolean, reason = '', owner?: TorpedoBofOwner) => {
    if (currentScope.current !== scope || owner && (owner.contextKey !== context.key || owner.tappingEpoch !== tappingEpoch.current)) return;
    setHardwareReady(ready); setError(reason); if (!ready) setState(pauseTorpedoBof);
  }, [scope]);
  const onBinding = useCallback((next: TorpedoBofBinding | null, owner?: TorpedoBofOwner) => {
    if (currentScope.current !== scope || owner && (owner.contextKey !== context.key || owner.tappingEpoch !== tappingEpoch.current) || next && next.tapping_epoch !== tappingEpoch.current) return;
    setBindingReceipt(next ? { contextKey: context.key, binding: next } : null);
    setState(current => current.stage === 'waiting-load' ? initialTorpedoBofState(next ? torpedoBofBindingKey(next) : '', current.epoch + 1) : pauseTorpedoBof(current));
  }, [scope]);
  useEffect(() => { setState(current => initialTorpedoBofState('', current.epoch + 1)); setError(''); setView('follow'); }, [scope]);
  const bindingKey = binding ? torpedoBofBindingKey(binding) : '';
  const sourceReady = binding !== null && sample !== null && binding.sample_uuid === sample.sample_uuid && binding.sample_id === sample.sample_id && binding.parent_uuid === sample.parent_uuid && binding.source_bf_sha256 === sample.source_bf_sha256 && binding.tapping_epoch === tapping.epoch;
  const admission = { tapping, bindingKey, sourceReady, hardwareReady: hardwareReady && context.viewportReady };
  const ready = torpedoBofDepartureReady(admission) && state.bindingKey === bindingKey;
  useEffect(() => { setState(current => stageTorpedoBof(current, admission)); }, [bindingKey, state.bindingKey, tapping, sourceReady, hardwareReady, context.viewportReady]);
  useEffect(() => { if (!ready || view === 'source') setState(pauseTorpedoBof); }, [ready, view]);
  useEffect(() => {
    const hide = () => { if (document.hidden) setState(pauseTorpedoBof); };
    document.addEventListener('visibilitychange', hide); return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    if (state.status !== 'running' || !ready || view === 'source') return;
    const token = { epoch: state.epoch, bindingKey: state.bindingKey }, run = ++generation.current;
    let request = 0, previous: number | null = null;
    const tick = (now: number) => {
      if (generation.current !== run || currentScope.current !== scope) return;
      const delta = previous === null ? 0 : Math.min(.1, Math.max(0, now - previous) / 1000); previous = now;
      setState(current => advanceTorpedoBof(current, delta, token)); request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => { generation.current++; cancelAnimationFrame(request); };
  }, [state.status, state.epoch, state.bindingKey, ready, view, scope]);
  return { state, view, binding, ready, canReset: torpedoBofDepartureReady(admission), error, onReady, onBinding,
    start: () => { setView(value => value === 'source' ? 'follow' : value); setState(current => current.stage === 'loaded' ? departTorpedoBof(current, admission) : resumeTorpedoBof(current, admission)); },
    pause: () => setState(pauseTorpedoBof),
    toggleGate: () => setState(current => setTorpedoBofGate(current, !current.gateOpen, ready)),
    reset: () => { setState(current => resetTorpedoBof(current, admission)); setView('follow'); },
    selectView: (next: TorpedoBofView) => { if (next === 'source') setState(pauseTorpedoBof); setView(next); },
  };
}
export type TorpedoBofController = ReturnType<typeof useTorpedoBof>;
