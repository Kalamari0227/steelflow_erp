import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChargeTransferControls } from './ChargeTransferControls';
import { transferMotionSchema } from './chargeTransferMotion';

const plan = transferMotionSchema.parse({ id: 'controller-only', sample_size_m: [.02, .02, .02], closed_stop_s: 1, frames: [
  { time_s: 0, sample_m: [0, 1, 0], phase: '이송', parts: {} },
  { time_s: 1, sample_m: [1, 1, 0], phase: '대기', parts: {} },
  { time_s: 3, sample_m: [1, 0, 0], phase: '도착', parts: {} },
] });
let callbacks = new Map<number, FrameRequestCallback>(), nextId = 0;
const tick = (time: number) => act(() => { const pending = [...callbacks.values()]; callbacks.clear(); pending.forEach(callback => callback(time)); });
beforeEach(() => {
  callbacks = new Map(); nextId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callbacks.set(++nextId, callback); return nextId; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('holds closed, resumes same position/time on open, pauses, resets and cancels selection frames', () => {
  const onSample = vi.fn();
  const view = render(<ChargeTransferControls selectionKey="original-route-a" plan={plan} onSample={onSample} />);
  const output = () => screen.getByLabelText('원료 표본 상태');
  fireEvent.click(screen.getByRole('button', { name: '표본 이동 시작' }));
  tick(0); tick(100); tick(200);
  expect(output()).toHaveAttribute('data-transfer-status', 'gate_wait');
  expect(output()).toHaveAttribute('data-transfer-time-s', '1');
  expect(callbacks.size).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: '국소 열림 · 원본 1.5초' }));
  expect(output()).toHaveAttribute('data-transfer-time-s', '1');
  expect(output()).toHaveAttribute('data-transfer-position', '[1,1,0]');
  tick(5000); tick(5100);
  expect(output()).toHaveAttribute('data-transfer-time-s', '1.5');
  expect(screen.getByRole('button', { name: '닫힘 · 원본 0초' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '표본 일시정지' }));
  tick(9000);
  expect(output()).toHaveAttribute('data-transfer-time-s', '1.5');
  fireEvent.click(screen.getByRole('button', { name: '표본 처음 위치' }));
  expect(output()).toHaveAttribute('data-transfer-time-s', '0');
  fireEvent.click(screen.getByRole('button', { name: '표본 이동 시작' })); tick(10000); tick(10100);
  view.rerender(<ChargeTransferControls selectionKey="original-route-b" plan={plan} onSample={onSample} />);
  expect(output()).toHaveAttribute('data-transfer-time-s', '0');
  expect(output()).toHaveAttribute('data-transfer-status', 'ready');
  expect(callbacks.size).toBe(0);
  expect(onSample.mock.calls.at(-1)?.[0]).toMatchObject({ selectionKey: 'original-route-b', state: { time_s: 0, status: 'ready' } });
  view.unmount();
  expect(onSample).toHaveBeenLastCalledWith(null);
});
