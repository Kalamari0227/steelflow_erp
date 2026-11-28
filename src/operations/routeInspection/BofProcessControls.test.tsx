import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { BofProcessControls } from './BofProcessControls';
import { useBofProcess } from './useBofProcess';
import { advanceBFTapping, initialBFTappingState, setBFTappingTap, startBFTapping } from './bfTappingState';
import { advanceTorpedoBof, departTorpedoBof, initialTorpedoBofState, setTorpedoBofGate, stageTorpedoBof } from './torpedoBofState';
import { torpedoBofBindingKey } from './torpedoBofBinding';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('drives transformation, explicit discharge, paused reclose, residual arrival and local reset through the actual controls', () => {
  const tapping = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
  const binding = { sample_uuid: 'same-sample', parent_uuid: 'parent', sample_id: 'sample', product_id: 'slab', route_id: 'slab', branch_id: 'main', tapping_epoch: 0, source_bf_sha256: 'bf', source_bof_sha256: 'bof' };
  const a = { tapping, bindingKey: torpedoBofBindingKey(binding), sourceReady: true, hardwareReady: true }, dock = advanceTorpedoBof(departTorpedoBof(stageTorpedoBof(initialTorpedoBofState(a.bindingKey), a), a), 100);
  const torpedo = advanceTorpedoBof(setTorpedoBofGate(dock, true, true), 100), receipt = { binding, torpedo_epoch: torpedo.epoch, torpedo_binding_key: torpedo.bindingKey, pool_uuid: 'pool', pool_geometry_uuid: 'geometry', pool_parent_uuid: 'original-parent' };
  const context = { tapping, torpedo, binding, viewportReady: true, contextKey: 'same-source' }, frames = new Map<number, FrameRequestCallback>(); let id = 0, now = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++id, cb); return id; }); vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const tick = () => act(() => { now += 100; const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(cb => cb(now)); });
  function Player() {
    const player = useBofProcess(context);
    useEffect(() => { player.onReceipt(receipt, '', { contextKey: context.contextKey, tappingEpoch: 0, torpedoEpoch: 0 }); }, [player.onReceipt]);
    return <BofProcessControls player={player} />;
  }
  render(<Player />); const output = screen.getByTestId('bof-process-status'), quantities = screen.getByTestId('bof-process-quantities');
  expect(screen.getByTestId('bof-process-gate')).toBeDisabled();
  fireEvent.click(screen.getByTestId('bof-process-start'));
  for (let i = 0; i < 80 && output.getAttribute('data-bof-process-stage') !== 'processed'; i++) tick();
  expect(output).toHaveAttribute('data-bof-process-form', 'LIQUID_STEEL');
  fireEvent.click(screen.getByTestId('bof-process-gate')); tick(); tick(); tick();
  fireEvent.click(screen.getByTestId('bof-process-pause')); const paused = quantities.getAttribute('data-bof-process-quantities');
  expect(screen.getByTestId('bof-process-gate')).toBeDisabled();
  fireEvent.click(screen.getByTestId('bof-process-gate')); tick(); expect(quantities).toHaveAttribute('data-bof-process-quantities', paused); expect(output).toHaveAttribute('data-bof-process-status', 'paused');
  expect(screen.getByTestId('bof-process-gate')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.change(screen.getByTestId('bof-process-view'), { target: { value: 'source' } });
  expect(screen.getByRole('option', { name: '낙하 유로 관찰 확대' })).toHaveValue('flow');
  fireEvent.change(screen.getByTestId('bof-process-view'), { target: { value: 'flow' } }); tick();
  expect(screen.getByTestId('bof-process-view')).toHaveValue('flow'); expect(output).toHaveAttribute('data-bof-process-status', 'paused');
  expect(quantities).toHaveAttribute('data-bof-process-quantities', paused);
  fireEvent.change(screen.getByTestId('bof-process-view'), { target: { value: 'receiver' } }); tick(); expect(quantities).toHaveAttribute('data-bof-process-quantities', paused);
  fireEvent.click(screen.getByTestId('bof-process-start'));
  fireEvent.click(screen.getByTestId('bof-process-gate'));
  for (let i = 0; i < 30 && output.getAttribute('data-bof-process-stage') !== 'processed'; i++) tick();
  expect(JSON.parse(quantities.getAttribute('data-bof-process-quantities') ?? '{}').transit).toBe(0);
  fireEvent.click(screen.getByTestId('bof-process-gate'));
  for (let i = 0; i < 120 && output.getAttribute('data-bof-process-stage') !== 'received'; i++) tick();
  expect(output).toHaveAttribute('data-bof-process-stage', 'received'); expect(JSON.parse(quantities.getAttribute('data-bof-process-quantities') ?? '{}')).toEqual({ bof: 0, transit: 0, ladle: 1 });
  fireEvent.click(screen.getByTestId('bof-process-reset')); expect(output).toHaveAttribute('data-bof-process-form', 'HOT_METAL'); expect(JSON.parse(quantities.getAttribute('data-bof-process-quantities') ?? '{}')).toEqual({ bof: 1, transit: 0, ladle: 0 });
});
