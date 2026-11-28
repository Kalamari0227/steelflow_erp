// @vitest-environment node
import { expect, it } from 'vitest';
import { BF_TRANSFER_CLOSED_STOP_S, BF_TRANSFER_DURATION_S } from './bfTransferMotion';
import { advanceBFTransfer, initialBFTransferState, openBFTransferGate, pauseBFTransfer, startBFTransfer } from './bfTransferPlayback';

it('continues without resetting local time and requires an observed closed stop before gate opening', () => {
  const initial = initialBFTransferState();
  expect(openBFTransferGate(initial)).toBe(initial);
  const running = startBFTransfer(initial);
  const held = advanceBFTransfer(running, 1e6);
  expect(held.time_s).toBe(BF_TRANSFER_CLOSED_STOP_S);
  expect(held.status).toBe('gate_wait');
  expect(advanceBFTransfer(held, 1)).toBe(held);
  const paused = pauseBFTransfer(held);
  expect(advanceBFTransfer(paused, 100)).toBe(paused);
  const resumed = startBFTransfer(paused);
  expect(resumed.time_s).toBe(held.time_s);
  const opened = openBFTransferGate(resumed);
  expect(opened.time_s).toBe(held.time_s);
  const end = advanceBFTransfer(opened, 1e6);
  expect(end.time_s).toBe(BF_TRANSFER_DURATION_S);
  expect(end.status).toBe('finished');
  expect(startBFTransfer(end)).toBe(end);
});
