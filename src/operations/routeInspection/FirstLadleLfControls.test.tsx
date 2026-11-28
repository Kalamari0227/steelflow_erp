import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { firstLadleLfTestFixture } from './firstLadleLfTestFixture';
import { createFirstLadleLfScene } from './firstLadleLfScene';
import { FirstLadleLfControls } from './FirstLadleLfControls';
import { useFirstLadleLf } from './useFirstLadleLf';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('uses actual controls and physical contact proof to finish, without reporting an untransported ladle as received', async () => {
  const f = await firstLadleLfTestFixture(), layer = createFirstLadleLfScene(f.process, f.received, f.lf, f.world); f.world.add(layer.group);
  const frames = new Map<number, FrameRequestCallback>(); let id = 0, now = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; }); vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const tick = () => act(() => { now += 100; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(cb => cb(now)); });
  const context = { bofState: f.received, bofReceipt: f.process.receipt, viewportReady: true }, owner = { processBindingKey: f.received.bindingKey, bofEpoch: f.received.epoch };
  function Player() {
    const player = useFirstLadleLf(context);
    useEffect(() => { player.onReceipt(layer.receipt, '', owner); }, [player.onReceipt]);
    useEffect(() => {
      if (!player.state.bindingKey) return;
      const observation = layer.apply(player.state, player.view !== 'source');
      if (player.state.status === 'verifying') player.onDocked({ bindingKey: player.state.bindingKey, epoch: player.state.epoch, docked: observation.docking_verified }, owner);
    }, [player.state, player.view, player.onDocked]);
    return <FirstLadleLfControls player={player} />;
  }
  try {
    render(<Player />); const status = screen.getByTestId('first-ladle-lf-status');
    expect(status).toHaveAttribute('data-first-ladle-lf-stage', 'ready');
    expect(screen.getByTestId('first-ladle-lf-handoff')).toHaveTextContent('PENDING');
    fireEvent.click(screen.getByTestId('first-ladle-lf-step'));
    for (let i = 0; i < 30 && status.getAttribute('data-first-ladle-lf-status') !== 'paused'; i++) tick();
    expect(status).toHaveAttribute('data-first-ladle-lf-elapsed-s', '1.5');
    expect(layer.observe().support.fork_contacts.every(row => row.valid)).toBe(true);
    fireEvent.click(screen.getByTestId('first-ladle-lf-start')); for (let i = 0; i < 70; i++) tick();
    fireEvent.click(screen.getByTestId('first-ladle-lf-pause')); const paused = status.getAttribute('data-first-ladle-lf-elapsed-s');
    tick(); tick(); expect(status).toHaveAttribute('data-first-ladle-lf-elapsed-s', paused);
    fireEvent.change(screen.getByTestId('first-ladle-lf-view'), { target: { value: 'source' } });
    expect(screen.getByTestId('first-ladle-lf-start')).toBeDisabled(); expect(screen.getByTestId('first-ladle-lf-step')).toBeDisabled();
    fireEvent.change(screen.getByTestId('first-ladle-lf-view'), { target: { value: 'follow' } }); tick();
    expect(status).toHaveAttribute('data-first-ladle-lf-elapsed-s', paused);
    fireEvent.click(screen.getByTestId('first-ladle-lf-start'));
    for (let i = 0; i < 430 && status.getAttribute('data-first-ladle-lf-stage') !== 'received'; i++) tick();
    expect(status).toHaveAttribute('data-first-ladle-lf-stage', 'received');
    expect(status).toHaveAttribute('data-first-ladle-lf-handoff', 'RECEIVED_LOCAL_DESIGN');
    expect(screen.getByTestId('first-ladle-lf-handoff')).not.toHaveTextContent('PENDING');
    expect(JSON.parse(screen.getByTestId('first-ladle-lf-quantities').getAttribute('data-first-ladle-lf-quantities') ?? '{}')).toEqual({ bof: 0, transit: 0, ladle: 0, lf: 1 });
    expect(layer.observe().docking_verified).toBe(true); expect(screen.getByTestId('first-ladle-lf-start')).toBeDisabled(); expect(frames.size).toBe(0);
  } finally { cleanup(); layer.dispose(); f.process.dispose(); }
});
