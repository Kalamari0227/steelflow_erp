import { Box3, Vector3 } from 'three';
import type { Mesh, Object3D } from 'three';
import type { CastStrandReceiverGuide } from './castStrandReceiverGuide';
import type { CastStrandG08Identity, CastStrandG08Program, CastStrandG08StateInput, CastStrandG08Triple } from './castStrandG08Program';
import { CAST_STRAND_G08_FRAME as frame, sampleCastStrandG08 } from './castStrandG08Program';
import { CastStrandGeometryError } from './castStrandDesign';
import { castStrandPointInClosed } from './castStrandGeometry';
import { createCastStrandG08Sweep } from './castStrandG08Sweep';
import { castStrandG08Mass, castStrandG08WrenchColumns, solveCastStrandG08Wrench } from './castStrandG08Solver';
import { observeCastStrandReceiverGuideSupport } from './castStrandReceiverGuideSupport';
import { pinCastStrandG08 } from './castStrandG08Pins';
import { bindCastStrandG08SourceRows, observeCastStrandG08Native, observeCastStrandG08Sender, castStrandG08CombinedWrench } from './castStrandG08Witness';
import { lfTundishMeshFact } from './lfTundishGeometry';

export const CAST_STRAND_G08_PREFIX_PROGRAM: CastStrandG08Program = Object.freeze({
  revision: 'g08-guide-native-roundtrips-hold-v1', duration_s: 40,
  digest_sha256: '7c3295dfe2a499e80e59a1ae54f7595e92effba4b93c60a4ff68b8f7ce466e36',
  stops_s: Object.freeze([7, 9, 16, 18, 24, 27, 29, 32, 38, 40]),
});
const program = CAST_STRAND_G08_PREFIX_PROGRAM;
const capabilityName = 'original-guide-native-roundtrips-only' as const;
const mountingProfile = 'original-guide-only-selected-before-scene-creation' as const;
const boundary = '기존 guide 장착·구동 이상화 범위; 새 native 정착·전체 강성·건물 정격 미확인';
const dwells = [
  { start: 7, end: 9, kind: 'native-y', roll: 'arc_roll_1_1' },
  { start: 16, end: 18, kind: 'g08-return-1', roll: 'arc_roll_2_-1' },
  { start: 27, end: 29, kind: 'native-xy', roll: 'arc_roll_1_-1' },
  { start: 38, end: 40, kind: 'g08-return-2', roll: 'arc_roll_2_-1' },
] as const;
// Share the exact verified native pose functions with the full program, but never its transfer stages.
export function sampleCastStrandG08GuideRoundtrips(time: number) {
  if (!Number.isFinite(time) || time < 0 || time > 40) throw new RangeError('Original-guide prefix requires extension time in [0,40]');
  const p = sampleCastStrandG08(time);
  return time === 40 ? { ...p, phase: 'g08-hold-2', phase_label: '기존 guide · 두 원본 왕복 완료·G08 지지 유지' } : p;
}
type Assembly = {
  readonly world: Object3D; readonly group: Object3D; readonly sourceRoot: Object3D; readonly material: Mesh;
  readonly sender: CastStrandReceiverGuide; readonly retained: readonly Mesh[]; readonly identity: () => CastStrandG08Identity;
};
type NativeVisit = CastStrandG08Identity & {
  readonly program_revision: string; readonly kind: string; readonly first_elapsed_s: number; readonly last_verified_elapsed_s: number; readonly held_s: number;
  readonly roll_name: string; readonly mesh_uuid: string; readonly geometry_uuid: string; readonly triangle: number;
  readonly point_m: readonly number[]; readonly normal: readonly number[]; readonly material_world_matrix: readonly number[];
  readonly triangle_witness: NonNullable<ReturnType<typeof observeCastStrandG08Native>['contacts'][number]['triangle_witness']>;
};
const initial = (): CastStrandG08StateInput => ({ status: 'idle', elapsed_s: 0, total_elapsed_s: 59, duration_s: null, program: null, receipt_verified: false });
const sameIdentity = (a: CastStrandG08Identity, b: CastStrandG08Identity) => a.binding_key === b.binding_key && a.epoch === b.epoch && a.source_sample_uuid === b.source_sample_uuid && a.source_receiver_uuid === b.source_receiver_uuid && a.source_geometry_uuid === b.source_geometry_uuid;
const sameProgram = (p: CastStrandG08Program | null) => Boolean(p && p.revision === program.revision && p.digest_sha256 === program.digest_sha256 && p.physical_sha256 === program.physical_sha256 && p.duration_s === 40 && p.stops_s.length === program.stops_s.length && p.stops_s.every((t, i) => t === program.stops_s[i]));
function freezeTriangleEvidence(value: unknown): void {
  if (value && typeof value === 'object') { Object.values(value).forEach(freezeTriangleEvidence); Object.freeze(value); }
}

/** Selected at construction. Never constructs or silently removes independent receiving hardware. */
export function createCastStrandG08GuideRoundtrips(a: Assembly) {
  const { material, sender } = a, moving = [material, ...sender.hardware.parts];
  const obstacles = [...new Set([...sender.collision.rows, ...a.retained])];
  const sourceRows = bindCastStrandG08SourceRows(sender.collision.rows, sender.collision.originals);
  let last = initial(), prepared = false, preparationAttempted = false, started = false, invalidated = false;
  let prior: ReturnType<typeof sender.beginG08>['prior'] | null = null, token: object | null = null;
  let pin: ReturnType<typeof pinCastStrandG08> | null = null, sweep: ReturnType<typeof createCastStrandG08Sweep> | null = null;
  let failure: string | null = null, visits: Readonly<Record<string, NativeVisit>> = Object.freeze({});
  type PrefixReceipt = CastStrandG08Identity & { readonly kind: 'native-roundtrips-held'; readonly program_revision: string; readonly program_sha256: string;
    readonly elapsed_s: 40; readonly total_elapsed_s: 99; readonly material_world_matrix: readonly number[]; readonly dwell_receipts: Readonly<Record<string, NativeVisit>> };
  let prefixReceipt: PrefixReceipt | null = null;
  let preflight = { contact_verified: false, support_verified: false, isolation_verified: false, checked_segments: 0, inertial_segments: 0, max_inertial_force_residual_W: 0, max_inertial_moment_residual_Wm: 0, identity: '' };
  const identity = () => {
    const id = a.identity();
    if (!id.binding_key || !Number.isSafeInteger(id.epoch) || id.epoch < 0 || id.source_receiver_uuid !== material.uuid || id.source_geometry_uuid !== material.geometry.uuid || id.source_sample_uuid !== material.userData.source_sample_uuid || prior && !sameIdentity(id, prior)) throw new CastStrandGeometryError('Original-guide prefix source lineage/epoch mismatch');
    return id;
  };
  const invalidate = (error: unknown): never => {
    invalidated = true; prepared = false; prefixReceipt = null; visits = Object.freeze({});
    failure = error instanceof Error ? error.message : String(error); throw error;
  };
  const assertValid = () => {
    if (invalidated) throw new CastStrandGeometryError(failure ?? 'Original-guide prefix invalidated; reset required');
    try { identity(); pin?.assert(); } catch (error: unknown) { invalidate(error); }
  };
  const pose = (time: number, mode: 'live' | 'preflight' | 'rollback') => {
    if (!token) throw new CastStrandGeometryError('Original-guide prefix lacks genuine guide59 capability');
    const p = sampleCastStrandG08GuideRoundtrips(time);
    sender.poseG08(token, { remote_x_m: p.remote_x_m, remote_y_m: p.remote_y_m, backoff_m: 0, new_load_fraction: 0 }, { preflight: mode === 'preflight', rollback: mode === 'rollback' });
    a.group.updateWorldMatrix(true, true); return p;
  };
  const validate = (time: number) => {
    const p = sampleCastStrandG08GuideRoundtrips(time), mass = castStrandG08Mass(material);
    const old = observeCastStrandReceiverGuideSupport(material, sender.hardware), wrench = observeCastStrandG08Sender(material, sender.hardware);
    const edges = sender.hardware.seams.map(seam => { const point = seam.point(), valid = castStrandPointInClosed(point, seam.a) && castStrandPointInClosed(point, seam.b);
      if (!valid) throw new CastStrandGeometryError(`Original-guide actual seam disconnected ${seam.a.name} / ${seam.b.name}`);
      return { a_uuid: seam.a.uuid, b_uuid: seam.b.uuid, point_m: point.toArray(), kind: seam.kind, valid };
    });
    const target = [p.sample_acceleration_m_s2[0] / 9.81, 1 + p.sample_acceleration_m_s2[1] / 9.81, 0, 0, 0, 0];
    const inertial = solveCastStrandG08Wrench(wrench.columns, target);
    if (!old.valid || !wrench.gravity.valid || !inertial.valid || !Number.isFinite(mass.volume_m3) || Math.abs(mass.volume_m3 - 8e-6) > 1e-12) throw new CastStrandGeometryError('Original-guide same8mL current support/inertial equilibrium failed');
    const expected = new Vector3(...frame.center_m).add(new Vector3(p.remote_x_m, p.remote_y_m, 0));
    if (mass.center.distanceTo(expected) > 1e-7 || new Vector3(1, 0, 0).transformDirection(material.matrixWorld).distanceTo(new Vector3(...frame.tangent)) > 1e-7 || new Vector3(0, 1, 0).transformDirection(material.matrixWorld).distanceTo(new Vector3(...frame.normal)) > 1e-7) throw new CastStrandGeometryError('Original-guide actual full specimen pose mismatch');
    if (moving.some(mesh => !sender.region.containsBox(new Box3().setFromObject(mesh, true)))) throw new CastStrandGeometryError('Original-guide swept body outside source broadphase');
    const native = observeCastStrandG08Native(material, sender.collision.rows, sourceRows), qualification = dwells.find(d => time >= d.start && time <= d.end);
    const contact = qualification ? native.contacts.find(row => row.roll_name === qualification.roll) : undefined;
    if (qualification && (!contact?.contact || !contact.triangle_witness || native.simultaneous_distinct_native_contacts || qualification.kind === 'native-xy' && contact.contact.outward_normal[1]! <= 0)) throw new CastStrandGeometryError(`Original-guide actual native dwell contact missing ${qualification.kind}`);
    return { p, mass, old, wrench, inertial, target, native, qualification, contact, edges };
  };
  const prepare = () => {
    if (prepared) { assertValid(); return; }
    if (preparationAttempted || invalidated) throw new CastStrandGeometryError(failure ?? 'Original-guide preparation already failed; reset required');
    const old = sender.observe();
    if (!old.receipt_verified || old.status !== 'finished' || old.elapsed_s !== 25 || old.total_elapsed_s !== 59) throw new CastStrandGeometryError('Original-guide prefix requires actual current historical guide59 completion');
    preparationAttempted = true;
    try {
      // Installation is selected before scene creation; forbid even parked new receiver bodies.
      a.group.traverse(node => { if (node.name === 'castStrandG08IndependentSeatedReceiver' || node.name.startsWith('castStrandG08:')) throw new CastStrandGeometryError('Original-guide-only installation contains independent new hardware'); });
      const bound = sender.beginG08(identity(), () => false); token = bound.token; prior = bound.prior;
      sweep = createCastStrandG08Sweep(moving, obstacles, sender.hardware.seams);
      pose(0, 'preflight'); let previous = validate(0), before = sweep.capture(), previousTime = 0;
      for (const stop of program.stops_s) {
        pose(stop, 'preflight'); const check = validate(stop), after = sweep.capture(); sweep.check(before, after);
        const delta = check.mass.center.clone().sub(previous.mass.center);
        if (delta.length() > 1e-10) {
          const columns = castStrandG08WrenchColumns(previous.wrench.contacts.filter(row => row.valid), previous.mass.center), next = check.wrench.columns;
          if (columns.length !== next.length || columns.some((col, i) => col.some((v, j) => Math.abs(v - next[i]![j]!) > 1e-8))) throw new CastStrandGeometryError('Original-guide moving contact lever invariance failed');
          const acceleration = delta.multiplyScalar(6 / (stop - previousTime) ** 2);
          for (const sign of [-1, 1]) {
            const proof = solveCastStrandG08Wrench(columns, [sign * acceleration.x / 9.81, 1 + sign * acceleration.y / 9.81, 0, 0, 0, 0]);
            if (!proof.valid) throw new CastStrandGeometryError('Original-guide full smoothstep acceleration interval outside actual contact cone');
            preflight.max_inertial_force_residual_W = Math.max(preflight.max_inertial_force_residual_W, proof.force_residual_W);
            preflight.max_inertial_moment_residual_Wm = Math.max(preflight.max_inertial_moment_residual_Wm, proof.moment_residual_Wm);
          }
          preflight.inertial_segments++;
        }
        previous = check; previousTime = stop; before = after; preflight.checked_segments++;
      }
      sweep.stats.valid = true;
    } catch (error: unknown) { invalidate(error); }
    finally { if (token) { sender.endG08(token); token = null; } }
    pin = pinCastStrandG08({ world: a.world, group: a.group, sourceSampleUuid: identity().source_sample_uuid, staticMeshes: [...new Set([...sender.collision.originals, ...sender.collision.rows, ...a.retained])], moving });
    preflight = { ...preflight, contact_verified: true, support_verified: true, isolation_verified: true, identity: JSON.stringify({ ...identity(), program_revision: program.revision, program_sha256: program.digest_sha256, mounting_profile: mountingProfile }) };
    prepared = true; failure = null;
  };
  const fit = (meshes: readonly Mesh[], eye: CastStrandG08Triple) => {
    const bounds = new Box3(); meshes.forEach(mesh => bounds.union(new Box3().setFromObject(mesh, true))); const points: CastStrandG08Triple[] = [];
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) points.push([x, y, z]);
    return { points_m: points, eye_offset_m: eye, up: [0, 1, 0] as CastStrandG08Triple };
  };
  const observe = () => {
    if (!prior) return null;
    assertValid(); let check: ReturnType<typeof validate>;
    try { check = validate(last.elapsed_s); } catch (error: unknown) { return invalidate(error); }
    const id = identity(), { p, native, wrench } = check;
    const terminal = started && prepared && last.elapsed_s === 40 && (last.status === 'running' || last.status === 'verifying' || last.status === 'held') && dwells.every(d => (visits[d.kind]?.held_s ?? 0) >= 2 - 1e-7);
    if (terminal && !prefixReceipt) prefixReceipt = Object.freeze({ ...id, kind: 'native-roundtrips-held', program_revision: program.revision, program_sha256: program.digest_sha256!, elapsed_s: 40, total_elapsed_s: 99, material_world_matrix: Object.freeze(material.matrixWorld.toArray()), dwell_receipts: visits });
    const matrices = [material, ...sender.hardware.parts].map(mesh => ({ mesh_uuid: mesh.uuid, geometry_uuid: mesh.geometry.uuid, parent_uuid: mesh.parent?.uuid ?? null, world_matrix: mesh.matrixWorld.toArray() }));
    const upwardImpossible = native.contacts.length === 0 || native.touching_normals.every(n => n[1]! <= 0) || [-1, 1].some(sign => native.touching_normals.length > 0 && native.touching_normals.every(n => sign * n[2]! > 0));
    return { ...id, ...last, status: terminal ? 'held' as const : last.status, program, phase: p.phase, phase_label: p.phase_label,
      selected_capability: capabilityName, installation_profile: 'original-guide-only' as const, mounting_profile: mountingProfile, new_hardware_installed: false, prefix_qualified: prepared && check.old.valid && check.inertial.valid, authority: 'local_design', live_execution: false,
      receipt_verified: false, receipt: null, full_receiver_transfer_receipt: null, prefix_receipt_verified: terminal && Boolean(prefixReceipt), prefix_receipt: prefixReceipt,
      preflight, prior_guide_receipt: prior, current_owner: 'local_receiver_guide', physical_support_verified: check.old.valid && wrench.gravity.valid && check.inertial.valid,
      load_semantics: 'guide-only' as const, load_family: { old_guide_fraction_range: [1, 1], new_receiver_fraction_range: [0, 0], witness_parameter: 0, measured: false, unique: false },
      reactions: { additional_native_roll_contact: native.additional_distinct_native_contact, native_upward_weight_fraction: upwardImpossible ? 0 : null, native_horizontal_reaction_per_unit_weight: upwardImpossible ? 0 : null, old_guide_weight_fraction: 1, new_receiver_weight_fraction: 0 },
      reaction_basis: 'Actual old-guide-only full-weight admissible witness. Native contact is geometric, forces unmeasured; no inferred native takeover.',
      native_contact: native, native_support: { contact_roll_names: native.contacts.map(row => row.roll_name), simultaneous_distinct_native_contacts: native.simultaneous_distinct_native_contacts, feasible: false, upward_fraction_range: upwardImpossible ? [0, 0] : null, upward_witness_fraction: upwardImpossible ? 0 : null, applied: false, measured: false },
      native_visit_receipts: visits, current_contact_matrices: matrices, native_load_path_clear: native.all_native_surfaces_separated, simultaneous_distinct_native_contacts: native.simultaneous_distinct_native_contacts,
      native_admissible_witness: castStrandG08CombinedWrench(wrench.contacts, native, material), native_positive_capacity_witness: null,
      receiver_gravity_capable: false, receiver_six_axis_ready: false, sender_wrench: wrench, sender_support: check.old, support: null,
      allocation: { ...wrench.gravity, semantics: 'old-guide-only admissible witness, unmeasured', witness_parameter: 0 }, guide_clearance: { verified: false, min_gap_m: 0 },
      sample: lfTundishMeshFact(material), center_of_mass_m: check.mass.center.toArray(),
      nominal_sample_inertial_wrench: { ...check.inertial, target_W: check.target, program_velocity_m_s: p.sample_velocity_m_s, program_acceleration_m_s2: p.sample_acceleration_m_s2, equipment_self_weight_inertia_included: false, drive_rating_certified: false },
      attachment: { valid: true, sender_edges: check.edges, source_root_uuid: a.sourceRoot.uuid, fixed_boundary: boundary, global_native_mount_verified: false },
      mount_support: null, full_load_acceptance: null, sender_backoff_m: 0, receiver_travel_m: 0, remote_x_m: p.remote_x_m, remote_y_m: p.remote_y_m,
      hardware: [], continuous_sweep: sweep ? { ...sweep.stats } : null,
      camera_fit: { mounted: fit(moving, [.8, .25, 1.3]), close: fit([material, ...sender.hardware.pockets.flatMap(pocket => [pocket.back, pocket.front, pocket.floor])], [.22, .05, .14]) },
      static_preflight_identity: preflight.identity, source_pin_identity: pin ? { ...pin.identity, source_root_uuid: a.sourceRoot.uuid, asset_sha256: typeof a.sourceRoot.userData.sourceSha256 === 'string' ? a.sourceRoot.userData.sourceSha256 : null } : null,
      failure_reason: failure, disposition: terminal ? 'Original guide native roundtrips physically held; no full receiver transfer or native mounting certification' : boundary };
  };
  const apply = (next: CastStrandG08StateInput, context: { readonly enabled: boolean; readonly sourceView: boolean }) => {
    prepare(); assertValid();
    const dt = next.elapsed_s - last.elapsed_s, advancing = dt > 1e-9 || next.status === 'running' && last.status !== 'running';
    const stop = program.stops_s.find(t => t > last.elapsed_s) ?? 40;
    if (!sameProgram(next.program) || next.duration_s !== 40 || !Number.isFinite(next.elapsed_s) || dt < 0 || dt > .100001 || next.elapsed_s > stop || next.elapsed_s < 0 || next.elapsed_s > 40 || next.total_elapsed_s !== 59 + next.elapsed_s || next.receipt_verified || next.status === 'finished' || next.status === 'idle'
      || advancing && (!context.enabled || context.sourceView) || last.status === 'idle' && (next.status !== 'running' || next.elapsed_s !== 0) || last.status !== 'running' && dt > 1e-9 || next.status === 'verifying' && next.elapsed_s !== 40
      || next.status === 'held' && (!prefixReceipt || next.elapsed_s !== 40) || prefixReceipt && next.status !== 'verifying' && next.status !== 'held' || last.status === 'verifying' && next.status !== 'verifying' && next.status !== 'held' || last.status === 'held' && next.status !== 'held') throw new CastStrandGeometryError('Original-guide active-view/monotone/stop/program contract mismatch');
    if (!sweep || !prior) throw new CastStrandGeometryError('Original-guide source preflight missing');
    const previous = last, previousVisits = visits, wasStarted = started, before = sweep.capture();
    try {
      if (!started) { const bound = sender.beginG08(identity(), () => false); token = bound.token; started = true; }
      for (const dwell of dwells) if (next.elapsed_s > dwell.end && (visits[dwell.kind]?.held_s ?? 0) < 2 - 1e-7) throw new CastStrandGeometryError(`Original-guide completed actual 2s dwell required ${dwell.kind}`);
      pose(next.elapsed_s, 'live'); const check = validate(next.elapsed_s); sweep.check(before, sweep.capture());
      const q = check.contact, dwell = check.qualification;
      if (dwell && q?.contact && q.triangle_witness) {
        const old = visits[dwell.kind], first = old?.first_elapsed_s ?? next.elapsed_s;
        if (!old && Math.abs(first - dwell.start) > 1e-7 || old && Math.abs(old.last_verified_elapsed_s - previous.elapsed_s) > 1e-7) throw new CastStrandGeometryError('Original-guide native dwell lacks contiguous actual start');
        const triangleWitness = structuredClone(q.triangle_witness);
        freezeTriangleEvidence(triangleWitness);
        visits = Object.freeze({ ...visits, [dwell.kind]: Object.freeze({ ...identity(), program_revision: program.revision, kind: dwell.kind, first_elapsed_s: first, last_verified_elapsed_s: next.elapsed_s, held_s: next.elapsed_s - first,
          roll_name: q.roll_name, mesh_uuid: q.triangle_witness.mesh_uuid, geometry_uuid: q.triangle_witness.geometry_uuid, triangle: q.contact.target_triangle, point_m: Object.freeze([...q.contact.point_m]), normal: Object.freeze([...q.contact.outward_normal]), material_world_matrix: Object.freeze(material.matrixWorld.toArray()), triangle_witness: triangleWitness }) });
      }
      last = Object.freeze({ ...next }); pin?.accept(); failure = null; return observe();
    } catch (error: unknown) {
      last = previous; visits = previousVisits; prefixReceipt = null;
      try { if (token) pose(previous.elapsed_s, 'rollback'); if (!wasStarted && token) { sender.endG08(token); token = null; started = false; } pin?.accept(); }
      catch (rollbackError: unknown) { return invalidate(rollbackError); }
      return invalidate(error);
    }
  };
  const reset = () => {
    if (token) sender.endG08(token);
    last = initial(); token = null; prior = null; pin = null; sweep = null; prepared = false; preparationAttempted = false; started = false; invalidated = false; prefixReceipt = null; visits = Object.freeze({}); failure = null;
    preflight = { contact_verified: false, support_verified: false, isolation_verified: false, checked_segments: 0, inertial_segments: 0, max_inertial_force_residual_W: 0, max_inertial_moment_residual_Wm: 0, identity: '' };
  };
  return { prepare, apply, observe, reset, get active() { return started; }, get currentOwner() { return 'local_receiver_guide'; }, get prepared() { return prepared; }, get preparation() { return { attempted: preparationAttempted, ready: prepared, failure_reason: failure }; } };
}
export type CastStrandG08GuideRoundtrips = ReturnType<typeof createCastStrandG08GuideRoundtrips>;
