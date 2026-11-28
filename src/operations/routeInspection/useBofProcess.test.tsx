import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useBofProcess } from './useBofProcess';
import { advanceBFTapping, initialBFTappingState, setBFTappingTap, startBFTapping } from './bfTappingState';
import { advanceTorpedoBof, departTorpedoBof, initialTorpedoBofState, setTorpedoBofGate, stageTorpedoBof } from './torpedoBofState';
import { torpedoBofBindingKey } from './torpedoBofBinding';
import { bofProcessAdmissionReady } from './bofProcessBinding';
import type { BofProcessReceipt } from './bofProcessBinding';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const binding = { sample_uuid: 'grain', parent_uuid: 'original-parent', sample_id: 'sample', product_id: 'slab', route_id: 'route-slab', branch_id: 'process', tapping_epoch: 0, source_bf_sha256: 'bf', source_bof_sha256: 'bof' };
function fixture() {
  const tapping = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
  const admission = { tapping, bindingKey: torpedoBofBindingKey(binding), hardwareReady: true, sourceReady: true };
  const loaded = stageTorpedoBof(initialTorpedoBofState(admission.bindingKey), admission), docked = advanceTorpedoBof(departTorpedoBof(loaded, admission), 100), returned = advanceTorpedoBof(setTorpedoBofGate(docked, true, true), 100);
  const receipt: BofProcessReceipt = { binding, torpedo_epoch: returned.epoch, torpedo_binding_key: returned.bindingKey, pool_uuid: 'actual-pool', pool_geometry_uuid: 'actual-geometry', pool_parent_uuid: 'original-pool-parent' };
  return { tapping, torpedo: returned, binding, receipt, viewportReady: true, contextKey: 'slab-bf-bof' };
}
function clock() {
  const frames = new Map<number, FrameRequestCallback>(); let id = 0, now = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  return { frames, tick: (ms = 100) => act(() => { now += ms; const pending = [...frames.values()]; frames.clear(); pending.forEach(cb => cb(now)); }) };
}
it('admits only the finished same receipt after the empty car has returned', () => {
  const f = fixture(), a = { ...f, ready: true };
  expect(bofProcessAdmissionReady(a)).toBe(true);
  for (const bad of [{ ...a, torpedo: { ...a.torpedo, stage: 'return' as const } }, { ...a, ready: false }, { ...a, receipt: null }, { ...a, receipt: { ...a.receipt, torpedo_epoch: 99 } }, { ...a, receipt: { ...a.receipt, binding: { ...binding, parent_uuid: 'foreign-parent' } } }, { ...a, receipt: { ...a.receipt, pool_uuid: '' } }]) expect(bofProcessAdmissionReady(bad)).toBe(false);
});
it('freezes cancelled frames, source comparison and missing readiness without automatic resume', async () => {
  const time = clock(), f = fixture(), { result } = renderHook(() => useBofProcess(f));
  act(() => result.current.onReceipt(f.receipt, '', { contextKey: f.contextKey, tappingEpoch: 0, torpedoEpoch: 0 }));
  await waitFor(() => expect(result.current.ready).toBe(true));
  act(() => result.current.start()); time.tick(); time.tick(); const old = [...time.frames.values()];
  act(() => result.current.pause()); const paused = result.current.state;
  act(() => old.forEach(cb => cb(1e9))); expect(result.current.state).toBe(paused);
  act(() => result.current.start()); time.tick(1e9); expect(result.current.state.process_s).toBe(paused.process_s);
  time.tick(); expect(result.current.state.process_s).toBeCloseTo(paused.process_s + .1, 12);
  act(() => result.current.selectView('source')); const source = result.current.state;
  time.tick(); act(() => result.current.selectView('design')); time.tick(); expect(result.current.state).toBe(source);
  act(() => result.current.onReceipt(null, 'SHA mismatch', { contextKey: f.contextKey, tappingEpoch: 0, torpedoEpoch: 0 }));
  act(() => result.current.start()); expect(result.current.ready).toBe(false); expect(result.current.error).toBe('SHA mismatch');
});
it('invalidates downstream inventory on upstream reset and rejects late callbacks from the old owner', async () => {
  clock(); const f = fixture(), { result, rerender } = renderHook(props => useBofProcess(props), { initialProps: f });
  const owner = { contextKey: f.contextKey, tappingEpoch: 0, torpedoEpoch: 0 };
  act(() => result.current.onReceipt(f.receipt, '', owner)); await waitFor(() => expect(result.current.ready).toBe(true));
  const stale = result.current.onReceipt; act(() => result.current.start());
  rerender({ ...f, torpedo: { ...f.torpedo, epoch: 1 } });
  expect(result.current.state.stage).toBe('waiting-receipt'); expect(result.current.receipt).toBeNull();
  act(() => stale(f.receipt, '', owner)); expect(result.current.ready).toBe(false);
});

it('refuses hidden gate operation in source comparison and never resumes when returning to the design', async () => {
  const time = clock(), f = fixture(), { result } = renderHook(() => useBofProcess(f));
  act(() => result.current.onReceipt(f.receipt, '', { contextKey: f.contextKey, tappingEpoch: 0, torpedoEpoch: 0 }));
  await waitFor(() => expect(result.current.ready).toBe(true));
  act(() => result.current.start()); for (let i = 0; i < 70; i++) time.tick();
  expect(result.current.state.stage).toBe('processed');
  act(() => result.current.selectView('source')); act(() => result.current.toggleGate());
  expect(result.current.state.gateOpen).toBe(false); expect(result.current.state.status).toBe('paused');
  const paused = result.current.state; act(() => result.current.selectView('design')); time.tick();
  expect(result.current.state).toBe(paused);
});

it('keeps programmed gate commands inert during an explicit discharge pause until resume', async () => {
  const time = clock(), f = fixture(), { result } = renderHook(() => useBofProcess(f));
  act(() => result.current.onReceipt(f.receipt, '', { contextKey: f.contextKey, tappingEpoch: 0, torpedoEpoch: 0 }));
  await waitFor(() => expect(result.current.ready).toBe(true));
  act(() => result.current.start()); for (let i = 0; i < 70; i++) time.tick();
  act(() => result.current.toggleGate()); time.tick(); time.tick(); act(() => result.current.pause());
  const frozen = result.current.state; act(() => result.current.toggleGate()); time.tick(10000);
  expect(result.current.state).toBe(frozen); expect(result.current.state.gateOpen).toBe(true);
  act(() => result.current.start()); act(() => result.current.toggleGate());
  expect(result.current.state.gateOpen).toBe(false); expect(result.current.state.status).toBe('running');
});
