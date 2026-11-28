import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { castMoldFixture } from './castMoldTestFixture';
import { createCastMoldScene } from './castMoldScene';
import { useCastMold } from './useCastMold';
import type { CastMoldController } from './useCastMold';
import { CastMoldControls } from './CastMoldControls';
import { initialLfTundishState } from './lfTundishState';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('uses real controls and geometry for pause/source/step/complete and rejects stale completion after both resets', async () => {
  const f = await castMoldFixture(), layer = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(layer.group, layer.comparison);
  const frames = new Map<number, FrameRequestCallback>(); let id = 0, now = 0, latest: CastMoldController | null = null, hidden = false;
  const visibility = vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; }); vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const tick = () => act(() => { now += 100; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(cb => cb(now)); });
  const owner = { tundishBindingKey: f.receivedTundish.bindingKey, tundishEpoch: f.receivedTundish.epoch };
  function Player({ resetUpstream = false }: { readonly resetUpstream?: boolean }) {
    const player = useCastMold({ tundishState: resetUpstream ? initialLfTundishState('', f.receivedTundish.epoch + 1) : f.receivedTundish, tundishReceipt: resetUpstream ? null : f.transfer.receipt, viewportReady: true, onActivate: () => undefined }); latest = player;
    useEffect(() => { if (!resetUpstream) player.onReceipt(layer.receipt, '', owner); }, [player.onReceipt, resetUpstream]);
    useEffect(() => { if (resetUpstream) { layer.reset(); return; } if (!player.state.bindingKey) return; const actual = layer.apply(player.state, true, player.view); if (player.state.status === 'verifying') player.onComplete({ bindingKey: player.state.bindingKey, epoch: player.state.epoch, received: actual.receipt_verified }, owner); }, [player.state, player.view, player.onComplete, resetUpstream]);
    return <CastMoldControls player={player} />;
  }
  const getPlayer = (): CastMoldController => { if (!latest) throw new Error('Mounted controller required'); return latest; };
  try {
    const ui = render(<Player />), status = screen.getByTestId('cast-mold-status'); tick(); expect(status).toHaveAttribute('data-cast-mold-stage', 'ready');
    fireEvent.click(screen.getByTestId('cast-mold-step')); for (let i = 0; i < 30 && status.dataset.castMoldStatus !== 'paused'; i++) tick(); expect(status.dataset.castMoldElapsedS).toBe('2');
    fireEvent.click(screen.getByTestId('cast-mold-start')); for (let i = 0; i < 95; i++) tick(); fireEvent.click(screen.getByTestId('cast-mold-pause'));
    const frozen = layer.observe(), sourceMatrix = frozen.source.world_matrix; tick(); expect(layer.observe().source.world_matrix).toEqual(sourceMatrix); expect(frozen.volumes.mold).toBeGreaterThan(0);
    fireEvent.change(screen.getByTestId('cast-mold-view'), { target: { value: 'source' } }); expect(screen.getByTestId('cast-mold-start')).toBeDisabled(); expect(layer.source.sen.visible).toBe(true); expect(layer.group.visible).toBe(false); expect(layer.observe().volumes).toEqual(frozen.volumes);
    fireEvent.change(screen.getByTestId('cast-mold-view'), { target: { value: 'section' } }); tick(); expect(layer.observe().volumes).toEqual(frozen.volumes);
    fireEvent.click(screen.getByTestId('cast-mold-start')); tick(); tick(); const staleTick = [...frames.values()][0]; act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
    const stopped = getPlayer().state; act(() => staleTick?.(now + 10000)); tick(); expect(getPlayer().state).toBe(stopped); act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); }); tick(); expect(getPlayer().state).toBe(stopped);
    fireEvent.click(screen.getByTestId('cast-mold-start')); for (let i = 0; i < 200 && status.dataset.castMoldStatus !== 'finished'; i++) tick();
    expect(status.dataset.castMoldStage).toBe('received'); expect(screen.getByTestId('cast-mold-handoff')).toHaveAttribute('data-cast-mold-physical-handoff', 'RECEIVED_LOCAL_DESIGN');
    expect(JSON.parse(screen.getByTestId('cast-mold-quantities').dataset.castMoldQuantities ?? '{}')).toEqual({ tundish: 0, nozzle: 0, air: 0, mold: 8e-6 });
    const stale = getPlayer(), proof = { bindingKey: stale.state.bindingKey, epoch: stale.state.epoch, received: true };
    fireEvent.click(screen.getByTestId('cast-mold-reset')); act(() => { stale.start(); stale.onComplete(proof, owner); }); expect(status.dataset.castMoldStage).toBe('ready'); expect(layer.observe().volumes.tundish).toBe(8e-6); expect(layer.observe().measured_volumes_m3.mold).toBe(0);
    ui.rerender(<Player resetUpstream />); act(() => { stale.onReceipt(layer.receipt, '', owner); stale.onComplete(proof, owner); stale.start(); }); expect(status.dataset.castMoldStage).toBe('waiting-receipt'); expect(screen.getByTestId('cast-mold-start')).toBeDisabled(); expect(frames.size).toBe(0);
  } finally { visibility.mockRestore(); cleanup(); layer.dispose(); f.cleanup(); }
}, 30000);
