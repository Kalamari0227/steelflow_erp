import { Box3, BoxGeometry, Group, Mesh, Quaternion, Raycaster, Vector3 } from 'three';
import type { BFTappingScene } from './bfTappingScene';
import { BF_TAPPING_TRACER_VOLUME_M3 } from './bfTappingDesign';
import { buildTorpedoBofHardware, TORPEDO_BOF_DRAIN } from './torpedoBofHardware';
import { sampleTorpedoBof, TORPEDO_BOF_TIMING } from './torpedoBofState';
import type { TorpedoBofState } from './torpedoBofState';
import { disposeRouteGroup } from './routeScene';
import { torpedoBofBindingKey } from './torpedoBofBinding';
import type { TorpedoBofBinding } from './torpedoBofBinding';
export { torpedoBofBindingKey } from './torpedoBofBinding';
export type { TorpedoBofBinding } from './torpedoBofBinding';
export function createTorpedoBofScene(tapping: BFTappingScene, nativeBOF: Group, binding: TorpedoBofBinding) {
  if (tapping.observe().sample_uuid !== binding.sample_uuid || nativeBOF.userData.sourceSha256 !== binding.source_bof_sha256) throw new RangeError('Original sample and verified BOF binding required');
  nativeBOF.updateWorldMatrix(true, true);
  const tilt = nativeBOF.getObjectByName('vessel_tilt'), shell = nativeBOF.getObjectByName('refractory_vessel'), lining = nativeBOF.getObjectByName('refractory_lining');
  if (!tilt || !(shell instanceof Mesh) || !(lining instanceof Mesh) || tilt.quaternion.angleTo(new Quaternion()) > 1e-8) throw new RangeError('Actual upright original BOF vessel and lining required');
  const floorHits = new Raycaster(new Vector3(178.3, 4.8, 9.6), new Vector3(0, -1, 0), 0, 5).intersectObjects([shell, lining]);
  const floor = floorHits[0];
  if (!floor || Math.abs(floor.point.y - 1.149999976) > 1e-5) throw new RangeError('Actual original BOF interior floor triangle required');
  const sourceGeometries = [shell.geometry, lining.geometry], carOrigin = tapping.car.position.clone();
  const hardware = buildTorpedoBofHardware(tapping, nativeBOF), group = hardware.group;
  group.userData = { origin: 'NEW_DESIGN', authority: 'local_design', design_revision: 'bottom-discharge-v2', mass_capacity_kg: null };
  const material = Array.isArray(tapping.received.material) ? tapping.received.material.map(value => value.clone()) : tapping.received.material.clone(), unit = new BoxGeometry(1, 1, 1);
  const sump = new Mesh(unit, material), bofPool = new Mesh(unit, material), stream = new Group();
  sump.name = 'sameTracerCarDrainPassage'; bofPool.name = 'sameTracerOriginalBOFInventory'; stream.name = 'sameTracerBOFFreeStream';
  tapping.car.add(sump); group.add(bofPool, stream);
  sump.visible = false; bofPool.visible = false;
  const streams: Mesh[] = [];
  let active = false, lastState: TorpedoBofState | null = null, receipt = 0, bofRendererOwned = false;
  const renderCar = (quantity: number) => {
    const frame = lastState ? sampleTorpedoBof(lastState, receipt) : null;
    const q = frame && lastState?.stage !== 'waiting-load' && lastState?.stage !== 'loaded' ? frame.quantities.car : quantity;
    const bottom = frame?.gate ? TORPEDO_BOF_DRAIN.gateBottom : TORPEDO_BOF_DRAIN.gateTop;
    const volume = Math.max(0, q) * BF_TAPPING_TRACER_VOLUME_M3, area = TORPEDO_BOF_DRAIN.width ** 2;
    const throatVolume = Math.min(volume, -bottom * area), poolHeight = (volume - throatVolume) / (.04 ** 2);
    sump.scale.set(.008, throatVolume / area, .008); sump.position.set(-.25, bottom + throatVolume / area / 2, 0); sump.visible = throatVolume > 0;
    tapping.received.scale.set(.04, poolHeight, .04); tapping.received.position.set(-.25, poolHeight / 2, 0); tapping.received.visible = poolHeight > 0;
    return poolHeight > 0 ? poolHeight : bottom + throatVolume / area;
  };
  tapping.setReceiverRenderer(renderCar);
  const actual = (mesh: Mesh) => {
    mesh.updateWorldMatrix(true, false);
    const scale = mesh.getWorldScale(new Vector3());
    return { mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null, visible: active && mesh.visible, position_m: mesh.getWorldPosition(new Vector3()).toArray(), scale_m: scale.toArray(), world_matrix: mesh.matrixWorld.toArray(), volume_m3: active && mesh.visible ? Math.abs(scale.x * scale.y * scale.z) : 0 };
  };
  const observe = () => {
    group.updateWorldMatrix(true, true); tapping.car.updateWorldMatrix(true, true);
    const carPool = actual(tapping.received), passage = actual(sump), bof = actual(bofPool), flowing = streams.filter(mesh => mesh.visible).map(actual);
    const q = lastState ? sampleTorpedoBof(lastState, receipt) : null;
    const support: { name: string; uuid: string; world_matrix: number[]; bounds_m: Box3 }[] = [];
    for (const root of [group, tapping.car]) root.traverse(object => {
      if (object instanceof Mesh && object !== sump && object !== tapping.received && object !== bofPool && !streams.includes(object)) support.push({ name: object.name, uuid: object.uuid, world_matrix: object.matrixWorld.toArray(), bounds_m: new Box3().setFromObject(object) });
    });
    return { active, authority: 'local_design', live_execution: false, binding, binding_key: torpedoBofBindingKey(binding), phase: q?.stage ?? 'waiting-load', motion_phase: q?.phase ?? 'unlock', status: lastState?.status ?? 'ready', epoch: lastState?.epoch ?? 0,
      clock: { outbound_s: lastState?.motion_s ?? 0, transfer_s: lastState?.transfer_s ?? 0, return_s: lastState?.return_s ?? 0, total_s: (lastState?.motion_s ?? 0) + (lastState?.transfer_s ?? 0) + (lastState?.return_s ?? 0) },
      car_uuid: tapping.car.uuid, design_car_id: tapping.car.userData.design_car_id, car_position_m: tapping.car.getWorldPosition(new Vector3()).toArray(), car_world_matrix: tapping.car.matrixWorld.toArray(), car_quaternion_xyzw: tapping.car.getWorldQuaternion(new Quaternion()).toArray(), same_received_mesh_uuid: tapping.received.uuid,
      platform_uuid: hardware.platform.uuid, platform_world_matrix: hardware.platform.matrixWorld.toArray(), gate: { ...actual(hardware.gate), bounds_m: new Box3().setFromObject(hardware.gate), open: lastState?.gateOpen ?? false },
      original_bof: { uuid: nativeBOF.uuid, shell_uuid: shell.uuid, lining_uuid: lining.uuid, shell_geometry_uuid: shell.geometry.uuid, lining_geometry_uuid: lining.geometry.uuid, preserved: shell.geometry === sourceGeometries[0] && lining.geometry === sourceGeometries[1], floor_triangle: floor.faceIndex, floor_m: floor.point.toArray(), tilt_quaternion: tilt.quaternion.toArray(), sha256: binding.source_bof_sha256 },
      cumulative: { receipt, departed: q?.departed ?? 0, arrived: q?.arrived ?? 0 }, inventory_owner: bofRendererOwned ? 'bof_process' : 'torpedo', historical_quantities: q?.quantities ?? { car: receipt, transfer: 0, bof: 0 }, quantities: bofRendererOwned ? { car: q?.quantities.car ?? 0, transfer: q?.quantities.transfer ?? 0, bof: bof.volume_m3 / BF_TAPPING_TRACER_VOLUME_M3 } : q?.quantities ?? { car: receipt, transfer: 0, bof: 0 }, material: { car_pool: carPool, car_passage: passage, transfer: flowing, bof },
      material_volumes_m3: { car: carPool.volume_m3 + passage.volume_m3, transfer: flowing.reduce((sum, mesh) => sum + mesh.volume_m3, 0), bof: bof.volume_m3 }, support, foot_contacts: hardware.footContacts, physical_scale: 1, mass_capacity_kg: null,
    };
  };
  const apply = (state: TorpedoBofState, cumulativeReceipt: number) => {
    if (state.bindingKey !== torpedoBofBindingKey(binding)) throw new RangeError('Stale transport binding');
    lastState = state; receipt = cumulativeReceipt;
    const frame = sampleTorpedoBof(state, receipt), q = frame.quantities;
    if (Object.values(q).some(value => !Number.isFinite(value) || value < -1e-10) || Math.abs(q.car + q.transfer + q.bof - receipt) > 1e-9) throw new RangeError('Invalid transport inventory');
    tapping.car.position.copy(frame.position).add(new Vector3(0, carOrigin.y - .34, 0));
    hardware.apply(frame); renderCar(q.car);
    const poolHeight = q.bof * BF_TAPPING_TRACER_VOLUME_M3 / (.04 ** 2);
    if (!bofRendererOwned) { bofPool.scale.set(.04, poolHeight, .04); bofPool.position.set(178.3, floor.point.y + poolHeight / 2, 9.6); bofPool.visible = q.bof > 0; }
    streams.forEach(mesh => { mesh.visible = false; });
    let index = 0;
    const outlet = tapping.car.localToWorld(new Vector3(-.25, TORPEDO_BOF_DRAIN.gateBottom, 0));
    for (const interval of state.intervals) {
      const lo = Math.max(0, state.transfer_s - (interval.end_s ?? state.transfer_s)), hi = Math.min(TORPEDO_BOF_TIMING.transit_s, state.transfer_s - interval.start_s);
      if (hi <= lo) continue;
      const points = [lo, hi, ...Array.from({ length: 25 }, (_, i) => i / 24 * TORPEDO_BOF_TIMING.transit_s)].filter(age => age >= lo && age <= hi).sort((a, b) => a - b);
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i];
        if (a === undefined || b === undefined || b - a < 1e-12) continue;
        const volume = (frame.cumulativeAt(a) - frame.cumulativeAt(b)) * BF_TAPPING_TRACER_VOLUME_M3;
        if (volume <= 1e-20) continue;
        let mesh = streams[index++];
        if (!mesh) { mesh = new Mesh(unit, material); mesh.name = `sameTracerBOFStream:${streams.length}`; streams.push(mesh); stream.add(mesh); }
        const y = (age: number) => outlet.y + (floor.point.y + poolHeight - outlet.y) * age / TORPEDO_BOF_TIMING.transit_s;
        const top = y(a), bottom = y(b), length = top - bottom, width = Math.sqrt(volume / length);
        mesh.scale.set(width, length, width); mesh.position.set(outlet.x, (top + bottom) / 2, outlet.z); mesh.visible = true;
      }
    }
    return observe();
  };
  return { group, hardware, nativeBOF, binding, bofPool, apply, observe,
    setBofRendererOwned: (owned: boolean) => { bofRendererOwned = owned; },
    setActive: (enabled: boolean) => { active = enabled; group.visible = enabled; nativeBOF.visible = enabled; },
    dispose: () => { tapping.setReceiverRenderer(null); tapping.car.position.copy(carOrigin); sump.removeFromParent(); hardware.dispose(); hardware.modification.removeFromParent(); disposeRouteGroup(hardware.modification); group.removeFromParent(); disposeRouteGroup(group); unit.dispose(); },
  };
}
export type TorpedoBofScene = ReturnType<typeof createTorpedoBofScene>;
