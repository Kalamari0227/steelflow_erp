import { Box3, Color, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { CastMoldScene } from './castMoldScene';
import type { CastMoldState } from './castMoldState';
import { castMoldBindingKey } from './castMoldBinding';
import { castStrandAdmissionReady, castStrandBindingKey } from './castStrandBinding';
import type { CastStrandReceipt } from './castStrandBinding';
import { CAST_STRAND_DESIGN as d, CastStrandGeometryError } from './castStrandDesign';
import { CAST_STRAND_DURATION_S, initialCastStrandState, sampleCastStrand } from './castStrandState';
import type { CastStrandFirstReceipt, CastStrandState, CastStrandView } from './castStrandState';
import { buildCastStrandHardware } from './castStrandHardware';
import { createCastStrandNative } from './castStrandNative';
import { createCastStrandCollision, castStrandTriangles } from './castStrandGeometry';
import { observeCastStrandSupport } from './castStrandSupport';
import { createCastStrandComparison } from './castStrandComparison';
import { createCastStrandHardwareProof } from './castStrandHardwareProof';
import { createCastStrandSweep } from './castStrandSweep';
import { buildCastStrandReceiverGuideHardware } from './castStrandReceiverGuideHardware';
import { createCastStrandReceiverGuide } from './castStrandReceiverGuide';
import { bindCastStrandG08Native } from './castStrandG08NativeBinding';
import { buildCastStrandG08Hardware } from './castStrandG08Hardware';
import { createCastStrandG08Prefix } from './castStrandG08Prefix';
import { createCastStrandG08Receiver } from './castStrandG08Receiver';
import { proveCastStrandGuideParkedRotation } from './castStrandReceiverGuideParked';
import { lfTundishMeshFact, lfTundishMeshVolume } from './lfTundishGeometry';
import { disposeRouteGroup } from './routeScene';

export function createCastStrandScene(upstream: CastMoldScene, state: CastMoldState, world: Object3D, options: { readonly installationProfile?: 'native-v5' | 'original-guide-only' } = {}) {
  const installationProfile = options.installationProfile ?? 'native-v5';
  const previous = upstream.observe(), pool = upstream.receiver, source = upstream.source;
  const bounds = new Box3().setFromObject(pool, true), center = bounds.getCenter(new Vector3()), size = bounds.getSize(new Vector3());
  if (!previous.receipt_verified || previous.receipt_is_history || previous.status !== 'finished' || previous.stage !== 'received' || !upstream.strandSourceCurrent(state.bindingKey, state.epoch)
    || state.bindingKey !== castMoldBindingKey(upstream.receipt) || state.epoch !== previous.epoch || previous.volumes.tundish !== 0 || previous.volumes.nozzle !== 0 || previous.volumes.air !== 0 || previous.volumes.mold !== d.volume_m3
    || previous.receiver.pool.mesh_uuid !== pool.uuid || pool.userData.source_sample_uuid !== previous.source_sample_uuid || pool.userData.form !== 'LIQUID_STEEL' || !pool.visible || Math.abs(lfTundishMeshVolume(pool) - d.volume_m3) > 1e-12 || center.distanceTo(new Vector3(...d.initial_center_m)) > 1e-7 || size.distanceTo(new Vector3(...d.size_m)) > 1e-7 || !previous.receiver.contact_valid) throw new CastStrandGeometryError('현재 실제 몰드·같은 8mL receiver 수신 필요');
  const roll = source.root.getObjectByName(d.native_roll_name), surface = source.root.getObjectByName(d.native_surface_name);
  if (!roll || !(surface instanceof Mesh) || roll.getWorldPosition(new Vector3()).distanceTo(new Vector3(...d.native_roll_center_m)) > 1e-7) throw new CastStrandGeometryError('계약의 실제 원본 두 번째 롤 필요');
  const face = castStrandTriangles(surface)[d.native_triangle], normal = face?.getNormal(new Vector3());
  if (!face || !normal || normal.distanceTo(new Vector3(...d.contact_normal)) > 1e-7 || Math.abs(normal.dot(new Vector3(...d.contact_point_m).sub(face.a))) > 1e-7) throw new CastStrandGeometryError('원본 triangle76 접촉면 계약 불일치');
  const pin = { parent: pool.parent, position: pool.position.clone(), quaternion: pool.quaternion.clone(), scale: pool.scale.clone(), geometry: pool.geometry, material: pool.material, visible: pool.visible, userData: { ...pool.userData } };
  const tray = [upstream.hardware.collectorFloor, ...upstream.hardware.collectorWalls], trayPins = tray.map(mesh => ({ mesh, position: mesh.position.clone(), visible: mesh.visible }));
  const supportVisible = source.support.visible, hardware = buildCastStrandHardware(source), group = new Group(); group.name = 'castStrandSame8mLSupportedHandoff'; group.add(hardware.group); group.visible = false; world.add(group);
  try {
  const comparison = createCastStrandComparison(source.root), native = createCastStrandNative(roll);
  const material = new MeshStandardMaterial({ color: '#ff9b35', emissive: '#d84606', emissiveIntensity: .65, metalness: .2, roughness: .35 });
  const receipt: CastStrandReceipt = { mold: upstream.receipt, mold_binding_key: state.bindingKey, mold_epoch: state.epoch, design_revision: d.revision, source_sample_uuid: previous.source_sample_uuid, source_receiver_uuid: pool.uuid, source_geometry_uuid: pool.geometry.uuid, native_roll_uuid: roll.uuid, native_surface_uuid: surface.uuid, initial_volume_m3: d.volume_m3, actual_received: true, geometry_ready: true };
  if (!castStrandAdmissionReady({ ready: true, moldState: state, moldReceipt: upstream.receipt, receipt })) throw new CastStrandGeometryError('몰드 실제 수신 계보 계약 불일치');
  const key = castStrandBindingKey(receipt), collision = createCastStrandCollision(world, group, { material: pool, replacedPlate: source.support, replacedSen: source.sen, tray, sampleUuid: previous.source_sample_uuid }), solidColor = new Color('#70818b');
  const hardwareProof = createCastStrandHardwareProof(hardware, { plate: source.support, nativeMeshes: source.meshes, tray, obstacles: collision.rows });
  const mountingPlate = hardware.plate.find(mesh => mesh.name.endsWith('slottedPlateRight'));
  if (!mountingPlate) throw new CastStrandGeometryError('G08 actual replacement plate missing');
  const guideHardware = buildCastStrandReceiverGuideHardware(); group.add(guideHardware.group);
  const g08Hardware = installationProfile === 'native-v5' ? buildCastStrandG08Hardware(bindCastStrandG08Native(source.root, guideHardware)) : null;
  if (g08Hardware) group.add(g08Hardware.group); const g08Parts = g08Hardware?.parts ?? [];
  const receiverGuide = createCastStrandReceiverGuide({ world, group, material: pool, hardware, tray, source, sampleUuid: previous.source_sample_uuid, parkedExtras: g08Parts, receiverHardware: guideHardware });
  const g08Receiver = g08Hardware ? createCastStrandG08Receiver({ world, group, sourceRoot: source.root, material: pool, hardware: g08Hardware, sender: receiverGuide, retained: [...hardware.parts, ...tray], mountingPlate,
    identity: () => ({ binding_key: key, epoch: lastState.epoch, source_sample_uuid: receipt.source_sample_uuid, source_receiver_uuid: pool.uuid, source_geometry_uuid: receipt.source_geometry_uuid }), domainReady: false }) : createCastStrandG08Prefix({ world, group, sourceRoot: source.root, material: pool, sender: receiverGuide, retained: [...hardware.parts, ...tray],
    identity: () => ({ binding_key: key, epoch: lastState.epoch, source_sample_uuid: receipt.source_sample_uuid, source_receiver_uuid: pool.uuid, source_geometry_uuid: receipt.source_geometry_uuid }) });
  let g08PreparationError: string | null = null;
  const parkedRotationProof = proveCastStrandGuideParkedRotation([...receiverGuide.hardware.parts, ...g08Parts], { roll, meshes: native.meshes, center: new Vector3(...d.native_roll_center_m) });
  const sweep = createCastStrandSweep({ material: pool, hardware, tray, nativeRoll: roll, nativeMeshes: native.meshes, obstacles: [...collision.rows, ...receiverGuide.hardware.parts, ...g08Parts], joints: hardwareProof.joints });
  let lastState = initialCastStrandState(key), frame = sampleCastStrand(lastState), claimed = false, revoked = false, active = false, view: CastStrandView = 'follow';
  let collisionProof = { valid: true, actual_static_meshes: collision.rows.length, checked_pairs: 0, method: 'not moved' };
  let preflightProof: { readonly checked_poses: number; readonly valid: boolean; readonly continuous_sweep: typeof sweep.stats | null } = { checked_poses: 0, valid: false, continuous_sweep: null };
  let sourceDisplay = comparison.sample(0, false);
  let firstReceipt: CastStrandFirstReceipt | null = null;
  let postReceipt: { readonly binding_key: string; readonly epoch: number; readonly total_elapsed_s: 34; readonly source_sample_uuid: string;
    readonly source_receiver_uuid: string; readonly source_geometry_uuid: string; readonly material_world_matrix: readonly number[]; readonly native_roll_world_matrix: readonly number[] } | null = null;
  let expectedPose: { readonly mesh: Object3D; readonly matrix: readonly number[] }[] = [];
  let postPreflight: { readonly valid: boolean; readonly checked_poses: number; readonly continuous_sweep: typeof sweep.stats | null } = { valid: false, checked_poses: 0, continuous_sweep: null };
  const geometryPins = [pool, ...hardware.parts, ...tray, ...receiverGuide.hardware.parts, ...g08Parts].map(mesh => {
    const geometry = mesh.geometry, position = geometry.getAttribute('position'), index = geometry.index;
    return { mesh, geometry, position, positionArray: position.array, positions: Object.freeze(Array.from(position.array)),
      index, indexArray: index?.array ?? null, indices: Object.freeze(Array.from(index?.array ?? [])) };
  });
  const localGeometryPreserved = () => geometryPins.every(row => row.mesh.geometry === row.geometry && row.geometry.getAttribute('position') === row.position
    && row.position.array === row.positionArray && row.position.array.length === row.positions.length && row.positions.every((value, index) => Object.is(value, row.position.array[index]))
    && row.geometry.index === row.index && (row.index?.array ?? null) === row.indexArray && (row.index?.array.length ?? 0) === row.indices.length && row.indices.every((value, index) => Object.is(value, row.index?.array[index])));
  const pinPose = () => { expectedPose = [pool, ...hardware.parts, ...tray, ...receiverGuide.hardware.parts, ...g08Parts].map(mesh => ({ mesh, matrix: Object.freeze(mesh.matrixWorld.toArray()) })); };
  const assertPose = () => {
    if (!localGeometryPreserved()) throw new CastStrandGeometryError('추가 인출 실제 국소 시편·장치 기하 변경');
    group.updateWorldMatrix(true, true); upstream.group.updateWorldMatrix(true, true);
    if (!claimed || pool.parent !== group || pool.geometry !== pin.geometry || pool.geometry.uuid !== receipt.source_geometry_uuid || pool.uuid !== receipt.source_receiver_uuid || pool.userData.source_sample_uuid !== receipt.source_sample_uuid || !pool.visible
      || expectedPose.some(row => row.mesh.matrixWorld.toArray().some((value, index) => value !== row.matrix[index]))) throw new CastStrandGeometryError('추가 인출 전 같은 실제 시편·파지·장치 자세 변경');
  };
  const measuredVolume = () => pool.visible && !revoked ? lfTundishMeshVolume(pool) : 0;
  const owner = () => g08Receiver.active ? g08Receiver.currentOwner : lastState.receiver_guide.status !== 'idle' && lastState.receiver_guide.elapsed_s >= 4 ? 'local_receiver_guide' : frame.contact_expected ? 'native_supported_strand_sample' : frame.carrier_engaged ? 'cast_strand_carrier' : claimed ? 'cast_strand_mold_sample' : 'original_mold_local_sample';
  const restoreTray = () => { for (const row of trayPins) { row.mesh.position.copy(row.position); row.mesh.visible = row.visible; } source.support.visible = supportVisible; };
  const restorePool = () => { if (pin.parent && pool.parent === group) pin.parent.attach(pool); pool.position.copy(pin.position); pool.quaternion.copy(pin.quaternion); pool.scale.copy(pin.scale); pool.material = pin.material; pool.visible = pin.visible; pool.userData = { ...pin.userData }; };
  const revoke = () => {
    g08Receiver.reset(); g08PreparationError = null; receiverGuide.reset(); native.restore(); restoreTray(); pool.position.copy(pin.position); pool.quaternion.copy(pin.quaternion); pool.scale.copy(pin.scale); pool.userData = { ...pin.userData }; pool.visible = false; pool.material = pin.material; group.visible = false; comparison.group.visible = false;
    group.removeFromParent(); comparison.group.removeFromParent();
    claimed = false; revoked = true; firstReceipt = null; postReceipt = null; expectedPose = []; postPreflight = { valid: false, checked_poses: 0, continuous_sweep: null }; lastState = initialCastStrandState('', lastState.epoch + 1); frame = sampleCastStrand(lastState); hardware.apply(frame);
  };
  const reset = () => {
    const released = upstream.releaseStrand(key), current = upstream.strandSourceCurrent(state.bindingKey, state.epoch);
    g08Receiver.reset(); g08PreparationError = null; receiverGuide.reset(); native.restore();
    if (!revoked) restoreTray();
    if (released || !claimed && current && !revoked) restorePool();
    else if (pool.parent === group && pin.parent) pin.parent.attach(pool);
    claimed = false; active = false; firstReceipt = null; postReceipt = null; expectedPose = []; postPreflight = { valid: false, checked_poses: 0, continuous_sweep: null }; group.visible = false; comparison.group.visible = false;
    lastState = initialCastStrandState(current && !revoked ? key : '', lastState.epoch + 1); frame = sampleCastStrand(lastState); hardware.apply(frame);
  };
  const place = (nextFrame: ReturnType<typeof sampleCastStrand>) => {
    native.apply(nextFrame.roll_angle_rad); hardware.apply(nextFrame);
    pool.position.fromArray(nextFrame.position_m); pool.rotation.set(0, 0, nextFrame.angle_rad); pool.scale.fromArray(d.size_m);
    pool.visible = true; pool.material = material;
    pool.userData.form = nextFrame.form; pool.userData.solid_fraction = nextFrame.solid_fraction;
    material.color.set('#ff9b35').lerp(solidColor, nextFrame.solid_fraction);
    material.emissiveIntensity = .65 * (1 - nextFrame.solid_fraction); material.metalness = .2 + .45 * nextFrame.solid_fraction;
    for (const row of trayPins) row.mesh.position.copy(row.position).add(new Vector3(0, 0, nextFrame.tray_offset_m));
    source.support.visible = false; group.updateWorldMatrix(true, true); upstream.group.updateWorldMatrix(true, true);
  };
  const observe = () => {
    group.updateWorldMatrix(true, true);
    const volume = measuredVolume(), originalSupport = observeCastStrandSupport({ material: pool, hardware, tray, nativeSurface: surface }, frame), originals = source.preserved(), selfProof = hardwareProof.check();
    const localGeometryValid = localGeometryPreserved(), guideRaw = receiverGuide.observe(), guideActive = lastState.receiver_guide.status !== 'idle';
    const guideObservation = { ...guideRaw, geometry_pins_preserved: localGeometryValid, receipt_verified: guideRaw.receipt_verified && localGeometryValid && originals && selfProof.valid };
    if (!g08Receiver.active && !g08Receiver.preparation.attempted && lastState.receiver_guide.status === 'finished' && guideObservation.receipt_verified) {
      try { g08Receiver.prepare(); g08PreparationError = null; } catch (error: unknown) { g08PreparationError = error instanceof Error ? error.message : String(error); }
    }
    const g08 = g08PreparationError ? null : g08Receiver.observe();
    const legacySupport = guideActive && guideObservation.load_transfer.verified ? { ...originalSupport, valid: localGeometryValid && originals && guideObservation.load_transfer.gravity_support_proof.valid && Boolean(guideObservation.collision_proof?.valid), owner: 'local_receiver_guide', guide: guideObservation.load_transfer, path: 'same specimen → two actual lower-edge pockets → crossbar → extension stages → braked screw carriages → fixed rails → bolted actual replacement slot plate' } : originalSupport;
    const g08Active = g08Receiver.active;
    const support = g08Active && g08 ? { ...originalSupport,
      valid: localGeometryValid && originals && selfProof.valid && g08.preflight.isolation_verified && g08.physical_support_verified,
      owner: g08.current_owner, g08, path: 'same actual specimen → measured old/new triangle contacts → captive sleeve or old pockets → real driven crossbar/extensions/braked trolleys → fixed rail bearing anchors → actual slotted plate' } : legacySupport;
    const verified = claimed && !revoked && localGeometryValid && lastState.elapsed_s === CAST_STRAND_DURATION_S && frame.solid_fraction === 1 && Math.abs(volume - d.volume_m3) < 1e-12 && pool.uuid === receipt.source_receiver_uuid && pool.geometry.uuid === receipt.source_geometry_uuid
      && frame.roll_angle_rad === d.roll_angle_rad && support.valid && support.native_contact.valid && support.slot.physical_opening_valid && support.slot.effective_open && originals && collisionProof.valid && preflightProof.valid;
    if (verified && !firstReceipt && lastState.status === 'verifying') firstReceipt = Object.freeze({ binding_key: key, epoch: lastState.epoch, elapsed_s: 31, roll_angle_rad: -.04,
      source_sample_uuid: receipt.source_sample_uuid, source_receiver_uuid: pool.uuid, source_geometry_uuid: pool.geometry.uuid, native_roll_uuid: roll.uuid,
      material_world_matrix: Object.freeze(pool.matrixWorld.toArray()), native_roll_world_matrix: Object.freeze(roll.matrixWorld.toArray()) });
    const postVerified = claimed && !revoked && localGeometryValid && Boolean(firstReceipt) && lastState.status === 'finished' && lastState.stage === 'supported' && lastState.elapsed_s === 31 && lastState.post_finish.elapsed_s === d.post_finish_duration_s
      && frame.roll_angle_rad === d.roll_angle_rad - d.post_finish_max_angle_rad && Math.abs(volume - d.volume_m3) < 1e-12 && pool.geometry.uuid === receipt.source_geometry_uuid && support.valid && support.native_contact.valid
      && support.slot.physical_opening_valid && support.slot.effective_open && selfProof.valid && collisionProof.valid && originals && postPreflight.valid;
    if (postVerified && !postReceipt && (lastState.post_finish.status === 'verifying' || lastState.post_finish.status === 'finished')) postReceipt = Object.freeze({
      binding_key: key, epoch: lastState.epoch, total_elapsed_s: 34, source_sample_uuid: receipt.source_sample_uuid,
      source_receiver_uuid: pool.uuid, source_geometry_uuid: pool.geometry.uuid, material_world_matrix: Object.freeze(pool.matrixWorld.toArray()), native_roll_world_matrix: Object.freeze(roll.matrixWorld.toArray()),
    });
    return { authority: 'local_design', live_execution: false, design_revision: d.revision, binding_key: key, epoch: lastState.epoch, stage: lastState.stage, status: lastState.status, elapsed_s: lastState.elapsed_s, active, view,
      current_owner: revoked ? null : owner(), source_sample_uuid: receipt.source_sample_uuid, source_receiver_uuid: receipt.source_receiver_uuid, material: lfTundishMeshFact(pool), form: frame.form,
      volumes: frame.volumes, measured_volume_m3: volume, total_mesh_volume_m3: volume, phase_allocation_m3: { liquid: revoked ? 0 : volume * (1 - frame.solid_fraction), solid: revoked ? 0 : volume * frame.solid_fraction }, solid_fraction: frame.solid_fraction,
      same_geometry: pool.geometry.uuid === receipt.source_geometry_uuid, initial_received: { center_m: d.initial_center_m, size_m: d.size_m, collector_floor_y: 4.820000017285347, source_receiver_uuid: receipt.source_receiver_uuid },
      support, hardware: hardware.parts.map(lfTundishMeshFact), inherited_tray: tray.map(lfTundishMeshFact), tray_offset_m: frame.tray_offset_m,
      native_roll: { uuid: roll.uuid, name: roll.name, source_center_m: d.native_roll_center_m, world_matrix: roll.matrixWorld.toArray(), local_angle_rad: frame.roll_angle_rad, nominal_surface_travel_m: Math.abs(frame.roll_angle_rad) * d.nominal_roll_radius_m, drive: 'explicit local slower -Z drive, not whole original withdrawal clip', surface: lfTundishMeshFact(surface) },
      original_mold: { local_transport_motion: 'stationary contracted rest pose', original_clip_comparison: sourceDisplay, cooling_plumbing: source.meshes.filter(mesh => mesh.name.includes('mold_coolant')).map(lfTundishMeshFact), replaced_slide_frame: lfTundishMeshFact(source.support), original_geometry_preserved: originals },
      originals_preserved: originals, collision_proof: collisionProof, hardware_proof: selfProof, preflight: preflightProof, receiver_guide_parked_prefix: { valid: preflightProof.valid && parkedRotationProof.valid, guide_mesh_uuids: receiverGuide.hardware.parts.map(mesh => mesh.uuid), sample_and_hardware_sweep: preflightProof.continuous_sweep, post_finish_sweep: postPreflight.continuous_sweep, original_roll_rotation: parkedRotationProof },
      receipt_verified: verified || Boolean(firstReceipt), receipt_is_history: Boolean(firstReceipt) && (!verified || lastState.post_finish.status !== 'idle'), first_withdrawal_receipt: firstReceipt,
      installation_profile: installationProfile, post_finish: { ...lastState.post_finish, receipt_verified: guideActive ? Boolean(postReceipt) : postVerified, ...(guideActive ? { receipt_is_history: true, receipt: postReceipt } : {}) }, receiver_guide: guideObservation, g08_receiver: g08, g08_preparation_error: g08PreparationError, g08_preparation: g08Receiver.preparation, post_finish_preflight: postPreflight, post_finish_receipt: postReceipt, physical_handoff: g08Active ? g08?.status === 'held' ? 'ORIGINAL_GUIDE_NATIVE_ROUNDTRIPS_HELD' : g08?.receipt_verified ? 'G08_RECEIVER_FULL_LOCAL_LOAD' : 'G08_RECEIVER_OPERATION_IN_PROGRESS' : guideActive ? guideObservation.receipt_verified ? 'LOCAL_RECEIVER_GUIDE_RETAINED_TARGET_CONTACT' : 'LOCAL_RECEIVER_GUIDE_IN_PROGRESS' : frame.handoff, receipt };
  };
  const validatePostPose = (pose: ReturnType<typeof sampleCastStrand>) => {
    place(pose); receiverGuide.checkParked();
    const collisionResult = collision.check(pool, [...hardware.parts.filter(mesh => !hardware.plate.includes(mesh)), ...tray]);
    const support = observeCastStrandSupport({ material: pool, hardware, tray, nativeSurface: surface }, pose), joints = hardwareProof.check();
    if (!support.valid || !support.native_contact.valid || !support.slot.effective_open || !support.slot.physical_opening_valid || Math.abs(measuredVolume() - d.volume_m3) > 1e-12) throw new CastStrandGeometryError('추가 인출 실제 체적·연속 지지·원본 접촉·슬롯 검증 실패');
    return { collisionResult, contacts: joints.attachment_contacts };
  };
  const extend = (next: CastStrandState) => {
    const extra = next.post_finish, previous = lastState.post_finish;
    if (!firstReceipt || lastState.status !== 'finished' || next.status !== 'finished' || next.stage !== 'supported' || next.elapsed_s !== 31 || next.epoch !== firstReceipt.epoch
      || JSON.stringify(next.first_withdrawal_receipt) !== JSON.stringify(firstReceipt) || extra.duration_s !== 3 || !Number.isFinite(extra.elapsed_s) || extra.elapsed_s < previous.elapsed_s || extra.elapsed_s < 0 || extra.elapsed_s > 3
      || extra.additional_angle_rad !== -Math.min(d.post_finish_max_angle_rad, extra.elapsed_s * -d.post_finish_speed_rad_s) || extra.total_elapsed_s !== 31 + extra.elapsed_s
      || previous.status === 'idle' && (extra.status !== 'running' || extra.elapsed_s !== 0) || previous.status !== 'running' && extra.elapsed_s !== previous.elapsed_s
      || previous.status === 'finished' && (extra.status !== 'finished' || extra.elapsed_s !== 3)
      || extra.status === 'finished' && previous.status !== 'verifying' && previous.status !== 'finished') throw new CastStrandGeometryError('추가 인출의 첫 완료 영수증·epoch·일회성 0.030rad 범위 불일치');
    assertPose();
    const continuous = createCastStrandSweep({ material: pool, hardware, tray, nativeRoll: roll, nativeMeshes: native.meshes, obstacles: [...collision.rows, ...receiverGuide.hardware.parts, ...g08Parts], joints: hardwareProof.joints });
    try {
      let before = continuous.capture(frame.angle_rad, hardwareProof.check().attachment_contacts);
      if (!postPreflight.valid) {
        for (let step = 1; step <= 30; step++) {
          const pose = sampleCastStrand({ ...next, post_finish: { ...extra, elapsed_s: step / 10 } }), proof = validatePostPose(pose), after = continuous.capture(pose.angle_rad, proof.contacts);
          continuous.check(before, after); before = after;
        }
        postPreflight = { valid: true, checked_poses: 31, continuous_sweep: { ...continuous.stats } }; place(frame);
      }
      before = continuous.capture(frame.angle_rad, hardwareProof.check().attachment_contacts);
      const steps = Math.max(1, Math.ceil((extra.elapsed_s - previous.elapsed_s) / .1));
      for (let step = 1; step <= steps; step++) {
        const elapsed = step === steps ? extra.elapsed_s : previous.elapsed_s + (extra.elapsed_s - previous.elapsed_s) * step / steps;
        const pose = sampleCastStrand({ ...next, post_finish: { ...extra, elapsed_s: elapsed } }), proof = validatePostPose(pose), after = continuous.capture(pose.angle_rad, proof.contacts);
        continuous.check(before, after); before = after; collisionProof = proof.collisionResult;
      }
    } catch (error: unknown) { place(frame); throw error; }
    finally { continuous.dispose(); }
  };
  const apply = (next: CastStrandState, enabled: boolean, nextView: CastStrandView, sourceTime = 0) => {
    if (revoked || next.bindingKey !== key || !upstream.strandSourceCurrent(state.bindingKey, state.epoch) || claimed && !upstream.strandOwnedBy(key)) throw new CastStrandGeometryError('오래된 몰드 binding·후속 소유권');
    if (!Number.isSafeInteger(next.epoch) || next.epoch < lastState.epoch || next.epoch === lastState.epoch && next.elapsed_s < lastState.elapsed_s - 1e-9) throw new CastStrandGeometryError('오래된 epoch·역행 시각');
    if (!source.preserved()) throw new CastStrandGeometryError('원본 기하·예상 롤 자세 변경');
    native.assert();
    if (next.post_finish.status === 'idle' && (next.post_finish.elapsed_s !== 0 || next.post_finish.additional_angle_rad !== 0 || next.post_finish.total_elapsed_s !== 31 || next.post_finish.duration_s !== 3 || next.post_finish.receipt_verified)) throw new CastStrandGeometryError('대기 중 추가 인출 진행 우회 금지');
    const nextFrame = sampleCastStrand(next);
    const guideActive = next.receiver_guide.status !== 'idle';
    if ('installation_profile' in next && next.installation_profile !== installationProfile) throw new CastStrandGeometryError('Installed mounting profile cannot change on an existing source scene');
    const g08Active = next.g08_receiver.status !== 'idle';
    if (!g08Active && (next.g08_receiver.elapsed_s !== 0 || next.g08_receiver.total_elapsed_s !== 59 || next.g08_receiver.duration_s !== null || next.g08_receiver.program !== null || next.g08_receiver.receipt_verified)) throw new CastStrandGeometryError('G08 idle elapsed/program/receipt bypass forbidden');
    if (g08Active) {
      if (!firstReceipt || !postReceipt || next.epoch !== lastState.epoch || next.status !== 'finished' || next.stage !== 'supported' || next.elapsed_s !== 31
        || JSON.stringify(next.first_withdrawal_receipt) !== JSON.stringify(firstReceipt) || JSON.stringify(next.post_finish) !== JSON.stringify(lastState.post_finish)
        || JSON.stringify(next.receiver_guide) !== JSON.stringify(lastState.receiver_guide) || next.receiver_guide.status !== 'finished' || !next.receiver_guide.receipt_verified
        || next.receiver_guide.elapsed_s !== 25 || next.receiver_guide.total_elapsed_s !== 59) throw new CastStrandGeometryError('G08 requires fixed genuine historical31/34/59 receipts and epoch');
      assertPose(); g08Receiver.apply(next.g08_receiver, { enabled, sourceView: nextView === 'source' });
    } else if (g08Receiver.active || lastState.g08_receiver.status !== 'idle') throw new CastStrandGeometryError('G08 same-epoch rewind or bypass forbidden');
    else if (guideActive) {
      if (!firstReceipt || !postReceipt || next.epoch !== postReceipt.epoch || next.elapsed_s !== 31 || next.status !== 'finished' || next.stage !== 'supported'
        || JSON.stringify(next.first_withdrawal_receipt) !== JSON.stringify(firstReceipt) || JSON.stringify(next.post_finish) !== JSON.stringify(lastState.post_finish)
        || next.post_finish.status !== 'finished' || !next.post_finish.receipt_verified || lastState.receiver_guide.status === 'idle' && !observe().post_finish.receipt_verified)
        throw new CastStrandGeometryError('수신 가이드 진짜34초 현재 자세·동일 시편 완료 영수증 필요');
      assertPose(); receiverGuide.apply(next.receiver_guide, { enabled, sourceView: nextView === 'source', bindingKey: key, epoch: next.epoch });
    } else if (lastState.receiver_guide.status !== 'idle' && next.epoch === lastState.epoch || next.receiver_guide.elapsed_s !== 0 || next.receiver_guide.total_elapsed_s !== 34 || next.receiver_guide.phase !== 'idle' || next.receiver_guide.receipt_verified) throw new CastStrandGeometryError('수신 가이드 같은 epoch 재시작·시각 우회 금지');
    else if (next.post_finish.status !== 'idle') {
      if ((next.post_finish.status === 'running' && lastState.post_finish.status !== 'running' || next.post_finish.elapsed_s > lastState.post_finish.elapsed_s) && (!enabled || nextView === 'source')) throw new CastStrandGeometryError('추가 인출의 현재 활성 국소 보기 필요');
      extend(next);
    } else if (lastState.post_finish.status !== 'idle' && next.epoch === lastState.epoch) throw new CastStrandGeometryError('추가 인출의 같은 epoch 재시작 금지');
    if (!nextFrame.owned && claimed) reset();
    if (nextFrame.owned && !claimed) {
      upstream.claimStrand({ key, volumes: () => frame.volumes, measuredVolume, owner, form: () => frame.form, onRevoke: revoke });
      group.attach(pool); pool.userData = { ...pin.userData, routeSceneKind: 'material', source_sample_uuid: receipt.source_sample_uuid }; claimed = true;
    }
    lastState = next; frame = nextFrame; active = enabled; view = nextView;
    if (claimed && !guideActive && !g08Active) { place(frame); receiverGuide.checkParked(); }
    sourceDisplay = comparison.sample(sourceTime, enabled && view === 'source'); group.visible = enabled && view !== 'source' && claimed;
    if (claimed) collisionProof = collision.check(pool, [...hardware.parts.filter(mesh => !hardware.plate.includes(mesh)), ...tray]);
    const actual = observe();
    if (claimed && (Math.abs(actual.total_mesh_volume_m3 - d.volume_m3) > 1e-10 || !actual.support.valid || !actual.support.slot.physical_opening_valid || next.elapsed_s >= 16 && !actual.support.slot.effective_open)) throw new CastStrandGeometryError(`실제 체적·연속 지지·슬롯 불일치 t=${next.elapsed_s}, support=${actual.support.valid}, slot=${actual.support.slot.effective_open}`);
    pinPose(); return actual;
  };
  try {
    let previousSweep: ReturnType<typeof sweep.capture> | null = null;
    for (const time of [0, 4, 5, 6, ...Array.from({ length: 401 }, (_, i) => 6 + i * .01), ...Array.from({ length: 81 }, (_, i) => 10 + i * .05), ...Array.from({ length: 21 }, (_, i) => 14 + i * .1), ...Array.from({ length: 301 }, (_, i) => 16 + i * 8 / 300), ...Array.from({ length: 41 }, (_, i) => 25 + i * .1), 31]) {
      const pose = sampleCastStrand({ ...initialCastStrandState(key), status: 'running', stage: 'solidify', elapsed_s: time }); place(pose);
      collision.check(pool, [...hardware.parts.filter(mesh => !hardware.plate.includes(mesh)), ...tray]); const joints = hardwareProof.check();
      const currentSweep = sweep.capture(pose.angle_rad, joints.attachment_contacts); if (previousSweep) sweep.check(previousSweep, currentSweep); previousSweep = currentSweep;
      preflightProof = { ...preflightProof, checked_poses: preflightProof.checked_poses + 1 };
    }
    receiverGuide.checkParked();
    preflightProof = { ...preflightProof, valid: true, continuous_sweep: { ...sweep.stats } };
  } catch (error: unknown) { group.remove(pool); comparison.dispose(); material.dispose(); throw error; }
  finally { sweep.dispose(); native.restore(); restoreTray(); restorePool(); hardware.apply(frame); }
  group.visible = false;
  return { group, comparison: comparison.group, sourceComparison: comparison, hardware, receiverGuide, g08Receiver, prepareG08: () => { g08Receiver.prepare(); return g08Receiver.observe(); }, receipt, material: pool, native, apply, observe, reset,
    prepare: (enabled: boolean) => { active = enabled; group.visible = enabled && view !== 'source' && claimed; comparison.group.visible = enabled && view === 'source'; },
    dispose: () => { reset(); group.removeFromParent(); comparison.dispose(); disposeRouteGroup(group); material.dispose(); } };
  } catch (error: unknown) { group.removeFromParent(); disposeRouteGroup(group); throw error; }
}
export type CastStrandScene = ReturnType<typeof createCastStrandScene>;
