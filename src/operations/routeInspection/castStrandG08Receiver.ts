import { Box3, Vector3 } from 'three';
import type { Mesh, Object3D } from 'three';
import type { CastStrandReceiverGuide } from './castStrandReceiverGuide';
import type { CastStrandG08Hardware } from './castStrandG08Hardware';
import type { CastStrandG08Identity, CastStrandG08Receipt, CastStrandG08StateInput, CastStrandG08Triple } from './castStrandG08Program';
import { CAST_STRAND_G08_FRAME as frame, CAST_STRAND_G08_PROGRAM as program, sameCastStrandG08Program, sampleCastStrandG08 } from './castStrandG08Program';
import { CastStrandGeometryError } from './castStrandDesign';
import { castStrandPointInClosed } from './castStrandGeometry';
import { createCastStrandG08Sweep } from './castStrandG08Sweep';
import { castStrandG08Mass, observeCastStrandG08Support, castStrandG08WrenchColumns, solveCastStrandG08Wrench } from './castStrandG08Solver';
import { observeCastStrandReceiverGuideSupport } from './castStrandReceiverGuideSupport';
import { pinCastStrandG08 } from './castStrandG08Pins';
import { observeCastStrandG08Sender, observeCastStrandG08Native, castStrandG08GuideClearance, castStrandG08CombinedWrench, bindCastStrandG08SourceRows, castStrandG08PositiveNativeWitness } from './castStrandG08Witness';
import { prepareCastStrandG08NativeLoads } from './castStrandG08NativeLoads';
import { qualifyCastStrandG08NativeLoads } from './castStrandG08NativePreflight';
import { auditCastStrandG08Static } from './castStrandG08Static';
import { lfTundishMeshFact } from './lfTundishGeometry';

type Assembly = {
  readonly world: Object3D; readonly group: Object3D; readonly sourceRoot: Object3D; readonly material: Mesh; readonly hardware: CastStrandG08Hardware;
  readonly sender: CastStrandReceiverGuide; readonly retained: readonly Mesh[]; readonly mountingPlate: Mesh;
  readonly identity: () => CastStrandG08Identity; readonly domainReady?: boolean;
};
const tuple = (v: Vector3): CastStrandG08Triple => [v.x, v.y, v.z];
export function createCastStrandG08Receiver(a: Assembly) {
  const { material, hardware, sender } = a, moving = [material, ...hardware.dynamic, ...sender.hardware.parts];
  const obstacles = [...new Set([...sender.collision.rows, ...a.retained, ...hardware.fixed])];
  const sourceRows = bindCastStrandG08SourceRows(sender.collision.rows, sender.collision.originals);
  const joints = [...hardware.joints, ...sender.hardware.seams];
  let last: CastStrandG08StateInput = { status: 'idle', elapsed_s: 0, total_elapsed_s: 59, duration_s: null, program: null, receipt_verified: false };
  let prepared = false, preparationAttempted = false, started = false, prior: ReturnType<typeof sender.beginG08>['prior'] | null = null, capability: object | null = null;
  let basePosition: Vector3 | null = null, pin: ReturnType<typeof pinCastStrandG08> | null = null, sweep: ReturnType<typeof createCastStrandG08Sweep> | null = null;
  let mountPlan: ReturnType<typeof prepareCastStrandG08NativeLoads> | null = null;
  let mountQualification: ReturnType<typeof qualifyCastStrandG08NativeLoads> | null = null;
  let mountAudit: ReturnType<typeof auditCastStrandG08Static> | null = null, mountEpoch: number | null = null;
  let lastMount: ReturnType<ReturnType<typeof prepareCastStrandG08NativeLoads>['evaluate']> | null = null;
  let currentOwner = 'local_receiver_guide';
  let acceptedAt: number | null = null, receipt: CastStrandG08Receipt | null = null, failure: string | null = null;
  type NativeVisit = { readonly kind: string; readonly first_elapsed_s: number; readonly last_verified_elapsed_s: number; readonly held_s: number; readonly roll_name: string;
    readonly mesh_uuid: string; readonly geometry_uuid: string; readonly triangle: number; readonly point_m: readonly number[]; readonly normal: readonly number[]; readonly material_world_matrix: readonly number[] };
  let nativeVisits: Readonly<Record<string, NativeVisit>> = Object.freeze({});
  let lastSupport: ReturnType<typeof observeCastStrandG08Support> | null = null;
  let preflight = { contact_verified: false, support_verified: false, isolation_verified: false, checked_segments: 0, inertial_segments: 0, max_inertial_force_residual_W: 0, max_inertial_moment_residual_Wm: 0, identity: '' };
  const attachment = () => {
    const edges = hardware.joints.map(j => { const p = j.point(), valid = castStrandPointInClosed(p, j.a) && castStrandPointInClosed(p, j.b);
      if (!valid) throw new CastStrandGeometryError(`G08 actual disconnected joint ${j.a.name} ↔ ${j.b.name}`);
      return { a_uuid: j.a.uuid, b_uuid: j.b.uuid, point_m: tuple(p), kind: j.kind, bounded_radius_m: j.radius_m, valid }; });
    const anchorObservation = hardware.anchor.observe();
    if (!anchorObservation.geometry_valid || !anchorObservation.support_path_valid || mountEpoch !== null && anchorObservation.installation_epoch !== mountEpoch) throw new CastStrandGeometryError('Actual native source/stem/cap path or installation changed after preflight');
    const mounts = anchorObservation.contacts.map(row => ({ a_uuid: row.body_mesh_uuid, b_uuid: row.source_mesh_uuid, point_m: row.point_m, normal: row.normal_on_fixture, source_triangle: row.source_triangle, body_triangle: row.body_triangle, valid: row.valid,
      boundary: row.boundary, kind: 'actual positive native/retained-cap bearing; no friction, plate pad or free couple' }));
    const senderEdges = sender.hardware.seams.map(j => {
      const point = j.point(), valid = castStrandPointInClosed(point, j.a) && castStrandPointInClosed(point, j.b);
      if (!valid) throw new CastStrandGeometryError(`G08 sender actual drive joint disconnected ${j.a.name} ↔ ${j.b.name}`);
      return { a_uuid: j.a.uuid, b_uuid: j.b.uuid, point_m: tuple(point), kind: j.kind, bounded_radius_m: j.radius_m, valid };
    });
    const reached = new Set(mounts.map(row => row.a_uuid));
    for (let i = 0; i < hardware.parts.length; i++) for (const edge of edges) if (reached.has(edge.a_uuid) || reached.has(edge.b_uuid)) { reached.add(edge.a_uuid); reached.add(edge.b_uuid); }
    if (hardware.parts.some(mesh => !reached.has(mesh.uuid))) throw new CastStrandGeometryError('G08 isolated actual load path');
    return { valid: true, edges, mounts, sender_edges: senderEdges, connected_mesh_uuids: [...reached], root_uuid: a.group.uuid, source_root_uuid: a.sourceRoot.uuid, mounting_plate_parent_uuid: a.mountingPlate.parent?.uuid ?? null, anchor_geometry: anchorObservation, fixed_boundary: '실제 CAST 원본 프레임의 국소 모델 하중, 건물/제철 운전 정격 미확인', global_native_mount_verified: false };
  };
  const identity = () => {
    const id = a.identity();
    if (id.source_receiver_uuid !== material.uuid || id.source_geometry_uuid !== material.geometry.uuid || id.source_sample_uuid !== material.userData.source_sample_uuid || !Number.isSafeInteger(id.epoch) || !id.binding_key) throw new CastStrandGeometryError('G08 actual source identity mismatch');
    return id;
  };
  const currentNewOwnerValid = () => Boolean(started && acceptedAt !== null && lastSupport?.valid && lastMount?.valid && hardware.anchor.observe().support_path_valid && sampleCastStrandG08(last.elapsed_s).new_load_fraction === 1);
  const pose = (time: number, mode: 'preflight' | 'live' | 'rollback') => {
    if (!basePosition || !capability) throw new CastStrandGeometryError('G08 actual prior receipt not bound');
    const p = hardware.apply(time);
    sender.poseG08(capability, { remote_x_m: p.remote_x_m, remote_y_m: p.remote_y_m, backoff_m: p.sender_backoff_m, new_load_fraction: p.new_load_fraction }, { preflight: mode === 'preflight', rollback: mode === 'rollback' });
    material.position.copy(basePosition).add(new Vector3(p.remote_x_m, p.remote_y_m, 0)).addScaledVector(new Vector3(...frame.normal), p.travel_m);
    a.group.updateWorldMatrix(true, true); return p;
  };
  const validate = (time: number) => {
    const p = sampleCastStrandG08(time), structure = attachment(), old = observeCastStrandReceiverGuideSupport(material, sender.hardware), support = observeCastStrandG08Support(material, hardware);
    const mass = castStrandG08Mass(material);
    const qualification = time >= 7 && time <= 9 ? { kind: 'native-y', roll: 'arc_roll_1_1', minimum_hold_s: 2 }
      : time >= 16 && time <= 18 ? { kind: 'g08-return-1', roll: 'arc_roll_2_-1', minimum_hold_s: 2 }
      : time >= 27 && time <= 29 ? { kind: 'native-xy', roll: 'arc_roll_1_-1', minimum_hold_s: 2 }
      : time >= 38 && time <= 40 ? { kind: 'g08-return-2', roll: 'arc_roll_2_-1', minimum_hold_s: 2 } : null;
    const native = qualification ? observeCastStrandG08Native(material, sender.collision.rows, sourceRows) : null;
    const qualifiedContact = native?.contacts.find(row => row.roll_name === qualification?.roll);
    if (qualification && (!qualifiedContact?.contact || native?.simultaneous_distinct_native_contacts || qualification.kind === 'native-xy' && qualifiedContact.contact.outward_normal[1]! <= 0)) throw new CastStrandGeometryError(`G08 mandatory actual native contact missing ${qualification.kind}`);
    if (Math.abs(mass.volume_m3 - 8e-6) > 1e-12 || p.new_load_fraction < 1 && !old.valid || p.new_load_fraction > 0 && !support.valid) throw new CastStrandGeometryError('G08 actual same-volume/contact/support equilibrium failed');
    if (p.sender_backoff_m > 0 && !support.valid) throw new CastStrandGeometryError('G08 sender separation without full measured receiver support');
    const senderWitness = observeCastStrandG08Sender(material, a.sender.hardware), contacts = [...senderWitness.contacts, ...support.contacts].filter(row => row.valid);
    const accelerationTarget = [p.sample_acceleration_m_s2[0] / 9.81, 1 + p.sample_acceleration_m_s2[1] / 9.81, 0, 0, 0, 0];
    const inertial = solveCastStrandG08Wrench(castStrandG08WrenchColumns(contacts, mass.center), accelerationTarget);
    if (!inertial.valid) throw new CastStrandGeometryError('G08 actual specimen inertial wrench outside measured contact cone');
    if (!mountPlan) throw new CastStrandGeometryError('Actual native load system not initialized');
    const accelerations = mountPlan.acceleration(time); accelerations.set(material, new Vector3(...p.sample_acceleration_m_s2));
    const mounted = mountPlan.evaluate({ fraction: p.new_load_fraction, accelerations });
    if (!mounted.valid) throw new CastStrandGeometryError('Actual full-frame source/cap6D wrench fails positive native bearings');
    return { p, structure, support, old, inertial, mounted, inertial_target_W: accelerationTarget, sender_wrench: senderWitness, qualification, qualifiedContact };
  };
  const fit = (meshes: readonly Mesh[], eye: CastStrandG08Triple) => {
    const bounds = new Box3(); meshes.forEach(mesh => bounds.union(new Box3().setFromObject(mesh, true))); const points: CastStrandG08Triple[] = [];
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) points.push([x, y, z]);
    return points.length && points.every(p => p.every(Number.isFinite)) ? { points_m: points, eye_offset_m: eye, up: [0, 1, 0] as CastStrandG08Triple } : null;
  };
  const prepare = () => {
    if (prepared) { pin?.assert(); return; }
    if (preparationAttempted) return;
    const old = sender.observe();
    if (!old.receipt_verified || old.status !== 'finished' || old.elapsed_s !== 25 || old.total_elapsed_s !== 59) throw new CastStrandGeometryError('G08 preparation requires genuine current guide59 completion');
    preparationAttempted = true;
    if (!a.domainReady) { failure = 'Final Astra domain route/parking parameters pending; candidate remains unarmed'; return; }
    const actualAnchor = hardware.anchor.observe(); if (!actualAnchor.support_path_valid) throw new CastStrandGeometryError('Actual positive native source/stem/cap path required'); mountEpoch = actualAnchor.installation_epoch;
    const id = identity(); basePosition = material.position.clone();
    const mass = castStrandG08Mass(material), t = new Vector3(1, 0, 0).transformDirection(material.matrixWorld), n = new Vector3(0, 1, 0).transformDirection(material.matrixWorld);
    if (mass.center.distanceTo(new Vector3(...frame.center_m)) > 1e-7 || t.distanceTo(new Vector3(...frame.tangent)) > 1e-7 || n.distanceTo(new Vector3(...frame.normal)) > 1e-7) throw new CastStrandGeometryError('G08 actual guide59 baseline frame mismatch');
    const bound = sender.beginG08(id, currentNewOwnerValid); capability = bound.token; prior = bound.prior;
    sweep = createCastStrandG08Sweep(moving, obstacles, joints); let segments = 0;
    try {
      mountPlan = prepareCastStrandG08NativeLoads({ anchor: hardware.anchor, receiverDynamic: hardware.dynamic, senderParts: sender.hardware.parts, senderMassEnvelopeKg: sender.massEnvelopeKg, stemInterfaces: hardware.actuators.map(row => ({ side: row.side, point: row.stemPoint })), specimen: material, pose: time => pose(time, 'preflight') });
      mountAudit = auditCastStrandG08Static(hardware.fixed, [...new Set([...sender.collision.originals, ...a.retained, ...sender.hardware.fixed])]);
      mountQualification = qualifyCastStrandG08NativeLoads(mountPlan, time => pose(time, 'preflight'));
      pose(0, 'preflight'); if (moving.some(mesh => !sender.region.containsBox(new Box3().setFromObject(mesh, true)))) throw new CastStrandGeometryError('G08 body outside pinned source broadphase'); let previousCheck = validate(0), previousMass = castStrandG08Mass(material).center.clone(), previousTime = 0, inertialSegments = 0, maxForceResidual = 0, maxMomentResidual = 0; let before = sweep.capture();
      for (const stop of program.stops_s) {
        pose(stop, 'preflight'); const check = validate(stop), after = sweep.capture(); if (after.bodies.some(body => !sender.region.containsBox(body.bounds))) throw new CastStrandGeometryError('G08 swept endpoint outside pinned source broadphase'); sweep.check(before, after); before = after; segments++;
        const mass = castStrandG08Mass(material).center, delta = mass.clone().sub(previousMass);
        if (delta.length() > 1e-10) {
          const priorContacts = (previousCheck.p.new_load_fraction === 1 ? previousCheck.support.contacts : previousCheck.sender_wrench.contacts).filter(row => row.valid);
          const nextContacts = (check.p.new_load_fraction === 1 ? check.support.contacts : check.sender_wrench.contacts).filter(row => row.valid);
          const priorColumns = castStrandG08WrenchColumns(priorContacts, previousMass), nextColumns = castStrandG08WrenchColumns(nextContacts, mass);
          if (priorColumns.length !== nextColumns.length || priorColumns.some((col, i) => col.some((v, j) => Math.abs(v - nextColumns[i]![j]!) > 1e-8))) throw new CastStrandGeometryError('G08 inertial cone contact lever invariance mismatch');
          const acceleration = delta.multiplyScalar(6 / (stop - previousTime) ** 2);
          for (const sign of [-1, 1]) {
            const target = [sign * acceleration.x / 9.81, 1 + sign * acceleration.y / 9.81, sign * acceleration.z / 9.81, 0, 0, 0], proof = solveCastStrandG08Wrench(priorColumns, target);
            if (!proof.valid) throw new CastStrandGeometryError('G08 full cubic acceleration interval outside actual contact cone');
            maxForceResidual = Math.max(maxForceResidual, proof.force_residual_W); maxMomentResidual = Math.max(maxMomentResidual, proof.moment_residual_Wm);
          }
          inertialSegments++;
        }
        previousCheck = check; previousMass = mass.clone(); previousTime = stop;
        if (sampleCastStrandG08(stop).new_load_fraction > 0 && !check.support.valid) throw new CastStrandGeometryError('G08 preflight support invalid');
      }
      sweep.stats.valid = true; preflight = { contact_verified: true, support_verified: true, isolation_verified: true, checked_segments: segments, inertial_segments: inertialSegments, max_inertial_force_residual_W: maxForceResidual, max_inertial_moment_residual_Wm: maxMomentResidual, identity: JSON.stringify({ ...id, program_revision: program.revision }) };
      prepared = true; failure = null;
    } catch (error: unknown) { preflight = { ...preflight, checked_segments: segments }; failure = error instanceof Error ? error.message : String(error); throw error; }
    finally { pose(0, 'rollback'); sender.endG08(capability); capability = null; hardware.apply(0); material.position.copy(basePosition); a.group.updateWorldMatrix(true, true); }
    pin = pinCastStrandG08({ world: a.world, group: a.group, sourceSampleUuid: id.source_sample_uuid, staticMeshes: [...new Set([...sender.collision.originals, ...sender.collision.rows, ...a.retained, ...hardware.fixed])], moving });
  };
  const observe = () => {
    if (!prior) return null;
    pin?.assert(); const id = identity(), p = sampleCastStrandG08(last.elapsed_s);
    const support = prepared ? validate(last.elapsed_s) : null, newShare = started ? p.new_load_fraction : 0;
    const native = observeCastStrandG08Native(material, sender.collision.rows, sourceRows), senderWrench = observeCastStrandG08Sender(material, sender.hardware);
    const guideClearance = castStrandG08GuideClearance(material, sender.hardware.parts);
    const combined = castStrandG08CombinedWrench([...senderWrench.contacts, ...(support?.support.contacts ?? [])], native, material);
    const positiveNativeWitness = support?.support.valid ? castStrandG08PositiveNativeWitness(support.support.contacts, native, material) : null;
    const nativeNormals = native.touching_normals, noPositiveDirection = nativeNormals.length > 0 && nativeNormals.every(normal => normal[1]! <= 0);
    const otherDirections = [...senderWrench.contacts, ...(support?.support.contacts ?? [])].filter(row => row.valid);
    const noOtherAxialReaction = otherDirections.every(row => row.normal?.[2] === 0);
    const rawNativeReactionExcluded = noOtherAxialReaction && [-1, 1].some(sign => nativeNormals.length > 0 && nativeNormals.every(n => sign * n[2]! > 0));
    const rawAxialExcludesPositive = noOtherAxialReaction && nativeNormals.some(n => n[1]! > 0) && [-1, 1].some(sign => nativeNormals.length > 0 && nativeNormals.every(n => sign * n[2]! >= 0) && nativeNormals.filter(n => n[1]! > 0).every(n => sign * n[2]! > 0));
    const zeroPositiveNative = native.contacts.length === 0 || noPositiveDirection || rawAxialExcludesPositive;
    const nativeSupport = { contact_roll_names: native.contacts.map(row => row.roll_name), simultaneous_distinct_native_contacts: native.simultaneous_distinct_native_contacts,
      feasible: Boolean(positiveNativeWitness?.valid), upward_fraction_range: positiveNativeWitness?.valid ? positiveNativeWitness.certified_upward_subrange : zeroPositiveNative ? [0, 0] : null,
      upward_witness_fraction: positiveNativeWitness?.valid ? positiveNativeWitness.upward_weight_fraction : zeroPositiveNative ? 0 : null,
      raw_triangle_axial_exclusion: rawAxialExcludesPositive, raw_native_reaction_excluded: rawNativeReactionExcluded, no_positive_normal_direction: noPositiveDirection, applied: false, measured: false };
    const allocatedOld = senderWrench.gravity.magnitudes.map(value => value * (1 - newShare));
    const allocatedNew = support?.support.gravity.magnitudes.map(value => value * newShare) ?? [];
    const oldMeasured = senderWrench.contacts.filter(row => row.valid), newMeasured = support?.support.contacts.filter(row => row.valid) ?? [];
    const allocations = [...oldMeasured.map((row, i) => ({ mesh_uuid: row.mesh_uuid, point_m: row.point_m, normal: row.normal, magnitude_W: allocatedOld[i] ?? 0, recipient: 'old-guide' })),
      ...newMeasured.map((row, i) => ({ mesh_uuid: row.mesh_uuid, point_m: row.point_m, normal: row.normal, magnitude_W: allocatedNew[i] ?? 0, recipient: 'new-receiver' }))];
    const com = castStrandG08Mass(material).center, force = new Vector3(), moment = new Vector3();
    for (const row of allocations) if (row.normal && row.point_m) { const f = new Vector3(...row.normal).multiplyScalar(row.magnitude_W); force.add(f); moment.add(new Vector3(...row.point_m).sub(com).cross(f)); }
    const allocation = { valid: force.distanceTo(new Vector3(0, 1, 0)) < 1e-7 && moment.length() < 1e-7, reactions: allocations,
      force_residual_W: force.distanceTo(new Vector3(0, 1, 0)), moment_residual_Wm: moment.length(), resultant_force_W: force.toArray(), resultant_moment_Wm: moment.toArray(), measured_load: false };
    const structure = attachment();
    const soloReceiver = Boolean(started && support?.support.valid && acceptedAt !== null && guideClearance.verified && native.all_native_surfaces_separated);
    const newGravityCapable = Boolean(support?.support.gravity.valid), bothSupport = Boolean(senderWrench.gravity.valid && newGravityCapable);
    const family = Boolean(started && newGravityCapable && (!guideClearance.verified || !native.all_native_surfaces_separated));
    currentOwner = soloReceiver ? 'g08_receiver' : started && acceptedAt !== null && support?.support.valid ? guideClearance.verified ? 'g08_receiver_with_native_contact' : bothSupport ? 'old_guide_and_g08_receiver' : 'g08_receiver_with_retained_guide_contacts' : bothSupport ? 'old_guide_and_g08_receiver' : 'local_receiver_guide';
    const finalValid = started && prepared && last.elapsed_s === program.duration_s && acceptedAt !== null && Boolean(support?.support.valid && support?.mounted.valid) && allocation.valid && guideClearance.verified && native.all_native_surfaces_separated && ['native-y', 'g08-return-1', 'native-xy', 'g08-return-2'].every(key => (nativeVisits[key]?.held_s ?? 0) >= 2 - 1e-7) && p.sender_backoff_m === .020 && p.travel_m === .010 && last.status !== 'idle';
    if (finalValid && !receipt && (last.status === 'verifying' || last.status === 'finished')) receipt = Object.freeze({ ...id, program_revision: program.revision, program_sha256: program.digest_sha256, physical_sha256: program.physical_sha256, material_world_matrix: Object.freeze(material.matrixWorld.toArray()), material_uuids: Object.freeze((Array.isArray(material.material) ? material.material : [material.material]).map(m => m.uuid)), contact_mesh_uuids: Object.freeze([...new Set(support!.support.contacts.filter(row => row.valid).map(row => row.mesh_uuid))]), elapsed_s: program.duration_s, total_elapsed_s: 59 + program.duration_s });
    return { ...id, ...last, program, phase: p.phase, phase_label: `CAST 원본 프레임 국소 모델 · ${p.phase_label}`, load_semantics: soloReceiver ? 'receiver-only' as const : family ? 'feasible-family' as const : 'guide-only' as const,
      load_family: { old_guide_fraction_range: senderWrench.gravity.valid && newGravityCapable ? [0, 1] as const : [1 - newShare, 1 - newShare] as const, new_receiver_fraction_range: senderWrench.gravity.valid && newGravityCapable ? [0, 1] as const : [newShare, newShare] as const, witness_parameter: newShare, measured: false, unique: false }, authority: 'local_design', live_execution: false, receipt_verified: finalValid && Boolean(receipt), receipt,
      preflight, prior_guide_receipt: prior, current_owner: currentOwner, physical_support_verified: allocation.valid && Boolean(support?.mounted.valid) && Boolean(senderWrench.gravity.valid || support?.support.valid),
      reactions: { additional_native_roll_contact: native.additional_distinct_native_contact, native_upward_weight_fraction: zeroPositiveNative ? 0 : null, native_horizontal_reaction_per_unit_weight: native.contacts.length && !rawNativeReactionExcluded ? null : 0, old_guide_weight_fraction: family ? guideClearance.verified ? 0 : null : soloReceiver ? 0 : 1, new_receiver_weight_fraction: family ? null : soloReceiver ? 1 : 0 },
      reaction_basis: 'unit specimen weight W. Scalars are definite only when isolated; redundant contacts give null/unmeasured and a separate admissible family/witness. Triangle geometry is measured, forces are not sensed.',
      native_contact: native, native_support: nativeSupport, native_visit_receipts: nativeVisits, current_contact_matrices: [...new Set([material, ...hardware.pockets.flatMap(p => [p.back, p.front, p.floor, p.stop]), ...sender.hardware.pockets.flatMap(p => [p.back, p.front, p.floor])])].map(mesh => ({ mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null, world_matrix: mesh.matrixWorld.toArray() })), native_load_path_clear: native.all_native_surfaces_separated, simultaneous_distinct_native_contacts: native.simultaneous_distinct_native_contacts, native_admissible_witness: combined, native_positive_capacity_witness: positiveNativeWitness, receiver_gravity_capable: newGravityCapable, receiver_six_axis_ready: Boolean(support?.support.valid),
      allocation: { ...allocation, semantics: 'admissible quasi-static witness, not current measured allocation', witness_parameter: newShare }, guide_clearance: guideClearance, sender_wrench: senderWrench, sample: lfTundishMeshFact(material), center_of_mass_m: tuple(castStrandG08Mass(material).center),
      nominal_sample_inertial_wrench: support ? { ...support.inertial, target_W: support.inertial_target_W, program_velocity_m_s: p.sample_velocity_m_s, program_acceleration_m_s2: p.sample_acceleration_m_s2, equipment_self_weight_inertia_included: false, drive_rating_certified: false } : null,
      support: support?.support ?? null, sender_support: support?.old ?? null, attachment: structure, mount_reaction_witness: support?.mounted ?? null, mount_support: { kind: 'native-cast-frame-v5' as const, admitted: false, qualified: false, source_preserved: structure.anchor_geometry.source_pins.every(row => row.valid), mount_preserved: structure.valid,
        geometry_verified: structure.anchor_geometry.geometry_valid && Boolean(mountAudit?.valid), source_native_verified: structure.anchor_geometry.native_bearing_valid, positive_backing_verified: structure.anchor_geometry.support_path_valid,
        old_guide_path_verified: Boolean(support?.mounted.old_cap_positive_bearing.valid), new_carrier_path_verified: Boolean(support?.mounted.receiver.valid), gravity_verified: Boolean(support?.mounted.valid), wrench_verified: Boolean(mountQualification?.valid && support?.mounted.valid), rigid_model_verified: false,
        program_revision: program.revision, program_digest_sha256: program.digest_sha256 ?? '', physical_sha256: program.physical_sha256 ?? '', source_root_uuid: a.sourceRoot.uuid,
        source_sha256: structure.anchor_geometry.asset_sha256, package_sha256: structure.anchor_geometry.package_sha256, installation_epoch: structure.anchor_geometry.installation_epoch, anchors: support?.mounted.anchors ?? [],
        fixed_geometry_audit: mountAudit, continuous_load_enclosure: mountQualification, measured: false, stiffness_status: 'pending exact reinforcement/whole-structure compliance; source-force success is not release', source_connection_beyond_boundary_verified: false },
      full_load_acceptance: acceptedAt === null ? null : { accepted_at_s: acceptedAt, held_s: Math.max(0, last.elapsed_s - acceptedAt), verified: Boolean(support?.support.valid), semantics: 'full-load-capable receiver witness, not a measured allocation', measured: false, current_sole_owner: soloReceiver },
      sender_backoff_m: p.sender_backoff_m, receiver_travel_m: p.travel_m, remote_x_m: p.remote_x_m, remote_y_m: p.remote_y_m,
      hardware: hardware.parts.map(lfTundishMeshFact), continuous_sweep: sweep ? { ...sweep.stats } : null,
      camera_fit: { mounted: fit([...hardware.parts, ...sender.hardware.parts, material, a.mountingPlate], [.8, .25, 1.3]), close: fit([material, ...hardware.pockets.flatMap(p => [p.back, p.front, p.floor, p.stop]), ...sender.hardware.pockets.flatMap(p => [p.back, p.front, p.floor])], [.22, .05, .14]) },
      static_preflight_identity: preflight.identity, source_pin_identity: pin ? { source_mesh_count: pin.identity.source_mesh_count, moving_mesh_count: pin.identity.moving_mesh_count, guarded_world_mesh_count: pin.identity.guarded_world_mesh_count, guarded_unique_geometry_count: pin.identity.guarded_unique_geometry_count, source_root_uuid: a.sourceRoot.uuid, asset_sha256: typeof a.sourceRoot.userData.sourceSha256 === 'string' ? a.sourceRoot.userData.sourceSha256 : null, method: pin.identity.method } : null, failure_reason: failure,
      disposition: finalValid ? 'native-frame local modeled receiver witness; actual source/fixture geometry and computed reactions, unmeasured forces; whole-structure compliance and live QA remain required' : 'in progress or not armed; no completion claim' };
  };
  const apply = (next: CastStrandG08StateInput, context: { readonly enabled: boolean; readonly sourceView: boolean }) => {
    prepare();
    if (!prepared || !prior || !sweep || !sameCastStrandG08Program(next.program) || next.duration_s !== program.duration_s) throw new CastStrandGeometryError(failure ?? 'G08 final source solver preflight required');
    pin?.assert(); const dt = next.elapsed_s - last.elapsed_s, advancing = dt > 1e-9 || next.status === 'running' && last.status !== 'running';
    const nextStop = program.stops_s.find(t => t > last.elapsed_s) ?? program.duration_s;
    if (!Number.isFinite(next.elapsed_s) || dt < -1e-9 || dt > .100001 || next.elapsed_s > nextStop + 1e-9 || next.total_elapsed_s !== 59 + next.elapsed_s
      || next.elapsed_s > program.duration_s || next.elapsed_s < 0 || advancing && (!context.enabled || context.sourceView)
      || last.status === 'idle' && (next.status !== 'running' || next.elapsed_s !== 0) || last.status !== 'running' && dt > 1e-9
      || last.status === 'finished' && next.status !== 'finished' || next.status === 'idle' || next.status === 'held' || next.status === 'verifying' && next.elapsed_s !== program.duration_s
      || next.status === 'finished' && (!receipt || !next.receipt_verified || last.status !== 'verifying' && last.status !== 'finished') || next.status !== 'finished' && next.receipt_verified)
      throw new CastStrandGeometryError('G08 active-view/epoch/monotone real drive sequence mismatch');
    const wasStarted = started, previousState = last, previousReceipt = receipt, previousOwner = currentOwner, previousVisits = nativeVisits;
    if (!started) { const bound = sender.beginG08(identity(), currentNewOwnerValid); capability = bound.token; started = true; }
    const before = sweep.capture(), priorSupport = lastSupport, priorMount = lastMount, priorAcceptance = acceptedAt;
    try {
      for (const [threshold, key] of [[9, 'native-y'], [18, 'g08-return-1'], [29, 'native-xy'], [40, 'g08-return-2']] as const) {
        if (next.elapsed_s > threshold && (nativeVisits[key]?.held_s ?? 0) < 2 - 1e-7) throw new CastStrandGeometryError(`G08 actual native contact dwell receipt required before departure ${key}`);
      }
      pose(next.elapsed_s, 'live'); const check = validate(next.elapsed_s), after = sweep.capture(); sweep.check(before, after);
      if (check.p.new_load_fraction === 1 && acceptedAt === null) acceptedAt = next.elapsed_s;
      if (check.p.sender_backoff_m > 0 && (acceptedAt === null || next.elapsed_s - acceptedAt < 1 - 1e-7)) throw new CastStrandGeometryError('G08 genuine full-load receipt and one-second dwell required before sender backoff');
      if (check.qualification && check.qualifiedContact?.contact && check.qualifiedContact.triangle_witness) {
        const q = check.qualifiedContact, first = nativeVisits[check.qualification.kind]?.first_elapsed_s ?? next.elapsed_s;
        nativeVisits = Object.freeze({ ...nativeVisits, [check.qualification.kind]: Object.freeze({ kind: check.qualification.kind, first_elapsed_s: first, last_verified_elapsed_s: next.elapsed_s, held_s: next.elapsed_s - first,
          roll_name: q.roll_name, mesh_uuid: q.triangle_witness!.mesh_uuid, geometry_uuid: q.triangle_witness!.geometry_uuid, triangle: q.contact!.target_triangle,
          point_m: Object.freeze([...q.contact!.point_m]), normal: Object.freeze([...q.contact!.outward_normal]), material_world_matrix: Object.freeze(material.matrixWorld.toArray()) }) });
      }
      lastSupport = check.support; lastMount = check.mounted; last = next; pin?.accept(); if (dt > 1e-9 || next.status === 'running' && previousState.status !== 'running') failure = null; return observe();
    } catch (error: unknown) {
      last = previousState; receipt = previousReceipt; currentOwner = previousOwner; nativeVisits = previousVisits; lastSupport = priorSupport; lastMount = priorMount; acceptedAt = priorAcceptance;
      pose(previousState.elapsed_s, 'rollback');
      if (!wasStarted && capability) { sender.endG08(capability); capability = null; started = false; }
      pin?.accept(); failure = error instanceof Error ? error.message : String(error); throw error;
    }
  };
  const reset = () => {
    if (capability) sender.endG08(capability);
    hardware.apply(0); last = { status: 'idle', elapsed_s: 0, total_elapsed_s: 59, duration_s: null, program: null, receipt_verified: false };
    prepared = false; preparationAttempted = false; started = false; capability = null; prior = null; pin = null; sweep = null; basePosition = null; acceptedAt = null; receipt = null; lastSupport = null; failure = null; currentOwner = 'local_receiver_guide'; nativeVisits = Object.freeze({});
    mountPlan = null; mountQualification = null; mountAudit = null; mountEpoch = null; lastMount = null;
    preflight = { contact_verified: false, support_verified: false, isolation_verified: false, checked_segments: 0, inertial_segments: 0, max_inertial_force_residual_W: 0, max_inertial_moment_residual_Wm: 0, identity: '' };
  };
  return { hardware, prepare, apply, observe, reset, get active() { return started; }, get currentOwner() { return currentOwner; }, get prepared() { return prepared; }, get preparation() { return { attempted: preparationAttempted, ready: prepared, failure_reason: failure }; } };
}
export type CastStrandG08Receiver = ReturnType<typeof createCastStrandG08Receiver>;
