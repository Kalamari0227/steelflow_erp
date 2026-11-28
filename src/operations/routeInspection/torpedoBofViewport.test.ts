import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, OrthographicCamera, Raycaster, Scene, Vector2, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createBFTappingScene } from './bfTappingScene';
import { advanceBFTapping, initialBFTappingState, sampleBFTapping, setBFTappingTap, startBFTapping } from './bfTappingState';
import { createTorpedoBofViewport } from './torpedoBofViewport';
import { torpedoBofBindingKey } from './torpedoBofScene';
import type { TorpedoBofBinding } from './torpedoBofScene';
import { advanceTorpedoBof, departTorpedoBof, initialTorpedoBofState, pauseTorpedoBof, resetTorpedoBof, setTorpedoBofGate, stageTorpedoBof } from './torpedoBofState';
import type { TorpedoBofState, TorpedoBofView } from './torpedoBofState';
import { loadPostBFRecord } from './postBFRecord';
import { parseRouteTopology } from './routeTopology';
import { createFactoryContext, disposeRouteGroup } from './routeScene';
import { loadOreHandoffRecord } from './oreHandoffRecord';
import { loadOreHandoffScene } from './oreHandoffScene';
import { loadPostBFScene } from './postBFScene';
import { syncTorpedoBofProxy } from './torpedoBofSource';
import type { TorpedoBofDetail } from './torpedoBofCamera';
import type { BofProcessReceiptCallback, BofProcessSnapshot } from './bofProcessViewport';
import { bofProcessBindingKey } from './bofProcessBinding';
import type { BofProcessReceipt } from './bofProcessBinding';
import { advanceBofProcess, initialBofProcessState, setBofProcessGate, startBofProcess } from './bofProcessState';

afterEach(() => vi.unstubAllGlobals());
async function fixture(onBofReceipt?: BofProcessReceiptCallback) {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, window.location.origin);
    return new Response(new Uint8Array(readFileSync('public' + url.pathname)), { status: 200 });
  });
  const topology = parseRouteTopology(JSON.parse(readFileSync('shared/miniature-route-topology.json', 'utf8'))), record = await loadPostBFRecord(topology, 'slab');
  if (!record) throw new RangeError('Actual selected source record required');
  const handoff = await loadOreHandoffRecord(topology, 'slab'), bytes = readFileSync(handoff.charge.path), buffer = new ArrayBuffer(bytes.byteLength); new Uint8Array(buffer).set(bytes);
  const native = await new GLTFLoader().parseAsync(buffer, ''), charge = new Group(), sample = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()), scene = new Scene();
  charge.position.fromArray(handoff.charge.position_m); charge.rotation.y = handoff.charge.yaw_rad; charge.add(native.scene); charge.userData.assetId = handoff.charge.asset_id; charge.userData.sourceSha256 = handoff.charge.sha256;
  const source = await loadOreHandoffScene(handoff, charge, new AbortController().signal);
  sample.position.set(114.35, .6100000238418579, 10.11); sample.scale.setScalar(.02); scene.add(charge, source.group, sample);
  const tapping = createBFTappingScene(sample, source.bf); scene.add(tapping.group); tapping.setActive(true);
  const tappingState = advanceBFTapping(setBFTappingTap(advanceBFTapping(startBFTapping(initialBFTappingState(), true), 8), true), 100);
  const camera = new OrthographicCamera(), canvas = document.createElement('canvas'), controls = new OrbitControls(camera, canvas), ready = vi.fn(), binding = vi.fn<(value: TorpedoBofBinding | null) => void>();
  const viewport = createTorpedoBofViewport({ scene, camera, controls, canvas }, { onReady: ready, onBinding: binding, onBofReceipt, render: () => undefined });
  const context = { record, tapping, tappingState, sampleId: 'actual-same-parcel', active: true, width: 390, height: 440 };
  const apply = (state: TorpedoBofState, view: TorpedoBofView, detail: TorpedoBofDetail = 'context', process?: BofProcessSnapshot) => {
    tapping.apply({ ...sampleBFTapping(tappingState), valve: 0, emissionIntervals: tappingState.intervals });
    return viewport.apply({ ...context, snapshot: { state, view, detail, process } });
  };
  const dispose = () => { viewport.dispose(); tapping.dispose(); controls.dispose(); source.dispose(); const remaining = new Group(); remaining.add(...scene.children); disposeRouteGroup(remaining); };
  return { scene, camera, canvas, controls, ready, binding, viewport, context, tapping, topology, source, apply, dispose };
}

it('binds the verified original BOF, follows the same car and exposes actual section/outlet/pool views without changing quantities', async () => {
  const f = await fixture();
  try {
    f.apply(initialTorpedoBofState(), 'follow');
    await vi.waitFor(() => expect(f.binding).toHaveBeenCalled());
    const binding = f.binding.mock.calls.at(-1)?.[0];
    if (!binding) throw new RangeError('Actual geometry binding required');
    const admission = { tapping: f.context.tappingState, bindingKey: torpedoBofBindingKey(binding), sourceReady: true, hardwareReady: true };
    const loaded = stageTorpedoBof(initialTorpedoBofState(admission.bindingKey), admission);
    f.apply(loaded, 'follow');
    const first = JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}');
    expect(f.canvas.dataset.torpedoBofSourceVisible).toBe('true'); expect(first.original_bof.sha256).toBe(f.context.record.bof.sha256);
    const docked = advanceTorpedoBof(departTorpedoBof(loaded, admission), 100), flowing = advanceTorpedoBof(setTorpedoBofGate(docked, true, true), 2);
    f.apply(flowing, 'discharge');
    const context = JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}');
    expect(context.car_uuid).toBe(first.car_uuid); expect(context.same_received_mesh_uuid).toBe(first.same_received_mesh_uuid);
    expect(context.camera.stage).toBe('discharge-optical-section'); expect(f.camera.near).toBeGreaterThan(7);
    const expectFirstVisible = (uuid: string, point: Vector3) => {
      f.scene.updateMatrixWorld(true); f.camera.updateMatrixWorld(true);
      const projected = point.clone().project(f.camera);
      for (const coordinate of projected.toArray()) expect(Math.abs(coordinate)).toBeLessThan(1);
      const ray = new Raycaster(); ray.setFromCamera(new Vector2(projected.x, projected.y), f.camera);
      const visible: Mesh[] = []; f.scene.traverseVisible(object => { if (object instanceof Mesh) visible.push(object); });
      const hit = ray.intersectObjects(visible, false).find(value => { const depth = -value.point.clone().applyMatrix4(f.camera.matrixWorldInverse).z; return depth >= f.camera.near && depth <= f.camera.far; });
      expect(hit?.object.uuid, `first visible mesh ${hit?.object.name}`).toBe(uuid);
    };
    f.apply(flowing, 'discharge', 'outlet');
    const outlet = JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}');
    expect(outlet.quantities).toEqual(context.quantities); expect(outlet.camera.stage).toBe('bottom-outlet-optical-closeup');
    const stream = outlet.material.transfer[0]; expectFirstVisible(stream.mesh_uuid, new Vector3().fromArray(stream.position_m));
    f.apply(flowing, 'discharge', 'pool');
    const pool = JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}');
    expect(pool.quantities).toEqual(context.quantities); expect(pool.camera.stage).toBe('original-bof-pool-closeup');
    expectFirstVisible(pool.material.bof.mesh_uuid, new Vector3().fromArray(pool.material.bof.position_m).add(new Vector3(.008, pool.material.bof.scale_m[1] / 2, .008)));
    f.apply(flowing, 'source');
    expect(f.canvas.dataset.torpedoBofSourceVisible).toBe('false');
    expect(JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}').quantities).toEqual(context.quantities);
    f.apply(flowing, 'overview'); expect(f.camera.near).toBe(.001); expect(f.camera.far).toBe(10000);
    expect(JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}').original_bof.preserved).toBe(true);
  } finally { f.dispose(); }
});

it('atomically renders the downstream owner before the transport observation and clears it on upstream reset', async () => {
  const onReceipt = vi.fn<(receipt: BofProcessReceipt | null, reason: string) => void>(), f = await fixture(onReceipt);
  try {
    f.apply(initialTorpedoBofState(), 'follow'); await vi.waitFor(() => expect(f.binding).toHaveBeenCalled());
    const binding = f.binding.mock.calls.at(-1)?.[0]; if (!binding) throw new Error('Actual transfer binding required');
    const admission = { tapping: f.context.tappingState, bindingKey: torpedoBofBindingKey(binding), sourceReady: true, hardwareReady: true };
    const loaded = stageTorpedoBof(initialTorpedoBofState(admission.bindingKey), admission), docked = advanceTorpedoBof(departTorpedoBof(loaded, admission), 100), returned = advanceTorpedoBof(setTorpedoBofGate(docked, true, true), 100);
    f.apply(returned, 'discharge', 'context', { state: initialBofProcessState(), view: 'source' });
    await vi.waitFor(() => expect(onReceipt.mock.calls.some(([receipt]) => receipt !== null)).toBe(true));
    const receipt = onReceipt.mock.calls.find(([receipt]) => receipt !== null)?.[0]; if (!receipt) throw new Error('Actual BOF receipt required');
    const initial = initialBofProcessState(bofProcessBindingKey(receipt)), flowing = advanceBofProcess(setBofProcessGate(advanceBofProcess(startBofProcess(initial, true), 6), true, true), 4);
    f.apply(returned, 'discharge', 'context', { state: flowing, view: 'outlet' });
    const transport = JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}'), process = JSON.parse(f.canvas.dataset.bofProcessObservation ?? '{}');
    expect(transport.inventory_owner).toBe('bof_process'); expect(transport.cumulative.arrived).toBe(1);
    expect(transport.material.bof.mesh_uuid).toBe(receipt.pool_uuid); expect(process.pool.mesh_uuid).toBe(receipt.pool_uuid);
    expect(transport.material_volumes_m3.bof).toBeCloseTo(4e-6, 13); expect(process.material_volumes_m3.bof).toBeCloseTo(4e-6, 13);
    expect(process.quantities).toEqual({ bof: .5, transit: .15000000000000002, ladle: .35 });
    f.apply(resetTorpedoBof(returned, admission), 'follow', 'context', { state: flowing, view: 'design' });
    expect(f.canvas.dataset.bofProcessActive).toBe('false'); expect(f.canvas.dataset.bofProcessObservation).toBeUndefined();
    expect(JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}').quantities).toEqual({ car: 1, transfer: 0, bof: 0 });
  } finally { f.dispose(); }
});

it('refuses a mismatched source hash and never substitutes the historical PostBF replay for physical readiness', async () => {
  const f = await fixture();
  try {
    f.viewport.apply({ ...f.context, record: { ...f.context.record, bof: { ...f.context.record.bof, sha256: '0'.repeat(64) } }, snapshot: { state: initialTorpedoBofState(), view: 'follow' } });
    await vi.waitFor(() => expect(f.ready).toHaveBeenLastCalledWith(false, expect.stringContaining('SHA-256'), expect.objectContaining({ tappingEpoch: 0 })));
    expect(f.binding).not.toHaveBeenCalled(); expect(f.canvas.dataset.torpedoBofSourceVisible).toBe('false');
    expect(f.canvas.dataset.torpedoBofActive).toBe('false');
  } finally { f.dispose(); }
});

it('keeps an actual original BOF visible instead of its proxy through source inspection and a same-car local reset', async () => {
  const f = await fixture(), factory = createFactoryContext(f.topology);
  f.scene.add(factory);
  const proxy = factory.children.find(object => object.userData.footprintId === 'fp:BOF-A');
  if (!proxy) throw new RangeError('Actual factory BOF proxy required');
  const original = await loadPostBFScene(f.context.record, f.source, new AbortController().signal);
  original.group.visible = false; f.scene.add(original.group);
  try {
    f.apply(initialTorpedoBofState(), 'follow'); await vi.waitFor(() => expect(f.binding).toHaveBeenCalled());
    const binding = f.binding.mock.calls.at(-1)?.[0];
    if (!binding) throw new RangeError('Actual transfer binding required');
    const admission = { tapping: f.context.tappingState, bindingKey: torpedoBofBindingKey(binding), sourceReady: true, hardwareReady: true };
    const loaded = stageTorpedoBof(initialTorpedoBofState(admission.bindingKey), admission), paused = pauseTorpedoBof(advanceTorpedoBof(departTorpedoBof(loaded, admission), 1));
    f.apply(paused, 'follow'); syncTorpedoBofProxy(factory, f.scene);
    const before = JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}');
    expect(proxy.visible).toBe(false);
    const nativeTransfer = f.scene.getObjectByName('torpedoBofOriginalBOF'), nativeInspection = original.group.getObjectByName('postBFNativeBOF');
    if (!nativeTransfer || !nativeInspection) throw new RangeError('Both verified original BOF instances required');
    expect(nativeTransfer.visible).toBe(true);
    f.apply(paused, 'source'); f.tapping.setActive(false); original.group.visible = true; original.sample('landed', 0);
    expect(syncTorpedoBofProxy(factory, f.scene)).toBe(true);
    expect(proxy.visible).toBe(false); expect(nativeTransfer.visible).toBe(false); expect(nativeInspection.visible).toBe(true);
    const inspected = JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}');
    expect(inspected.quantities).toEqual(before.quantities); expect(inspected.car_world_matrix).toEqual(before.car_world_matrix);
    original.group.visible = false; f.tapping.setActive(true); f.apply(resetTorpedoBof(paused, admission), 'follow');
    expect(syncTorpedoBofProxy(factory, f.scene)).toBe(true); expect(proxy.visible).toBe(false); expect(nativeTransfer.visible).toBe(true);
    const reset = JSON.parse(f.canvas.dataset.torpedoBofObservation ?? '{}');
    expect(reset.car_uuid).toBe(before.car_uuid); expect(reset.quantities).toEqual({ car: 1, transfer: 0, bof: 0 });
    f.viewport.apply({ ...f.context, active: false, snapshot: { state: loaded, view: 'source' } });
    expect(syncTorpedoBofProxy(factory, f.scene)).toBe(false); expect(proxy.visible).toBe(true);
  } finally { original.group.removeFromParent(); original.dispose(); f.dispose(); }
});
