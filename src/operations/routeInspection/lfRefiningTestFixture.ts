import { firstLadleLfTestFixture } from './firstLadleLfTestFixture';
import { createFirstLadleLfScene } from './firstLadleLfScene';
import { firstLadleLfBindingKey } from './firstLadleLfBinding';
import { advanceFirstLadleLf, confirmFirstLadleLf, initialFirstLadleLfState, startFirstLadleLf } from './firstLadleLfState';
import { createLfRefiningNative } from './lfRefiningNative';
import { createLfRefiningScene } from './lfRefiningScene';

export async function refiningFixture() {
  const f = await firstLadleLfTestFixture(), motion = createLfRefiningNative(f.lf, f.lfAnimations);
  const dock = createFirstLadleLfScene(f.process, f.received, f.lf, f.world, motion); f.world.add(dock.group);
  const arriving = advanceFirstLadleLf(startFirstLadleLf(initialFirstLadleLfState(firstLadleLfBindingKey(dock.receipt), 3), true), 100);
  const o = dock.apply(arriving, true), lfState = confirmFirstLadleLf(arriving, { bindingKey: arriving.bindingKey, epoch: arriving.epoch, docked: o.docking_verified });
  dock.apply(lfState, true);
  const layer = createLfRefiningScene(dock, lfState, motion);
  return { ...f, motion, dock, lfState, layer, cleanup: () => { layer.dispose(); dock.dispose(); motion.dispose(); f.process.dispose(); } };
}
