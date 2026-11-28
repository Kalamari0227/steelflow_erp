import type { Asset, AssetManifest } from '../../../src/operations/scene/assets/manifest';
import { frameAt, phaseSample as steelSample } from '../steelmaking/poses';
import { feedAtProgress, preparePhase } from '../hot-rolling/frames';
import type { Frame } from '../hot-rolling/frames';
import { bindingsFromAssetManifest, evaluateMotion, parseMotionContext, parseMotionEnvelopeValue } from '../../../src/operations/scene/motion/contracts';
import { fixture, recipes } from '../../../src/operations/scene/motion/testFixtures';

export type CarbonClock = 'running' | 'paused' | 'blocked';
export function carbonSample(manifest: AssetManifest, asset: Asset, index: number, clock: CarbonClock, hash: string) {
  if (!Number.isInteger(index) || index < 0 || index > 64) throw new Error('carbon:sample: 0..64 required');
  if (asset.family !== 'hot-rolling') {
    const source = steelSample(manifest, asset, frameAt(index, clock));
    // Keep the existing authorized family program, but evaluate it under this exact
    // family's byte hash instead of the original helper's generic fixture bundle.
    const bundleId = `synthetic-${asset.family}-${hash.slice(0, 16)}`;
    const envelope = parseMotionEnvelopeValue({ ...source.envelope, bundle_id: bundleId, bundle_hash: hash });
    const snapshot = structuredClone(source.snapshot);
    Object.assign(snapshot.run, { bundle_id: bundleId, bundle_hash: hash });
    const input = fixture(), ownerId = source.pose.owner_id, families: Record<string, string> = {};
    const family = envelope.material.form === 'HOT_METAL' ? 'LIQUID_IRON' : envelope.material.form;
    for (const socket of asset.sockets) {
      const selected = socket.forms.find(form => form === family) ?? socket.forms[0];
      if (!selected) throw new Error(`carbon:family_binding: ${asset.id}/${socket.id}`);
      families[socket.id] = selected;
    }
    const bindings = bindingsFromAssetManifest(manifest, [{ owner_id: ownerId, asset_id: asset.id, socket_families: families }]);
    const binding = bindings[0];
    if (!binding) throw new Error(`carbon:family_binding: ${asset.id}`);
    for (const owner of input.context.world.owners) {
      owner.id = ownerId;
      owner.sockets.push(...binding.sockets.map(s => ({ id: s.socket_id, pose: { position: [...s.position_m], yaw_rad: 0 } })));
    }
    for (const row of [...input.context.world.slots, ...input.context.world.ports, ...input.context.world.footprints, ...input.context.world.allowed_interiors]) row.owner_id = ownerId;
    const context = parseMotionContext({ ...input.context, snapshot, asset_bindings: bindings, authorizations: [envelope] });
    return { type: 'steel' as const, value: { ...source, envelope, snapshot: context.snapshot, pose: evaluateMotion(envelope, context, recipes) } };
  }
  const progress = index / 64;
  const name = index === 0 ? 'idle' : index === 64 ? 'complete' : asset.kind === 'cooling_bed' && index === 32 ? 'handoff' : asset.kind === 'cooling_bed' && progress > .5 ? 'running-75' : `carbon-${index}`;
  const frame: Frame = { name, clock, progress, feed: feedAtProgress(progress),
    stroke: progress <= .2 || progress >= .8 ? 0 : progress <= .5 ? (progress - .2) / .3 : (.8 - progress) / .3,
    heat: progress > .2 && progress < .8 ? 1 : 0 };
  return { type: 'hot' as const, value: preparePhase(manifest, asset, hash)(frame) };
}
