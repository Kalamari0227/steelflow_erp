import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach } from 'vitest';
import { createBFTappingScene } from './bfTappingScene';
import { advanceBFTapping, initialBFTappingState, sampleBFTapping, setBFTappingTap, startBFTapping } from './bfTappingState';
import { createTorpedoBofScene, torpedoBofBindingKey } from './torpedoBofScene';
import { initialTorpedoBofState, stageTorpedoBof } from './torpedoBofState';
import type { TorpedoBofState } from './torpedoBofState';
import { disposeRouteGroup } from './routeScene';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).reverse().forEach(dispose => dispose()); });

export async function torpedoBofTestFixture() {
  const load = async (id: string, x: number) => {
    const bytes = readFileSync(`public/assets/steelworks/steelmaking/${id}-lod0.glb`), data = new ArrayBuffer(bytes.byteLength); new Uint8Array(data).set(bytes);
    const loaded = await new GLTFLoader().parseAsync(data, ''), root = new Group(); root.add(loaded.scene); root.position.set(x, 0, 10); root.userData.sourceSha256 = createHash('sha256').update(bytes).digest('hex'); return root;
  };
  const [bf, bof] = await Promise.all([load('BF-A', 115), load('BOF-A', 178)]), world = new Group(), sample = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
  sample.position.set(114.35, .6100000238418579, 10.11); sample.scale.setScalar(.02); world.add(bf, bof, sample); world.updateMatrixWorld(true);
  const tapping = createBFTappingScene(sample, bf); world.add(tapping.group); tapping.setActive(true);
  const binding = { sample_uuid: sample.uuid, parent_uuid: sample.parent?.uuid ?? null, sample_id: 'same-source-parcel', product_id: 'slab', route_id: 'slab', branch_id: 'main', tapping_epoch: 0, source_bf_sha256: String(bf.userData.sourceSha256), source_bof_sha256: String(bof.userData.sourceSha256) };
  const transport = createTorpedoBofScene(tapping, bof, binding); world.add(transport.group); transport.setActive(true);
  const bfState = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
  const admission = { tapping: bfState, sourceReady: true, hardwareReady: true, bindingKey: torpedoBofBindingKey(binding) };
  const ready = stageTorpedoBof(initialTorpedoBofState(admission.bindingKey), admission);
  const apply = (state: TorpedoBofState) => {
    tapping.apply({ ...sampleBFTapping(bfState), valve: 0, emissionIntervals: bfState.intervals });
    return transport.apply(state, 1);
  };
  cleanup.push(() => { transport.dispose(); tapping.dispose(); disposeRouteGroup(world); });
  return { world, sample, bf, bof, tapping, transport, admission, ready, apply };
}
