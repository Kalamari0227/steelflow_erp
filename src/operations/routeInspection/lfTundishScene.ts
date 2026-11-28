import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { FirstLadleLfScene } from './firstLadleLfScene';
import { sampleFirstLadleLf } from './firstLadleLfState';
import type { LfRefiningScene } from './lfRefiningScene';
import type { LfRefiningState } from './lfRefiningState';
import { lfTundishAdmissionReady, lfTundishBindingKey } from './lfTundishBinding';
import type { LfTundishReceipt } from './lfTundishBinding';
import { LF_TUNDISH_DESIGN as d, LfTundishGeometryError } from './lfTundishDesign';
import { buildLfTundishHardware } from './lfTundishHardware';
import { createLfTundishCollisionCheck, lfTundishMeshFact, lfTundishMeshVolume } from './lfTundishGeometry';
import { lfTundishLiquidShape } from './lfTundishLiquid';
import { resolveLfTundishSource } from './lfTundishSource';
import { LF_TUNDISH_DURATION_S, LF_TUNDISH_POUR_START_S, initialLfTundishState, lfTundishDeparture, lfTundishLip, lfTundishPourAngle, sampleLfTundish } from './lfTundishState';
import type { LfTundishState } from './lfTundishState';
import { disposeRouteGroup } from './routeScene';
import type { CastMoldVolumes } from './castMoldState';

export function createLfTundishScene(dock: FirstLadleLfScene, refining: LfRefiningScene, state: LfRefiningState, world: Object3D) {
  const previous = refining.observe(), docking = dock.observe(), source = resolveLfTundishSource(world);
  if (!previous.completion_verified || !docking.docking_verified || state.status !== 'finished' || state.stage !== 'refined' || state.bindingKey !== previous.binding_key || state.epoch !== previous.epoch) throw new LfTundishGeometryError('현재 정련 완료·동일 래들 실제 도킹 증명 필요');
  const bowl = dock.vessel.children.filter((object): object is Mesh => object instanceof Mesh && dock.receipt.bowl_meshes.some(pin => pin.mesh_uuid === object.uuid)), pool = dock.vessel.children.find((object): object is Mesh => object instanceof Mesh && object.uuid === dock.receipt.pool.mesh_uuid);
  const floor = bowl.find(mesh => mesh.name === 'bofProcessReceiverFloor');
  if (bowl.length !== 5 || !pool || !floor || Math.abs(lfTundishMeshVolume(pool) - d.volume_m3) > 1e-12) throw new LfTundishGeometryError('같은 bowl5+pool1·실제 8mL 필요');
  const hardware = buildLfTundishHardware(dock), group = new Group(); group.name = 'lfTundishSameSampleTransfer'; group.add(hardware.group);
  const receipt: LfTundishReceipt = { refining: refining.receipt, refining_binding_key: state.bindingKey, refining_epoch: state.epoch, design_revision: d.revision, vessel_uuid: dock.vessel.uuid, bowl_uuids: bowl.map(mesh => mesh.uuid), pool_uuid: pool.uuid, native_cast_uuid: source.root.uuid, native_cast_sha256: source.sha256, receiver_mesh_uuid: source.floor.uuid, receiver_floor_y: source.floor_y, initial_volume_m3: d.volume_m3, docking_verified: docking.docking_verified, refining_verified: previous.completion_verified, geometry_ready: true };
  if (!lfTundishAdmissionReady({ ready: true, refiningState: state, refiningReceipt: refining.receipt, receipt })) throw new LfTundishGeometryError('현재 계보 계약 불일치');
  const key = lfTundishBindingKey(receipt), sourceSample = receipt.refining.docking.upstream.binding.sample_uuid;
  const pins = bowl.map(mesh => ({ mesh, geometry: mesh.geometry, material: mesh.material, parent: mesh.parent, matrix: mesh.matrix.clone() }));
  const poolPin = { geometry: pool.geometry, position: pool.position.clone(), quaternion: pool.quaternion.clone(), scale: pool.scale.clone(), visible: pool.visible, userData: { ...pool.userData } }, vesselPin = { position: dock.vessel.position.clone(), quaternion: dock.vessel.quaternion.clone() };
  const dockPose = sampleFirstLadleLf({ bindingKey: docking.binding_key, epoch: docking.epoch, elapsed_s: docking.elapsed_s, stage: 'received', status: 'finished', stop_at_s: null }, dock.hardware.dockTop);
  const material = new MeshStandardMaterial({ color: '#ff9b35', emissive: '#d84606', emissiveIntensity: .65, roughness: .25 });
  const receiver = new Mesh(new BoxGeometry(1, 1, 1), material); receiver.name = 'lfTundishOriginalReceiverSameSample'; receiver.userData = { origin: 'NEW_DESIGN_LIQUID', source_sample_uuid: sourceSample, upstream_pool_uuid: pool.uuid }; receiver.visible = false; group.add(receiver);
  const flow = Array.from({ length: 64 }, (_, index) => { const mesh = new Mesh(new BoxGeometry(1, 1, 1), material); mesh.name = `lfTundishFiniteLiquid:${index}`; mesh.userData = { origin: 'NEW_DESIGN_LIQUID', source_sample_uuid: sourceSample, upstream_pool_uuid: pool.uuid }; mesh.visible = false; group.add(mesh); return mesh; });
  const flowBase = flow.map(mesh => Float32Array.from(mesh.geometry.getAttribute('position').array));
  const collisions = createLfTundishCollisionCheck(world, hardware.group, bowl, pool, [dock.hardware.cart], sourceSample);
  const sweepProof = { method: 'continuous relative axis translation; full radial envelope about actual trunnion for rotation; original carrier internal proof inherited', intervals: 0, checked_mesh_sweeps: 0, static_meshes: 0 };
  const preflightPose = (time: number) => {
    const pose = sampleLfTundish({ ...initialLfTundishState(key), stage: 'engage', status: 'running', elapsed_s: time });
    hardware.apply(pose); dock.vessel.position.fromArray(pose.position_m); dock.vessel.rotation.set(0, 0, -pose.angle_rad);
    dock.hardware.apply({ ...dockPose, bowl_position_m: [pose.old_carrier_x, pose.position_m[1], 9.6], fork_top_m: pose.fork_top_y });
    dock.group.updateWorldMatrix(true, true); hardware.group.updateWorldMatrix(true, true); return collisions.capture();
  };
  try {
    const times = [0, 1, 2, 5, 6.8, 7.4, 8, 13, 37, 38, 40, 41, 44, 52, 53, 56];
    let start = preflightPose(0);
    for (const time of times.slice(1)) {
      const end = preflightPose(time), rotating = time >= 44 && time !== 53;
      const result = collisions.checkSweep(start, end, rotating ? { meshes: new Set([...hardware.pivot.children.filter((object): object is Mesh => object instanceof Mesh), ...bowl]), pivot: dock.vessel.getWorldPosition(new Vector3()) } : undefined);
      sweepProof.intervals++; sweepProof.checked_mesh_sweeps += result.checked_mesh_sweeps; sweepProof.static_meshes = result.static_meshes; start = end;
    }
  } finally { dock.vessel.position.copy(vesselPin.position); dock.vessel.quaternion.copy(vesselPin.quaternion); dock.hardware.apply(dockPose); dock.group.updateWorldMatrix(true, true); }
  let lastState = initialLfTundishState(key), frame = sampleLfTundish(lastState), active = false, claimed = false, collisionProof = { valid: true, checked_pairs: 0, static_candidates: 0, static_meshes: 0, method: 'not moved' };
  let liquidVolume: number = d.volume_m3, liquidCapacity = .000512, lastLiquidAngle = NaN, lastLiquidVolume = NaN;
  let moldCustody: { readonly key: string; readonly volumes: () => CastMoldVolumes; readonly measuredDownstream: () => Omit<CastMoldVolumes, 'tundish'>; readonly owner?: () => string; readonly form?: () => string; readonly onRevoke: () => void } | null = null;
  const restorePool = () => { if (pool.geometry !== poolPin.geometry) pool.geometry.dispose(); pool.geometry = poolPin.geometry; if (pool.parent === dock.vessel) { pool.position.copy(poolPin.position); pool.quaternion.copy(poolPin.quaternion); pool.scale.copy(poolPin.scale); pool.visible = poolPin.visible; } pool.userData = { ...poolPin.userData }; lastLiquidAngle = NaN; lastLiquidVolume = NaN; };
  const reset = () => {
    const revoked = moldCustody; moldCustody = null; revoked?.onRevoke();
    if (receiver.parent !== group) group.attach(receiver);
    restorePool(); dock.vessel.position.copy(vesselPin.position); dock.vessel.quaternion.copy(vesselPin.quaternion); dock.hardware.apply(dockPose);
    receiver.visible = false; flow.forEach(mesh => { mesh.visible = false; });
    lastState = initialLfTundishState(key, lastState.epoch + 1); frame = sampleLfTundish(lastState); liquidVolume = d.volume_m3;
    dock.releaseTundish(key); claimed = false; hardware.apply(frame); group.updateWorldMatrix(true, true); dock.group.updateWorldMatrix(true, true);
  };
  const preserved = () => source.preserved() && dock.observe().original_lf.preserved && pins.every(pin => pin.mesh.parent === pin.parent && pin.mesh.geometry === pin.geometry && pin.mesh.material === pin.material && pin.mesh.matrix.equals(pin.matrix));
  const observe = () => {
    group.updateWorldMatrix(true, true); dock.group.updateWorldMatrix(true, true);
    const poolVolume = pool.visible ? lfTundishMeshVolume(pool) : 0, receiverVolume = receiver.visible ? lfTundishMeshVolume(receiver) : 0, flowVolume = flow.reduce((sum, mesh) => sum + (mesh.visible ? lfTundishMeshVolume(mesh) : 0), 0);
    const receiverBounds = new Box3().setFromObject(receiver, true), floorHit = new Raycaster(new Vector3(d.receiver_center[0], source.floor_y + .01, d.receiver_center[2]), new Vector3(0, -1, 0), 0, .02).intersectObject(source.floor)[0];
    const contactValid = Boolean(floorHit && Math.abs(floorHit.point.y - source.floor_y) < 1e-8 && (!receiver.visible || Math.abs(receiverBounds.min.y - floorHit.point.y) < 1e-8));
    const downstream = moldCustody?.volumes(), downstreamMeasured = moldCustody?.measuredDownstream();
    const support = hardware.support(floor, frame.carrier_owned), total = poolVolume + receiverVolume + flowVolume + (downstreamMeasured ? Object.values(downstreamMeasured).reduce((sum, volume) => sum + volume, 0) : 0);
    const originals = preserved(), complete = lastState.elapsed_s === LF_TUNDISH_DURATION_S && frame.volumes.ladle === 0 && frame.volumes.air === 0 && frame.volumes.tundish === d.volume_m3 && poolVolume === 0 && flowVolume === 0 && Math.abs(receiverVolume - d.volume_m3) < 1e-12 && contactValid && support.valid && originals;
    return { authority: 'local_design', live_execution: false, design_revision: d.revision, binding_key: key, epoch: lastState.epoch, stage: lastState.stage, status: lastState.status, elapsed_s: lastState.elapsed_s, active,
      current_owner: moldCustody?.owner?.() ?? (moldCustody ? downstream?.mold === d.volume_m3 ? 'original_mold_local_sample' : 'cast_mold' : frame.volumes.tundish === d.volume_m3 ? 'original_tundish_local_sample' : claimed ? 'lf_tundish' : 'first_ladle_lf'), source_sample_uuid: sourceSample, form: moldCustody?.form?.() ?? 'LIQUID_STEEL', volumes: downstream ? { lf: 0, ladle: 0, ...downstream } : frame.volumes, downstream_volumes_m3: downstream ?? null, receipt_is_history: Boolean(moldCustody), physical_handoff: frame.handoff, source_route_status: 'gap',
      vessel: { uuid: dock.vessel.uuid, world_matrix: dock.vessel.matrixWorld.toArray(), angle_rad: frame.angle_rad }, bowl: bowl.map(lfTundishMeshFact), material: { ...lfTundishMeshFact(pool), clipped_volume_m3: liquidVolume, lip_capacity_m3: liquidCapacity, original_geometry_uuid: poolPin.geometry.uuid },
      flow: flow.filter(mesh => mesh.visible).map(lfTundishMeshFact), measured_volumes_m3: downstreamMeasured ? { ladle: poolVolume, tundish: receiverVolume, ...downstreamMeasured } : { ladle: poolVolume, air: flowVolume, tundish: receiverVolume }, total_mesh_volume_m3: total,
      receiver: { original_mesh_uuid: source.floor.uuid, original_geometry_uuid: source.floor.geometry.uuid, floor_y: source.floor_y, contacts: source.contacts, contact_valid: contactValid, pool: lfTundishMeshFact(receiver), representation: 'local 0.1m × 0.1m sample patch; maximum depth 0.8mm' },
      support, hardware: { fixed: hardware.fixed.children.filter((mesh): mesh is Mesh => mesh instanceof Mesh).map(lfTundishMeshFact), trolley_world_matrix: hardware.trolley.matrixWorld.toArray(), cradle_world_matrix: hardware.cradle.matrixWorld.toArray(), pivot_world_matrix: hardware.pivot.matrixWorld.toArray(), chains: hardware.cables.map(lfTundishMeshFact), moving: [...hardware.trolley.children, ...hardware.cradle.children, ...hardware.pivot.children].filter((mesh): mesh is Mesh => mesh instanceof Mesh).map(lfTundishMeshFact) },
      lip: { inner_m: lfTundishLip(frame.angle_rad, false), outer_m: lfTundishLip(frame.angle_rad), transit_s: d.lip_transit_s, passage: 'existing open top over finite wall thickness; no bottom opening' },
      originals_preserved: originals, original_cast: { uuid: source.root.uuid, sha256: source.sha256, world_matrix: source.root.matrixWorld.toArray() }, collision_proof: { ...collisionProof, continuous: sweepProof }, receipt_verified: complete || Boolean(moldCustody && originals && frame.handoff === 'RECEIVED_LOCAL_DESIGN'), receipt };
  };
  const flowPoint = (emission: number, time: number) => {
    const angle = lfTundishPourAngle(emission), age = time - emission, inner = lfTundishLip(frame.angle_rad, false), outer = lfTundishLip(angle);
    if (age <= d.lip_transit_s) { const u = Math.max(0, age / d.lip_transit_s), currentOuter = lfTundishLip(frame.angle_rad); return new Vector3(inner[0] + (currentOuter[0] - inner[0]) * u, inner[1] + (currentOuter[1] - inner[1]) * u, d.pour_z); }
    const fall = age - d.lip_transit_s, speed = .01 / d.lip_transit_s;
    return new Vector3(outer[0] + speed * Math.cos(angle) * fall, outer[1] - speed * Math.sin(angle) * fall - d.gravity * fall * fall / 2, d.pour_z);
  };
  const apply = (next: LfTundishState, enabled: boolean) => {
    if (next.bindingKey !== key) throw new LfTundishGeometryError('오래된 용강·정련 binding');
    if (!Number.isSafeInteger(next.epoch) || next.epoch < lastState.epoch || next.epoch === lastState.epoch && next.elapsed_s < lastState.elapsed_s - 1e-9) throw new LfTundishGeometryError('오래된 epoch·역행 시각');
    if (!source.preserved()) throw new LfTundishGeometryError('원본 CAST 변경');
    collisions.assertPreserved();
    const nextFrame = sampleLfTundish(next);
    if (!nextFrame.owned && claimed) reset();
    if (nextFrame.owned && !claimed) { dock.claimTundish({ key, volumes: () => moldCustody ? { lf: 0, ladle: 0, ...moldCustody.volumes() } : frame.volumes, handoff: () => frame.handoff, owner: () => moldCustody?.owner?.() ?? (moldCustody ? moldCustody.volumes().mold === d.volume_m3 ? 'original_mold_local_sample' : 'cast_mold' : 'lf_tundish') }); claimed = true; }
    lastState = next; frame = nextFrame; active = enabled; group.visible = enabled;
    if (!frame.owned) { hardware.apply(frame); return observe(); }
    dock.hardware.apply({ ...dockPose, bowl_position_m: [frame.old_carrier_x, frame.position_m[1], 9.6], fork_top_m: frame.fork_top_y });
    dock.vessel.position.fromArray(frame.position_m); dock.vessel.rotation.set(0, 0, -frame.angle_rad); hardware.apply(frame);
    const remaining = frame.volumes.lf + frame.volumes.ladle;
    if (remaining > 1e-16) {
      if (lastLiquidAngle !== frame.angle_rad || lastLiquidVolume !== remaining) {
        const shape = lfTundishLiquidShape(frame.angle_rad, remaining); if (pool.geometry !== poolPin.geometry) pool.geometry.dispose(); pool.geometry = shape.geometry; pool.position.set(shape.origin[0], shape.origin[1] + .05, 0); pool.quaternion.identity(); pool.scale.set(1, 1, 1); liquidVolume = shape.volume_m3; liquidCapacity = shape.capacity_m3; lastLiquidAngle = frame.angle_rad; lastLiquidVolume = remaining;
      }
      pool.visible = true; pool.userData = { ...poolPin.userData, source_sample_uuid: sourceSample, origin: 'SAME_SAMPLE_GRAVITY_CLIPPED' };
    } else { pool.visible = false; liquidVolume = 0; }
    if (!moldCustody) {
      const height = frame.volumes.tundish / (d.receiver_width * d.receiver_depth);
      receiver.scale.set(d.receiver_width, height, d.receiver_depth); receiver.position.set(d.receiver_center[0], source.floor_y + height / 2, d.receiver_center[2]); receiver.visible = height > 0;
    }
    const start = frame.arrived_emission_s, end = Math.min(next.elapsed_s, LF_TUNDISH_POUR_START_S + 8);
    for (let i = 0; i < flow.length; i++) {
      const mesh = flow[i], base = flowBase[i]; if (!mesh || !base) continue;
      const a = start + (end - start) * i / flow.length, b = start + (end - start) * (i + 1) / flow.length, volume = lfTundishDeparture(b) - lfTundishDeparture(a);
      mesh.visible = volume > 1e-18 && frame.volumes.air > 1e-18;
      if (!mesh.visible) continue;
      const bottom = flowPoint(a, next.elapsed_s), top = flowPoint(b, next.elapsed_s), length = top.y - bottom.y;
      if (length <= 0) throw new LfTundishGeometryError('열린 유로의 낙하 순서 불일치');
      const width = volume / (length * .002), shear = (top.x - bottom.x) / width, p = mesh.geometry.getAttribute('position');
      for (let j = 0; j < p.count; j++) p.setX(j, (base[j * 3] ?? 0) + shear * (base[j * 3 + 1] ?? 0)); p.needsUpdate = true; mesh.geometry.computeBoundingBox(); mesh.geometry.computeBoundingSphere();
      mesh.position.copy(bottom).add(top).multiplyScalar(.5); mesh.position.x += width / 2; mesh.scale.set(width, length, .002); mesh.userData.volume_m3 = volume;
    }
    dock.group.updateWorldMatrix(true, true); group.updateWorldMatrix(true, true);
    collisionProof = collisions.check();
    const observation = observe();
    if (!observation.originals_preserved || !observation.support.valid || !moldCustody && !observation.receiver.contact_valid || Math.abs(observation.total_mesh_volume_m3 - d.volume_m3) > 1e-10) throw new LfTundishGeometryError('실제 체적·연속 지지·원본 바닥 접촉 불일치');
    return observation;
  };
  hardware.apply(frame);
  return { group, hardware, receipt, source, receiver, predecessorLiquid: [pool, ...flow] as const, apply, observe, reset,
    claimMold: (custody: NonNullable<typeof moldCustody>) => { if (!moldCustody && !observe().receipt_verified || moldCustody && moldCustody.key !== custody.key) throw new LfTundishGeometryError('실제 전량 수신·단일 몰드 소유권 필요'); moldCustody = custody; },
    releaseMold: (custodyKey: string) => { if (moldCustody?.key !== custodyKey) return false; moldCustody = null; return true; },
    moldOwnedBy: (custodyKey: string) => moldCustody?.key === custodyKey,
    moldSourceCurrent: (bindingKey: string, epoch: number) => lastState.bindingKey === bindingKey && lastState.epoch === epoch && lastState.stage === 'received' && lastState.status === 'finished',
    prepare: (enabled: boolean) => { active = enabled; group.visible = enabled; }, dispose: () => { reset(); group.removeFromParent(); disposeRouteGroup(group); } };
}
export type LfTundishScene = ReturnType<typeof createLfTundishScene>;
