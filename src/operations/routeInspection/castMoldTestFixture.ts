import { lfTundishTestFixture } from './lfTundishTestFixture';
import { lfTundishBindingKey } from './lfTundishBinding';
import { advanceLfTundish, confirmLfTundish, initialLfTundishState, startLfTundish } from './lfTundishState';

export async function castMoldFixture() {
  const f = await lfTundishTestFixture(true), running = startLfTundish(initialLfTundishState(lfTundishBindingKey(f.transfer.receipt), 8), true), pending = advanceLfTundish(running, 1000);
  for (const time of [0, 2, 5, 8, 13, 37, 41, 44, ...Array.from({ length: 86 }, (_, i) => 44.1 + i * .1), 53]) {
    f.apply(f.returned); f.process.apply(f.received, true); f.dock.apply(f.lfState, true); f.layer.apply(f.refined, true);
    f.transfer.apply(advanceLfTundish(running, time), true);
  }
  const proof = f.transfer.apply(pending, true), received = confirmLfTundish(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, received: proof.receipt_verified }); f.transfer.apply(received, true);
  return { ...f, receivedTundish: received };
}

