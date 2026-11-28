import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, OrthographicCamera, Raycaster, Scene, Vector2, Vector3 } from 'three';
import type { Material } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createBFTappingViewport } from './bfTappingViewport';
import { BF_TRANSFER_END_M } from './bfTransferMotion';
import { loadPostBFRecord } from './postBFRecord';
import { parseRouteTopology } from './routeTopology';
import { advanceBFTapping, initialBFTappingState, resetBFTapping, sampleBFTapping, setBFTappingTap, startBFTapping } from './bfTappingState';
import type { BFTappingBinding } from './useBFTapping';
import { disposeRouteGroup } from './routeScene';

afterEach(() => vi.unstubAllGlobals());

it('coordinates actual native BF and same landed mesh through conversion, optical tracking, native view and reset', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const topology = parseRouteTopology(JSON.parse(readFileSync('shared/miniature-route-topology.json', 'utf8')));
  const record = await loadPostBFRecord(topology, 'slab');
  if (!record) throw new Error('Authenticated BF source required');
  const bytes = readFileSync(record.bf.path);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(record.bf.sha256);
  const buffer = new ArrayBuffer(bytes.byteLength); new Uint8Array(buffer).set(bytes);
  const native = await new GLTFLoader().parseAsync(buffer, '');
  const bf = new Group(); bf.add(native.scene); bf.position.fromArray(record.bf.position_m); bf.userData.sourceSha256 = record.bf.sha256;
  const scene = new Scene(), parent = new Group(), sample = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
  sample.position.fromArray(BF_TRANSFER_END_M); sample.scale.setScalar(.02); parent.add(sample); scene.add(parent, bf);
  const originalMaterial = sample.material, uuid = sample.uuid;
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas);
  const readiness = vi.fn(), binding = vi.fn<(value: BFTappingBinding | null) => void>();
  const viewport = createBFTappingViewport(scene, camera, controls, canvas, sample, 'same-upstream-parcel', readiness, binding);
  const expectPointVisible = (worldPoint: Vector3, expectedUuids: readonly string[], label: string) => {
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
    const screen = worldPoint.clone().project(camera);
    expect.soft(Math.abs(screen.x), label).toBeLessThan(1); expect.soft(Math.abs(screen.y), label).toBeLessThan(1); expect.soft(Math.abs(screen.z), label).toBeLessThan(1);
    const visible: Mesh[] = [];
    scene.traverseVisible(object => { if (object instanceof Mesh) visible.push(object); });
    const ray = new Raycaster(); ray.setFromCamera(new Vector2(screen.x, screen.y), camera);
    const first = ray.intersectObjects(visible, false).find(hit => {
      const depth = -hit.point.clone().applyMatrix4(camera.matrixWorldInverse).z;
      if (depth < camera.near || depth > camera.far || !(hit.object instanceof Mesh)) return false;
      const shader: Material | undefined = Array.isArray(hit.object.material) ? hit.object.material[hit.face?.materialIndex ?? 0] : hit.object.material;
      if (!shader?.visible) return false;
      const planes = shader.clippingPlanes ?? [];
      return !planes.length || !(shader.clipIntersection ? planes.every(plane => plane.distanceToPoint(hit.point) < 0) : planes.some(plane => plane.distanceToPoint(hit.point) < 0));
    });
    expect.soft(expectedUuids, `${label}: first depth/shader-visible ray hit ${first?.object.name} at ${first?.point.toArray().join(',')}`).toContain(first?.object.uuid);
  };
  const expectMaterialVisible = (expectedUuid: string, localPoint = new Vector3(), label = 'material', narrow = true) => {
    const eyeDistance = camera.position.distanceTo(controls.target);
    expect.soft(camera.near, label).toBeCloseTo(narrow ? eyeDistance - .04 : .001, 10);
    expect.soft(camera.far, label).toBeCloseTo(narrow ? eyeDistance + .08 : 10000, 10);
    const material = scene.getObjectByProperty('uuid', expectedUuid);
    if (!(material instanceof Mesh)) throw new Error('Actual material mesh required');
    material.updateWorldMatrix(true, false);
    expectPointVisible(material.localToWorld(localPoint.clone()), [expectedUuid], label);
  };
  const expectReceivingContext = (label: string) => {
    const observation = JSON.parse(canvas.dataset.bfTappingObservation ?? '{}');
    const floor = scene.getObjectByName('descendingRunnerFloor2'), rim = scene.getObjectByName('torpedoOpenShellAndLining'), pool = scene.getObjectByProperty('uuid', observation.geometry.material.received.mesh_uuid), receiverFloor = scene.getObjectByName('receiverInteriorFloor');
    if (!(floor instanceof Mesh) || !(rim instanceof Mesh) || !(pool instanceof Mesh) || !(receiverFloor instanceof Mesh)) throw new Error('Actual receiving hardware required');
    scene.updateMatrixWorld(true);
    const floorPoints = floor.geometry.getAttribute('position');
    let endX = -Infinity, topY = -Infinity;
    for (let index = 0; index < floorPoints.count; index++) { endX = Math.max(endX, floorPoints.getX(index)); topY = Math.max(topY, floorPoints.getY(index)); }
    const runnerUuids: string[] = observation.geometry.material.flow.filter((part: { inventory: string }) => part.inventory === 'runner').map((part: { mesh_uuid: string }) => part.mesh_uuid);
    expectPointVisible(floor.localToWorld(new Vector3(endX - .002, topY, 0)), [floor.uuid, ...runnerUuids], `${label}: actual outlet`);
    const rimPoints = rim.geometry.getAttribute('position');
    let rimY = -Infinity, rimZ = -Infinity;
    for (let index = 0; index < rimPoints.count; index++) { rimY = Math.max(rimY, rimPoints.getY(index)); rimZ = Math.max(rimZ, rimPoints.getZ(index)); }
    const topEdge: Vector3[] = [];
    for (let index = 0; index < rimPoints.count; index++) if (Math.abs(rimPoints.getY(index) - rimY) < 1e-6 && Math.abs(rimPoints.getZ(index) - rimZ) < 1e-6) topEdge.push(new Vector3().fromBufferAttribute(rimPoints, index));
    const mouth = topEdge.reduce((sum, point) => sum.add(point), new Vector3()).divideScalar(topEdge.length);
    let innerRimZ = -Infinity;
    for (let index = 0; index < rimPoints.count; index++) if (Math.abs(rimPoints.getY(index) - rimY) < 1e-6 && rimPoints.getZ(index) < rimZ - 1e-6) innerRimZ = Math.max(innerRimZ, rimPoints.getZ(index));
    mouth.z = (rimZ + innerRimZ) / 2;
    expectPointVisible(rim.localToWorld(mouth), [rim.uuid], `${label}: actual open mouth rim`);
    expectPointVisible(pool.localToWorld(new Vector3(.25, .5, .25)), [observation.quantities.received > 0 ? pool.uuid : receiverFloor.uuid], `${label}: actual pool or empty receiving floor`);
    for (const part of observation.geometry.material.flow.filter((part: { inventory: string }) => part.inventory === 'falling')) {
      const falling = scene.getObjectByProperty('uuid', part.mesh_uuid);
      if (!(falling instanceof Mesh)) throw new Error('Actual falling inventory required');
      for (const end of [-.45, 0, .45]) expectPointVisible(falling.localToWorld(new Vector3(end, 0, 0)), [falling.uuid], `${label}: full fall ${end}`);
    }
    expect.soft(canvas.dataset.bfTappingCameraStage, label).toBe('receiving-context');
    expect.soft(camera.near, label).toBe(.001); expect.soft(camera.far, label).toBe(10000);
  };
  let state = initialBFTappingState();
  try {
    viewport.apply(record, { bf }, false, state, 'overview', 1000, 700);
    expect(readiness).not.toHaveBeenCalled();
    viewport.apply(record, { bf }, true, state, 'overview', 1000, 700);
    expect(readiness).toHaveBeenLastCalledWith(true);
    expect(binding.mock.calls[0]?.[0]).toMatchObject({ sample_uuid: uuid, parent_uuid: parent.uuid, position_m: [...BF_TRANSFER_END_M] });
    const sceneChildren = scene.children.length;
    viewport.apply(record, { bf }, true, startBFTapping(state, true), 'material', 390, 440);
    expectMaterialVisible(uuid, new Vector3(), 'original solid');
    state = advanceBFTapping(startBFTapping(state, true), 5);
    viewport.apply(record, { bf }, true, state, 'material', 390, 440);
    const observation = JSON.parse(canvas.dataset.bfTappingObservation ?? '{}');
    expect(observation.geometry.sample_uuid).toBe(uuid);
    expect(observation.geometry.source_uuid_preserved).toBe(true);
    const volumes = Object.values(observation.geometry.material_volumes_m3) as number[];
    expect(volumes.reduce((a, b) => a + b, 0)).toBeCloseTo(.02 ** 3, 12);
    expect(sample.visible).toBe(true);
    state = advanceBFTapping(state, 3);
    viewport.apply(record, { bf }, true, state, 'material', 390, 440);
    expectMaterialVisible(JSON.parse(canvas.dataset.bfTappingObservation ?? '{}').geometry.material.molten.mesh_uuid);
    state = setBFTappingTap(state, true);
    for (const [label, delta] of [['just open', 0], ['first 1us', .000001], ['bore front', 3.100001], ['outside front', 3.250001]] as const) {
      viewport.apply(record, { bf }, true, advanceBFTapping(state, delta), 'material', 390, 440);
      const materialObservation = JSON.parse(canvas.dataset.bfTappingObservation ?? '{}').geometry.material;
      const leading = materialObservation.flow.toSorted((a: { position_m: number[] }, b: { position_m: number[] }) => (b.position_m[0] ?? 0) - (a.position_m[0] ?? 0))[0];
      expectMaterialVisible(leading?.mesh_uuid ?? materialObservation.molten.mesh_uuid, new Vector3(), label);
    }
    for (const [label, delta] of [['endpoint before fall', 5.9], ['first fall', 6.000001], ['fall before arrival', 6.1], ['first arrival', 6.200001], ['receiving with live runner', 7], ['final residual fall', 18.1]] as const) {
      viewport.apply(record, { bf }, true, advanceBFTapping(state, delta), 'material', 390, 440);
      expectReceivingContext(label);
      const materialVolumes: number[] = Object.values(JSON.parse(canvas.dataset.bfTappingObservation ?? '{}').geometry.material_volumes_m3);
      expect(materialVolumes.reduce((sum, value) => sum + value, 0)).toBeCloseTo(.02 ** 3, 12);
    }
    state = advanceBFTapping(state, 2);
    viewport.apply(record, { bf }, true, state, 'material', 390, 440);
    expect(sample.visible).toBe(false);
    expect(sample.scale.y).toBe(0);
    const flowObservation = JSON.parse(canvas.dataset.bfTappingObservation ?? '{}');
    const front = flowObservation.geometry.material.flow.toSorted((a: { position_m: number[] }, b: { position_m: number[] }) => (b.position_m[0] ?? 0) - (a.position_m[0] ?? 0))[0];
    expectMaterialVisible(front.mesh_uuid);
    const frontTarget = controls.target.clone();
    state = advanceBFTapping(state, 5);
    viewport.apply(record, { bf }, true, state, 'material', 390, 440);
    expect(controls.target.x).toBeGreaterThan(frontTarget.x);
    expect(controls.target.x).toBeCloseTo(118.25, 6);
    expectReceivingContext('continuous receiving');
    const savedQuantities = sampleBFTapping(state).quantities;
    viewport.apply(record, { bf }, true, state, 'section', 390, 440);
    camera.updateMatrixWorld(true);
    const cavity = new Vector3(...BF_TRANSFER_END_M).project(camera);
    expect(Math.abs(cavity.x)).toBeLessThan(1); expect(Math.abs(cavity.y)).toBeLessThan(1); expect(Math.abs(cavity.z)).toBeLessThan(1);
    expect(camera.near).toBeGreaterThan(7);
    viewport.apply(record, { bf }, true, state, 'source', 390, 440);
    expect(camera.near).toBe(.001); expect(camera.far).toBe(10000);
    expect(sample.scale.toArray()).toEqual([.02, .02, .02]);
    expect(sample.position.toArray()).toEqual([...BF_TRANSFER_END_M]);
    expect(sample.material).toBe(originalMaterial);
    viewport.apply(record, { bf }, true, state, 'overview', 1000, 700);
    expect(camera.near).toBe(.001); expect(camera.far).toBe(10000);
    expectMaterialVisible(JSON.parse(canvas.dataset.bfTappingObservation ?? '{}').geometry.material.received.mesh_uuid, new Vector3(.25, .5, .25), 'overview receiver without source pillar', false);
    expect(sampleBFTapping(state).quantities).toEqual(savedQuantities);
    state = advanceBFTapping(state, 100);
    viewport.apply(record, { bf }, true, state, 'material', 390, 440);
    const received = JSON.parse(canvas.dataset.bfTappingObservation ?? '{}');
    expect(received.geometry.material.solid.visible).toBe(false);
    expect(received.geometry.material_volumes_m3.received).toBeCloseTo(.02 ** 3, 12);
    expect(received.geometry.material.flow).toEqual([]);
    expect(canvas.dataset.bfTappingCameraStage).toBe('material-closeup');
    expect(camera.top - camera.bottom).toBeLessThan(.6);
    expectMaterialVisible(received.geometry.material.received.mesh_uuid, new Vector3(.25, .5, .25));
    state = resetBFTapping(state);
    viewport.apply(record, { bf }, true, state, 'overview', 390, 440);
    expect(sample.uuid).toBe(uuid); expect(sample.parent).toBe(parent);
    expect(sample.scale.toArray()).toEqual([.02, .02, .02]);
    expect(scene.children.length).toBe(sceneChildren);
    expect(binding).toHaveBeenCalledTimes(1);
    expect(sample.getWorldPosition(new Vector3()).toArray()).toEqual([...BF_TRANSFER_END_M]);
  } finally { viewport.dispose(); controls.dispose(); disposeRouteGroup(parent); disposeRouteGroup(bf); }
});
