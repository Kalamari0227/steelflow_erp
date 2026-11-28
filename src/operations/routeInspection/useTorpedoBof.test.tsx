import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { advanceBFTapping, initialBFTappingState, setBFTappingTap, startBFTapping } from './bfTappingState';
import { sampleTorpedoBof } from './torpedoBofState';
import { useTorpedoBof } from './useTorpedoBof';
import type { TorpedoBofBinding } from './torpedoBofScene';
import type { BFTappingBinding } from './useBFTapping';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const loadedBF = () => advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
const sample: BFTappingBinding = { sample_uuid: 'actual-grain', parent_uuid: 'actual-parent', sample_id: 'same-parcel', source_bf_sha256: 'bf-source', position_m: [114.35, .61, 10.11], original_volume_m3: .02 ** 3 };
const binding: TorpedoBofBinding = { ...sample, product_id: 'slab', route_id: 'slab', branch_id: 'main', tapping_epoch: 0, source_bof_sha256: 'bof-source' };
function clock() {
  const frames = new Map<number, FrameRequestCallback>(); let sequence = 0, now = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++sequence, callback); return sequence; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const tick = (milliseconds = 100) => act(() => { now += milliseconds; const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(now)); });
  return { frames, tick };
}

it('rejects cancelled callbacks after pause and starts the resumed clock without hidden wall-time catch-up', async () => {
  const time = clock(), tapping = loadedBF();
  const { result } = renderHook(() => useTorpedoBof(tapping, sample, { key: 'slab-source', viewportReady: true }));
  act(() => { result.current.onBinding(binding); result.current.onReady(true); });
  await waitFor(() => expect(result.current.state.stage).toBe('loaded'));
  act(() => result.current.start()); time.tick(); time.tick();
  const saved = result.current.state, queued = [...time.frames.values()];
  act(() => result.current.pause());
  act(() => queued.forEach(callback => callback(1000000)));
  expect(result.current.state.motion_s).toBe(saved.motion_s); expect(result.current.state.status).toBe('paused'); expect(time.frames.size).toBe(0);
  act(() => result.current.start()); time.tick(1000000);
  expect(result.current.state.motion_s).toBe(saved.motion_s);
  time.tick(); expect(result.current.state.motion_s).toBeCloseTo(saved.motion_s + .1, 12);
  act(() => result.current.selectView('source'));
  const frozen = result.current.state;
  time.tick(1000000); expect(result.current.state).toBe(frozen);
  act(() => result.current.onReady(false, '원본 소실'));
  act(() => result.current.start()); expect(result.current.state.status).toBe('paused');
});

it('invalidates downstream cargo atomically on upstream epoch or product changes and rejects stale binding callbacks', async () => {
  clock();
  const props: { tapping: ReturnType<typeof loadedBF>; sample: BFTappingBinding | null; key: string } = { tapping: loadedBF(), sample, key: 'slab-source' };
  const { result, rerender } = renderHook(value => useTorpedoBof(value.tapping, value.sample, { key: value.key, viewportReady: true }), { initialProps: props });
  act(() => { result.current.onBinding(binding); result.current.onReady(true); });
  await waitFor(() => expect(result.current.state.stage).toBe('loaded'));
  const oldBinding = result.current.onBinding, oldReady = result.current.onReady;
  act(() => result.current.start());
  rerender({ tapping: { ...initialBFTappingState(), epoch: 1 }, sample: null, key: 'new-product' });
  expect(sampleTorpedoBof(result.current.state, 0).quantities).toEqual({ car: 0, transfer: 0, bof: 0 });
  act(() => { oldBinding(binding); oldReady(true); });
  expect(result.current.ready).toBe(false); expect(result.current.state.stage).toBe('waiting-load'); expect(result.current.state.bindingKey).toBe('');
});

it('requires an explicit reset when the runtime mesh binding changes after departure', async () => {
  const time = clock(), tapping = loadedBF();
  const { result, rerender } = renderHook(value => useTorpedoBof(tapping, value, { key: 'same-source', viewportReady: true }), { initialProps: sample });
  act(() => { result.current.onBinding(binding); result.current.onReady(true); });
  await waitFor(() => expect(result.current.state.stage).toBe('loaded'));
  act(() => result.current.start()); time.tick(); time.tick();
  const old = result.current.state;
  rerender({ ...sample, sample_uuid: 'recreated-grain' });
  act(() => result.current.onBinding({ ...binding, sample_uuid: 'recreated-grain' }));
  expect(result.current.state.status).toBe('paused'); expect(result.current.state.motion_s).toBe(old.motion_s); expect(result.current.state.bindingKey).toBe(old.bindingKey);
  act(() => result.current.start()); expect(result.current.state.status).toBe('paused');
  act(() => result.current.reset());
  expect(result.current.state.stage).toBe('loaded'); expect(result.current.state.motion_s).toBe(0); expect(result.current.ready).toBe(true);
});

it('rejects old readiness and null-binding callbacks after a same-source tapping epoch reset', async () => {
  clock();
  const { result, rerender } = renderHook(tapping => useTorpedoBof(tapping, sample, { key: 'same-source', viewportReady: true }), { initialProps: loadedBF() });
  act(() => { result.current.onBinding(binding); result.current.onReady(true); });
  await waitFor(() => expect(result.current.state.stage).toBe('loaded'));
  const oldBinding = result.current.onBinding, oldReady = result.current.onReady;
  rerender({ ...loadedBF(), epoch: 1 });
  act(() => { result.current.onBinding({ ...binding, tapping_epoch: 1 }); result.current.onReady(true); });
  await waitFor(() => expect(result.current.ready).toBe(true));
  const current = result.current.state, currentBinding = result.current.binding;
  act(() => { oldBinding(null); oldReady(false, 'stale source error'); oldReady(true); });
  expect(result.current.state).toBe(current); expect(result.current.binding).toBe(currentBinding); expect(result.current.ready).toBe(true); expect(result.current.error).toBe('');
  act(() => {
    result.current.onReady(false, 'old renderer owner', { contextKey: 'same-source', tappingEpoch: 0 });
    result.current.onBinding(null, { contextKey: 'same-source', tappingEpoch: 0 });
    result.current.onReady(false, 'foreign source owner', { contextKey: 'foreign-source', tappingEpoch: 1 });
    result.current.onBinding(null, { contextKey: 'foreign-source', tappingEpoch: 1 });
  });
  expect(result.current.state).toBe(current); expect(result.current.binding).toBe(currentBinding); expect(result.current.ready).toBe(true); expect(result.current.error).toBe('');
});
