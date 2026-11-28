import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { firstLadleLfTestFixture } from './firstLadleLfTestFixture';
import { createFirstLadleLfScene } from './firstLadleLfScene';
import { useFirstLadleLf } from './useFirstLadleLf';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function clock() {
  let id = 0, now = 0; const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  return { frames, tick: () => act(() => { now += 100; const pending = [...frames.values()]; frames.clear(); pending.forEach(cb => cb(now)); }) };
}
it('pauses in source comparison and hidden tabs, rejects stale callbacks and invalidates on BOF reset', async () => {
  const f = await firstLadleLfTestFixture(), scene = createFirstLadleLfScene(f.process, f.received, f.lf, f.world), time = clock(); f.world.add(scene.group);
  const context = { bofState: f.received, bofReceipt: f.process.receipt, viewportReady: true }, owner = { processBindingKey: f.received.bindingKey, bofEpoch: f.received.epoch };
  const { result, rerender } = renderHook(props => useFirstLadleLf(props), { initialProps: context });
  try {
    expect(result.current.ready).toBe(false);
    act(() => result.current.onReceipt(scene.receipt, '', owner)); expect(result.current.ready).toBe(true);
    act(() => result.current.start()); time.tick(); time.tick();
    const cancelled = [...time.frames.values()]; act(() => result.current.pause()); const paused = result.current.state;
    act(() => cancelled.forEach(cb => cb(1e9))); expect(result.current.state).toBe(paused);
    act(() => result.current.start()); time.tick(); time.tick();
    act(() => result.current.selectView('source')); const source = result.current.state;
    act(() => result.current.start()); act(() => result.current.step()); expect(result.current.state).toBe(source); expect(result.current.view).toBe('source');
    act(() => result.current.selectView('follow')); time.tick(); expect(result.current.state).toBe(source);
    act(() => result.current.start()); time.tick(); time.tick();
    const oldStart = result.current.start; act(() => result.current.leave()); const inactive = result.current.state;
    act(() => oldStart()); expect(result.current.focused).toBe(false); expect(result.current.state).toBe(inactive);
    act(() => result.current.selectView('follow')); act(() => result.current.start());
    vi.stubGlobal('document', document); Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    act(() => document.dispatchEvent(new Event('visibilitychange'))); const hidden = result.current.state;
    time.tick(); expect(result.current.state).toBe(hidden); expect(hidden.status).toBe('paused');
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    const stale = result.current.onReceipt;
    rerender({ ...context, bofState: { ...f.received, epoch: f.received.epoch + 1, stage: 'ready' } });
    expect(result.current.receipt).toBeNull(); expect(result.current.state.stage).toBe('waiting-receipt');
    act(() => stale(scene.receipt, '', owner)); expect(result.current.ready).toBe(false);
    expect(time.frames.size).toBe(0);
  } finally { scene.dispose(); f.process.dispose(); }
});
