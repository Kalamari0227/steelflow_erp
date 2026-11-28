import { readFileSync } from 'node:fs';
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, OrthographicCamera, RingGeometry, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { compileFullOreMotion } from './fullOreMotion';
import { readOreLoaderArtifact } from './oreLoaderSource';
import { oreLoaderRecord } from './oreLoaderRecord';
import { createOreJourneyScene } from './oreJourneyScene';
import { createLfTundishScene } from './lfTundishScene';
import { lfTundishTestFixture } from './lfTundishTestFixture';
import { lfTundishBindingKey } from './lfTundishBinding';
import { advanceLfTundish, initialLfTundishState, startLfTundish } from './lfTundishState';
import { createLfTundishCollisionCheck } from './lfTundishGeometry';

it('replays every transfer phase while the normal journey and legacy display locators follow the camera', async () => {
  const artifact = await readOreLoaderArtifact(async () => readFileSync('shared/miniature-ore-loader.json', 'utf8'), async () => readFileSync('shared/miniature-route-topology.json', 'utf8'), async () => readFileSync('shared/miniature-charge-bypass.json', 'utf8'));
  const plan = await compileFullOreMotion(artifact), journey = createOreJourneyScene(plan, oreLoaderRecord(artifact)), f = await lfTundishTestFixture(true); f.transfer.dispose();
  journey.apply(plan.motion.frames.at(-1)?.time_s ?? 0); f.world.add(journey.group);
  const legacy = ['oreJourneyMaterialLocator', 'oreLoaderSampleLocator', 'oreSampleLocationIndicator'].map(name => { const mesh = new Mesh(new RingGeometry(.8, 1, 24), new MeshBasicMaterial({ depthTest: false, depthWrite: false })); mesh.name = name; mesh.position.set(350, 6.9, -100); f.world.add(mesh); return mesh; });
  const annotations = new Group(); annotations.userData.annotation = true; const marker = new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial()); marker.name = 'semanticOverlayChild'; marker.position.set(350, 6.9, -100); annotations.add(marker); f.world.add(annotations);
  const camera = new OrthographicCamera(-.5, .5, .5, -.5, .001, 30); camera.position.set(230.5, 2, 10); camera.lookAt(230.5, .9, 9.6); journey.orientLocator(camera, 440); f.world.updateMatrixWorld(true);
  const transfer = createLfTundishScene(f.dock, f.layer, f.refined, f.world); f.world.add(transfer.group);
  try {
    const state = startLfTundish(initialLfTundishState(lfTundishBindingKey(transfer.receipt), 30), true);
    for (const time of [0, 1, 2, 5, 6.8, 7.4, 8, 13, 25, 37, 38, 40, 41, 43.99, 44, 44.025, 48, 52, 52.2, 53, 56]) {
      f.apply(f.returned); f.process.apply(f.received, true); f.dock.apply(f.lfState, true); f.layer.apply(f.refined, true);
      camera.position.set(231 + time, 2 + time / 10, 11); camera.lookAt(new Vector3(230.5, .9, 9.6)); camera.top = .1 + time / 10; journey.orientLocator(camera, 440);
      legacy.forEach(mesh => { mesh.quaternion.copy(camera.quaternion); mesh.scale.setScalar(camera.top); }); marker.rotation.y = time;
      const observation = transfer.apply(advanceLfTundish(state, time), true);
      expect(observation.originals_preserved).toBe(true); expect(observation.total_mesh_volume_m3).toBeCloseTo(8e-6, 10);
    }
    expect(transfer.observe().receipt_verified).toBe(true);
  } finally { transfer.dispose(); f.cleanup(); journey.dispose(); legacy.forEach(mesh => { mesh.removeFromParent(); mesh.geometry.dispose(); mesh.material.dispose(); }); annotations.removeFromParent(); marker.geometry.dispose(); marker.material.dispose(); }
}, 30000);

it('still rejects changes to hidden physical solids and actual static design instances', () => {
  const world = new Group(), own = new Group(), material = new MeshBasicMaterial({ depthTest: false, depthWrite: false }), liquid = new Mesh(new BoxGeometry(1, 1, 1), material), solid = new Mesh(new BoxGeometry(1, 1, 1), material);
  solid.name = 'realMaterialLocatorSupport'; solid.position.set(300, 0, 10); solid.visible = false; world.add(own, solid);
  const instance = new InstancedMesh(new BoxGeometry(1, 1, 1), material, 1); instance.userData.designPrimitiveIds = ['real-static-plant-obstacle']; instance.setMatrixAt(0, new Matrix4().makeTranslation(350, 3, 9.6)); world.add(instance); world.updateMatrixWorld(true);
  try {
    const check = createLfTundishCollisionCheck(world, own, [], liquid);
    solid.position.y = .000001; expect(() => check.assertPreserved()).toThrow(/기존 고정 형상 변경 realMaterialLocatorSupport/);
    solid.position.y = 0; world.updateMatrixWorld(true); instance.setMatrixAt(0, new Matrix4().makeTranslation(350, 3.000001, 9.6));
    expect(() => check.assertPreserved()).toThrow(/기존 고정 형상 변경 real-static-plant-obstacle/);
  } finally { solid.geometry.dispose(); liquid.geometry.dispose(); instance.geometry.dispose(); material.dispose(); }
});

it('keeps moving predecessor equipment in current collision checks and exempts only the actual sample identity', () => {
  const world = new Group(), own = new Group(), material = new MeshBasicMaterial(), geometry = new BoxGeometry(.1, .1, .1), load = new Mesh(geometry, material), predecessor = new Mesh(geometry, material), sample = new Mesh(geometry, material), liquid = new Mesh(geometry, material);
  load.name = 'actual-load'; load.position.set(300, 6.9, 9.6); own.add(load); world.add(own, predecessor, sample);
  predecessor.name = 'physical-moving-predecessor'; predecessor.userData.motionGroup = 'real-predecessor-drive'; predecessor.position.set(310, 6.9, 9.6);
  sample.name = 'same-source-without-a-legacy-name'; sample.position.copy(load.position); world.updateMatrixWorld(true);
  try {
    const check = createLfTundishCollisionCheck(world, own, [], liquid, [], sample.uuid);
    predecessor.position.x = 311; expect(() => check.assertPreserved()).not.toThrow(); expect(check.check().valid).toBe(true);
    predecessor.position.copy(load.position); expect(() => check.check()).toThrow(/고정 간섭 actual-load.*physical-moving-predecessor/);
    predecessor.position.x = 311;
    const genuineGuard = new Mesh(geometry, material); genuineGuard.name = 'sameTracerPhysicalGuard'; genuineGuard.position.set(320, 6.9, 9.6); world.add(genuineGuard); world.updateMatrixWorld(true);
    const next = createLfTundishCollisionCheck(world, own, [], liquid, [], sample.uuid); genuineGuard.position.y += .000001;
    expect(() => next.assertPreserved()).toThrow(/기존 고정 형상 변경 sameTracerPhysicalGuard/);
  } finally { geometry.dispose(); material.dispose(); }
});

it('never lets annotation metadata or a legacy locator name exempt an actual original LF solid', async () => {
  const f = await lfTundishTestFixture(), foundation = f.lf.getObjectByName('foundation');
  if (!(foundation instanceof Mesh)) throw new Error('Original GLB foundation required');
  const name = foundation.name, data = { ...foundation.userData }, position = foundation.position.clone(), own = new Group();
  try {
    foundation.name = 'oreJourneyMaterialLocator'; foundation.userData.annotation = true; foundation.userData.routeSceneKind = 'annotation';
    const check = createLfTundishCollisionCheck(f.lf, own, [], f.process.receiverPool);
    foundation.position.y += .000001; expect(() => check.assertPreserved()).toThrow(/기존 고정 형상 변경 oreJourneyMaterialLocator/);
  } finally { foundation.name = name; foundation.userData = data; foundation.position.copy(position); f.lf.updateWorldMatrix(true, true); f.cleanup(); }
});
