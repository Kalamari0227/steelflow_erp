import { castMoldFixture } from './castMoldTestFixture';
import { createCastMoldScene } from './castMoldScene';
import { castMoldBindingKey } from './castMoldBinding';
import { advanceCastMold, confirmCastMold, initialCastMoldState, startCastMold } from './castMoldState';

export async function castStrandFixture() {
  const f = await castMoldFixture(), mold = createCastMoldScene(f.transfer, f.receivedTundish, f.world); f.world.add(mold.group, mold.comparison);
  const running = startCastMold(initialCastMoldState(castMoldBindingKey(mold.receipt), 9), true);
  for (const time of [0, 2, 5, 7, 7.1, 11, 15, 15.5, 18]) mold.apply(advanceCastMold(running, time), true, 'section');
  const pending = advanceCastMold(running, 1000), proof = mold.apply(pending, true, 'receiver');
  const receivedMold = confirmCastMold(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, received: proof.receipt_verified }); mold.apply(receivedMold, true, 'receiver');
  return { ...f, mold, receivedMold, cleanup: () => { mold.dispose(); f.cleanup(); } };
}
