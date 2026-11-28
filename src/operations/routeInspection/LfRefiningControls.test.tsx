import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { refiningFixture } from './lfRefiningTestFixture';
import { useLfRefining } from './useLfRefining';
import type { LfRefiningController } from './useLfRefining';
import { LfRefiningControls } from './LfRefiningControls';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('runs, pauses, steps, compares and restarts the same sample, and invalidates completion on upstream reset', async () => {
  const f = await refiningFixture(), frames = new Map<number, FrameRequestCallback>(); let id = 0, now = 0, latest: LfRefiningController | null = null;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; }); vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const tick = () => act(() => { now += 100; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(cb => cb(now)); });
  const owner = { lfBindingKey: f.lfState.bindingKey, lfEpoch: f.lfState.epoch }, context = { bofState: f.received, bofReceipt: f.process.receipt, lfState: f.lfState, lfReceipt: f.dock.receipt, viewportReady: true, onActivate: () => undefined };
  function Player({ resetUpstream = false }: { readonly resetUpstream?: boolean }) {
    const player = useLfRefining({ ...context, bofState: resetUpstream ? f.initial : f.received }); latest = player;
    useEffect(() => { if (!resetUpstream) player.onReceipt(f.layer.receipt, '', owner); }, [player.onReceipt, resetUpstream]);
    useEffect(() => {
      if (!player.state.bindingKey || resetUpstream) return;
      const observation = f.layer.apply(player.state, player.view !== 'source');
      if (player.state.status === 'verifying') player.onComplete({ bindingKey: player.state.bindingKey, epoch: player.state.epoch, preserved: observation.completion_verified }, owner);
    }, [player.state, player.view, player.onComplete, resetUpstream]);
    return <LfRefiningControls player={player} />;
  }
  const getPlayer = (): LfRefiningController => { if (!latest) throw new Error('Mounted real controller required'); return latest; };
  try {
    const ui = render(<Player />), status = screen.getByTestId('lf-refining-status');
    expect(status).toHaveAttribute('data-lf-refining-stage', 'ready');
    const pool = f.process.receiverPool, dockMatrix = pool.matrixWorld.clone();
    fireEvent.click(screen.getByTestId('lf-refining-step'));
    for (let i = 0; i < 25 && status.getAttribute('data-lf-refining-status') !== 'paused'; i++) tick();
    expect(status).toHaveAttribute('data-lf-refining-elapsed-s', '1.5');
    const electrode = f.motion.observe().electrode.world_matrix;
    fireEvent.change(screen.getByTestId('lf-refining-view'), { target: { value: 'source' } });
    expect(screen.getByTestId('lf-refining-start')).toBeDisabled(); tick();
    expect(f.motion.observe().electrode.world_matrix).toEqual(electrode);
    fireEvent.change(screen.getByTestId('lf-refining-view'), { target: { value: 'sample' } }); tick();
    expect(status).toHaveAttribute('data-lf-refining-elapsed-s', '1.5');
    fireEvent.click(screen.getByTestId('lf-refining-start')); tick(); tick();
    const staleRaf = [...frames.values()][0];
    fireEvent.click(screen.getByTestId('lf-refining-pause')); const paused = status.getAttribute('data-lf-refining-elapsed-s');
    act(() => staleRaf?.(now + 100)); tick(); expect(status).toHaveAttribute('data-lf-refining-elapsed-s', paused);
    fireEvent.click(screen.getByTestId('lf-refining-start'));
    for (let i = 0; i < 130 && status.getAttribute('data-lf-refining-status') !== 'finished'; i++) tick();
    expect(status).toHaveAttribute('data-lf-refining-stage', 'refined');
    expect(screen.getByTestId('lf-refining-handoff')).toHaveAttribute('data-lf-refining-next', 'CAST-SLAB');
    expect(JSON.parse(screen.getByTestId('lf-refining-quantities').getAttribute('data-lf-refining-quantities') ?? '{}')).toEqual({ lf: 1, transit: 0, cast: 0 });
    expect(pool.matrixWorld.equals(dockMatrix)).toBe(true);
    const stale = getPlayer(), oldProof = { bindingKey: stale.state.bindingKey, epoch: stale.state.epoch, preserved: true };
    fireEvent.click(screen.getByTestId('lf-refining-reset'));
    act(() => { stale.start(); stale.onComplete(oldProof, owner); });
    expect(status).toHaveAttribute('data-lf-refining-stage', 'ready');
    expect(status).toHaveAttribute('data-lf-refining-elapsed-s', '0');
    expect(f.motion.observe().clip_time_s).toBe(0); expect(pool.matrixWorld.equals(dockMatrix)).toBe(true);
    ui.rerender(<Player resetUpstream />);
    act(() => { stale.onReceipt(f.layer.receipt, '', owner); stale.onComplete(oldProof, owner); stale.start(); });
    expect(status).toHaveAttribute('data-lf-refining-stage', 'waiting-receipt');
    expect(screen.getByTestId('lf-refining-start')).toBeDisabled();
    expect(screen.getByTestId('lf-refining-handoff')).toHaveAttribute('data-lf-refining-next', '');
    expect(screen.getByTestId('lf-refining-lineage').getAttribute('data-lf-refining-lineage')).toContain('"receipt":null');
    expect(frames.size).toBe(0);
  } finally { cleanup(); f.cleanup(); }
});

it('freezes the clock and native pose when hidden or unready, and requires an explicit resume', async () => {
  const f = await refiningFixture(), frames = new Map<number, FrameRequestCallback>(); let id = 0, now = 0, hidden = false;
  const visibility = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; }); vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const tick = () => act(() => { now += 100; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(cb => cb(now)); });
  const owner = { lfBindingKey: f.lfState.bindingKey, lfEpoch: f.lfState.epoch };
  function Player({ ready = true }: { readonly ready?: boolean }) {
    const player = useLfRefining({ bofState: f.received, bofReceipt: f.process.receipt, lfState: f.lfState, lfReceipt: f.dock.receipt, viewportReady: ready, onActivate: () => undefined });
    useEffect(() => { if (ready) player.onReceipt(f.layer.receipt, '', owner); }, [player.onReceipt, ready]);
    useEffect(() => { if (player.state.bindingKey) f.layer.apply(player.state, ready); }, [player.state, ready]);
    return <LfRefiningControls player={player} />;
  }
  try {
    const ui = render(<Player />), status = screen.getByTestId('lf-refining-status');
    fireEvent.click(screen.getByTestId('lf-refining-start')); tick(); tick(); tick();
    const time = status.getAttribute('data-lf-refining-elapsed-s'), matrix = f.motion.observe().electrode.world_matrix, stale = [...frames.values()][0];
    act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); stale?.(now + 1000); }); tick();
    expect(status).toHaveAttribute('data-lf-refining-status', 'paused'); expect(status).toHaveAttribute('data-lf-refining-elapsed-s', time); expect(f.motion.observe().electrode.world_matrix).toEqual(matrix);
    act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); }); tick();
    expect(status).toHaveAttribute('data-lf-refining-status', 'paused');
    ui.rerender(<Player ready={false} />); tick(); expect(screen.getByTestId('lf-refining-start')).toBeDisabled(); expect(status).toHaveAttribute('data-lf-refining-elapsed-s', time); expect(f.motion.observe().electrode.world_matrix).toEqual(matrix);
    ui.rerender(<Player />); tick(); expect(status).toHaveAttribute('data-lf-refining-status', 'paused'); expect(status).toHaveAttribute('data-lf-refining-elapsed-s', time);
    fireEvent.click(screen.getByTestId('lf-refining-start')); tick(); tick(); expect(Number(status.getAttribute('data-lf-refining-elapsed-s'))).toBeGreaterThan(Number(time));
  } finally { visibility.mockRestore(); cleanup(); f.cleanup(); }
});
