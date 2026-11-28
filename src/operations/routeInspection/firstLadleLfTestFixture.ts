import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { torpedoBofTestFixture } from './torpedoBofTestFixture';
import { advanceTorpedoBof, departTorpedoBof, setTorpedoBofGate } from './torpedoBofState';
import { createBofProcessScene } from './bofProcessScene';
import { bofProcessBindingKey } from './bofProcessBinding';
import { advanceBofProcess, initialBofProcessState, setBofProcessGate, startBofProcess } from './bofProcessState';

export async function firstLadleLfTestFixture() {
  const f = await torpedoBofTestFixture(), docked = advanceTorpedoBof(departTorpedoBof(f.ready, f.admission), 100);
  const returned = advanceTorpedoBof(setTorpedoBofGate(docked, true, true), 100); f.apply(returned);
  const process = createBofProcessScene(f.transport, returned); f.world.add(process.group);
  const initial = initialBofProcessState(bofProcessBindingKey(process.receipt));
  const received = advanceBofProcess(setBofProcessGate(advanceBofProcess(startBofProcess(initial, true), 6), true, true), 100);
  process.apply(received, true);
  const bytes = readFileSync('public/assets/steelworks/steelmaking/LF-A-lod0.glb'), buffer = new ArrayBuffer(bytes.byteLength); new Uint8Array(buffer).set(bytes);
  const gltf = await new GLTFLoader().parseAsync(buffer, ''), lf = new Group(); lf.add(gltf.scene); lf.position.set(230.5, 0, 10); lf.name = 'firstLadleLfOriginalLF';
  lf.userData = { origin: 'ORIGINAL', sourceSha256: createHash('sha256').update(bytes).digest('hex') }; f.world.add(lf); f.world.updateMatrixWorld(true);
  return { ...f, returned, process, initial, received, lf, lfAnimations: gltf.animations };
}
