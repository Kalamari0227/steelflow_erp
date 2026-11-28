import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { lfTundishTestFixture } from './lfTundishTestFixture';
import { useLfTundish } from './useLfTundish';
import type { LfTundishController } from './useLfTundish';
import { LfTundishControls } from './LfTundishControls';
import { initialLfRefiningState } from './lfRefiningState';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('runs only on request, preserves paused material and rejects stale completion after local/upstream reset', async () => {
  const f = await lfTundishTestFixture(), frames = new Map<number, FrameRequestCallback>(); let id = 0, now = 0, latest: LfTundishController | null = null, hidden = false;
  const visibility = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; }); vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const tick = () => act(() => { now += 100; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(cb => cb(now)); });
  const owner = { refiningBindingKey: f.refined.bindingKey, refiningEpoch: f.refined.epoch };
  function Player({ resetUpstream = false }: { readonly resetUpstream?: boolean }) {
    const player = useLfTundish({ refiningState: resetUpstream ? initialLfRefiningState('', f.refined.epoch + 1) : f.refined, refiningReceipt: resetUpstream ? null : f.layer.receipt, viewportReady: true, onActivate: () => undefined }); latest = player;
    useEffect(() => { if (!resetUpstream) player.onReceipt(f.transfer.receipt, '', owner); }, [player.onReceipt, resetUpstream]);
    useEffect(() => {
      if (resetUpstream) { f.transfer.reset(); return; }
      if (!player.state.bindingKey) return;
      const observation = f.transfer.apply(player.state, player.view !== 'source');
      if (player.state.status === 'verifying') player.onComplete({ bindingKey: player.state.bindingKey, epoch: player.state.epoch, received: observation.receipt_verified }, owner);
    }, [player.state, player.view, player.onComplete, resetUpstream]);
    return <LfTundishControls player={player} />;
  }
  const getPlayer = (): LfTundishController => { if (!latest) throw new Error('Mounted controller required'); return latest; };
  try {
    const ui = render(<Player />), status = screen.getByTestId('lf-tundish-status');
    tick(); expect(status).toHaveAttribute('data-lf-tundish-stage', 'ready'); expect(status).toHaveAttribute('data-lf-tundish-elapsed-s', '0');
    fireEvent.click(screen.getByTestId('lf-tundish-step'));
    for (let i = 0; i < 30 && status.getAttribute('data-lf-tundish-status') !== 'paused'; i++) tick();
    expect(status).toHaveAttribute('data-lf-tundish-elapsed-s', '2');
    fireEvent.change(screen.getByTestId('lf-tundish-view'), { target: { value: 'source' } });
    expect(screen.getByTestId('lf-tundish-start')).toBeDisabled();
    const pausedMatrix = f.dock.vessel.matrixWorld.toArray(); tick(); expect(f.dock.vessel.matrixWorld.toArray()).toEqual(pausedMatrix);
    fireEvent.change(screen.getByTestId('lf-tundish-view'), { target: { value: 'follow' } }); tick(); expect(status).toHaveAttribute('data-lf-tundish-elapsed-s', '2');
    fireEvent.click(screen.getByTestId('lf-tundish-start')); tick(); tick();
    const staleTick = [...frames.values()][0]; act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
    const stopped = getPlayer().state; act(() => staleTick?.(now + 10000)); tick(); expect(getPlayer().state).toBe(stopped);
    act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); }); tick(); expect(getPlayer().state).toBe(stopped);
    fireEvent.click(screen.getByTestId('lf-tundish-start'));
    for (let i = 0; i < 600 && status.getAttribute('data-lf-tundish-status') !== 'finished'; i++) tick();
    expect(status).toHaveAttribute('data-lf-tundish-stage', 'received');
    expect(screen.getByTestId('lf-tundish-handoff')).toHaveAttribute('data-lf-tundish-physical-handoff', 'RECEIVED_LOCAL_DESIGN');
    expect(JSON.parse(screen.getByTestId('lf-tundish-quantities').getAttribute('data-lf-tundish-quantities') ?? '{}')).toEqual({ lf: 0, ladle: 0, air: 0, tundish: 8e-6 });
    const stale = getPlayer(), proof = { bindingKey: stale.state.bindingKey, epoch: stale.state.epoch, received: true };
    fireEvent.click(screen.getByTestId('lf-tundish-reset'));
    act(() => { stale.start(); stale.onComplete(proof, owner); });
    expect(status).toHaveAttribute('data-lf-tundish-stage', 'ready'); expect(f.dock.observe().docking_verified).toBe(true);
    expect(f.transfer.observe().measured_volumes_m3.tundish).toBe(0);
    ui.rerender(<Player resetUpstream />);
    act(() => { stale.onReceipt(f.transfer.receipt, '', owner); stale.onComplete(proof, owner); stale.start(); });
    expect(status).toHaveAttribute('data-lf-tundish-stage', 'waiting-receipt'); expect(screen.getByTestId('lf-tundish-start')).toBeDisabled(); expect(frames.size).toBe(0);
  } finally { visibility.mockRestore(); cleanup(); f.cleanup(); }
}, 30000);
