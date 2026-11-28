import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { refiningFixture } from './lfRefiningTestFixture';
import { lfRefiningBindingKey } from './lfRefiningBinding';
import { advanceLfRefining, confirmLfRefining, initialLfRefiningState, startLfRefining } from './lfRefiningState';
import { createLfTundishScene } from './lfTundishScene';
import topologyText from '../../../shared/miniature-route-topology.json?raw';
import { createFactoryContext } from './routeScene';
import { parseRouteTopology } from './routeTopology';

export async function lfTundishTestFixture(withFactoryContext = false) {
  const f = await refiningFixture();
  const pending = advanceLfRefining(startLfRefining(initialLfRefiningState(lfRefiningBindingKey(f.layer.receipt), 4), true), 100);
  const proof = f.layer.apply(pending, true), refined = confirmLfRefining(pending, { bindingKey: pending.bindingKey, epoch: pending.epoch, preserved: proof.completion_verified }); f.layer.apply(refined, true);
  const bytes = readFileSync('public/assets/steelworks/steelmaking/CAST-SLAB-lod0.glb');
  const buffer = new ArrayBuffer(bytes.byteLength); new Uint8Array(buffer).set(bytes);
  const loaded = await new GLTFLoader().parseAsync(buffer, ''), caster = new Group(); caster.add(loaded.scene); caster.animations = loaded.animations; caster.position.set(542, 0, 10); caster.userData = { ownerIds: ['CAST-SLAB'], sourceSha256: createHash('sha256').update(bytes).digest('hex') }; f.world.add(caster); f.world.updateMatrixWorld(true);
  if (withFactoryContext) { f.world.add(createFactoryContext(parseRouteTopology(JSON.parse(topologyText)))); f.world.updateMatrixWorld(true); }
  const transfer = createLfTundishScene(f.dock, f.layer, refined, f.world); f.world.add(transfer.group);
  return { ...f, refined, caster, transfer, cleanup: () => { transfer.dispose(); f.cleanup(); } };
}
