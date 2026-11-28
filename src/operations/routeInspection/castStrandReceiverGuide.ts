import { Box3, Mesh, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { CastStrandHardware } from './castStrandHardware';
import type { CastStrandReceiverGuideState } from './castStrandReceiverGuideState';
import { initialCastStrandReceiverGuide, receiverGuidePhaseAt, sampleCastStrandReceiverGuide } from './castStrandReceiverGuideState';
import type { CastStrandReceiverGuideHardware } from './castStrandReceiverGuideHardware';
import { buildCastStrandReceiverGuideHardware, RECEIVER_GUIDE_DESIGN as d } from './castStrandReceiverGuideHardware';
import { createCastStrandCollision } from './castStrandGeometry';
import { createCastStrandReceiverGuideProof } from './castStrandReceiverGuideProof';
import { createCastStrandReceiverGuideSweep } from './castStrandReceiverGuideSweep';
import { observeCastStrandReceiverGuideSupport } from './castStrandReceiverGuideSupport';
import { castStrandGuidePadSeparation, observeCastStrandGuideTarget } from './castStrandReceiverGuideContact';
import { CastStrandGeometryError } from './castStrandDesign';
import { pinCastStrandReceiverGuideWorld } from './castStrandReceiverGuidePins';
import type { CastStrandG08Identity } from './castStrandG08Program';
import { castStrandG08Mass } from './castStrandG08Solver';
import { lfTundishMeshFact } from './lfTundishGeometry';

type Assembly = { readonly world: Object3D; readonly group: Object3D; readonly material: Mesh; readonly hardware: CastStrandHardware;
  readonly tray: readonly Mesh[]; readonly source: { readonly root: Object3D; readonly support: Mesh; readonly sen: Mesh }; readonly sampleUuid: string; readonly parkedExtras?: readonly Mesh[]; readonly receiverHardware?: CastStrandReceiverGuideHardware };
export function createCastStrandReceiverGuide(assembly: Assembly) {
  const { material, hardware } = assembly, guide = assembly.receiverHardware ?? buildCastStrandReceiverGuideHardware(); assembly.group.add(guide.group); guide.apply(0);
  const plate = hardware.plate.find(mesh => mesh.name.endsWith('slottedPlateRight'));
  if (!plate) throw new CastStrandGeometryError('수신 가이드 실제 대체 슬롯판 필요');
  const target = assembly.source.root.getObjectByName('arc_roll_2_-1'), targets: Mesh[] = [];
  if (!target) throw new CastStrandGeometryError('실제 원본 다음 지지 롤 필요');
  target.traverse(object => { if (object instanceof Mesh) targets.push(object); });
  const region = new Box3(new Vector3(538.05, 3.20, 8.60), new Vector3(539.55, 5.52, 11.40));
  const collision = createCastStrandCollision(assembly.world, assembly.group, { material, replacedPlate: assembly.source.support, replacedSen: assembly.source.sen,
    tray: assembly.tray, sampleUuid: assembly.sampleUuid, region });
  const proof = createCastStrandReceiverGuideProof({ material, guide, obstacles: collision.rows, retained: [...hardware.parts, ...assembly.tray, ...(assembly.parkedExtras ?? [])], mountingPlate: plate });
  let last = initialCastStrandReceiverGuide(), accepted: { readonly binding_key: string; readonly epoch: number; readonly source_sample_uuid: string; readonly accepted_at_s: number; readonly material_world_matrix: readonly number[] } | null = null;
  let handoff: { readonly identity: CastStrandG08Identity; readonly prior: Readonly<{ readonly elapsed_s: 25; readonly duration_s: 25; readonly total_elapsed_s: 59; readonly receipt_verified: true } & CastStrandG08Identity>;
    readonly samplePosition: Vector3; readonly token: object; readonly newOwnerValid: () => boolean; remote_x_m: number; remote_y_m: number; backoff_m: number; new_load_fraction: number } | null = null;
  let frozen: { readonly center: Vector3; readonly pads: readonly number[]; readonly stemPositions: readonly number[]; readonly stemScales: readonly number[] } | null = null;
  let preflight = { valid: false, checked_poses: 0, continuous_sweep: { valid: false, intervals: 0, checked_pairs: 0, relative_invariance_pairs: 0, method: '' } };
  const massEnvelopeKg = new Map<Mesh, number>();
  const captureMassEnvelope = () => { for (const mesh of guide.parts) { const mass = castStrandG08Mass(mesh).volume_m3 * 7850; massEnvelopeKg.set(mesh, Math.max(massEnvelopeKg.get(mesh) ?? 0, mass)); } };
  let assertStatic: (() => void) | null = null;
  let currentProof: ReturnType<typeof proof.check> | null = null;
  const pose = (time: number) => {
    const path = guide.apply(time);
    if (!frozen) return;
    material.position.copy(frozen.center).add(path.delta);
    hardware.pads.forEach((mesh, index) => { mesh.position.y = (frozen?.pads[index] ?? .0024) + d.pad_stroke_m * path.pad_fraction; });
    hardware.stems.forEach(mesh => { const bottom = .0044 + d.pad_stroke_m * path.pad_fraction; mesh.position.y = (bottom + .005) / 2; mesh.scale.y = (.005 - bottom) / .0006; });
    assembly.group.updateWorldMatrix(true, true);
  };
  const checkPose = (time: number) => {
    currentProof = proof.check();
    collision.check(material, [...hardware.parts.filter(mesh => !hardware.plate.includes(mesh)), ...assembly.tray]);
    const support = observeCastStrandReceiverGuideSupport(material, guide);
    if (time >= 2 && !support.valid) throw new CastStrandGeometryError('수신 가이드 실제 접촉·중력 지지 평형 실패');
    const gaps = hardware.pads.map(pad => castStrandGuidePadSeparation(material, pad));
    if (time >= 8 && gaps.some(row => row.distance_m < d.pad_stroke_m - 1e-7)) throw new CastStrandGeometryError('수신 가이드 이동 전 실제 패드 분리 거리 부족');
    return support;
  };
  const certify = () => {
    const moving = [material, ...guide.parts, ...hardware.pads, ...hardware.stems];
    const padJoints = hardware.pads.flatMap((pad, index) => { const stem = hardware.stems[index]; return stem ? [{ a: pad, b: stem, radius_m: .01, point: () => pad.localToWorld(new Vector3(0, .002, 0)) }] : []; });
    const sweep = createCastStrandReceiverGuideSweep({ moving, obstacles: [...collision.rows, ...hardware.parts.filter(mesh => !hardware.pads.some(pad => pad === mesh) && !hardware.stems.some(stem => stem === mesh)), ...assembly.tray, ...(assembly.parkedExtras ?? [])], joints: [...guide.seams, ...padJoints] });
    let checked = 0;
    try {
      pose(0); captureMassEnvelope(); checkPose(0); let before = sweep.capture(); checked++;
      for (let step = 1; step <= 100; step++) {
        const time = step / 4; pose(time); captureMassEnvelope(); checkPose(time); const after = sweep.capture(); sweep.check(before, after); before = after; checked++;
      }
      sweep.stats.valid = true; preflight = { valid: true, checked_poses: checked, continuous_sweep: { ...sweep.stats } };
      assertStatic = pinCastStrandReceiverGuideWorld(collision.originals, { world: assembly.world, own: assembly.group, sampleUuid: assembly.sampleUuid });
    } finally { pose(0); sweep.dispose(); }
  };
  const observe = () => {
    assertStatic?.();
    const path = sampleCastStrandReceiverGuide(last.elapsed_s), support = observeCastStrandReceiverGuideSupport(material, guide);
    const gaps = hardware.pads.map(pad => castStrandGuidePadSeparation(material, pad));
    const targetContact = last.elapsed_s >= 24 ? observeCastStrandGuideTarget(material, targets) : null;
    const active = last.status !== 'idle', loaded = active && last.elapsed_s >= 4 && support.valid && Boolean(accepted);
    const verified = active && last.elapsed_s === 25 && loaded && path.gripReleased && gaps.every(row => row.distance_m >= d.pad_stroke_m - 1e-7) && Boolean(targetContact?.valid) && Boolean(currentProof?.valid) && preflight.valid;
    return { ...last, authority: 'local_design', live_execution: false, installed: true, parked: !active, receipt_verified: !handoff && verified, receipt_is_history: Boolean(handoff), historical_terminal_receipt: handoff?.prior ?? null,
      support_owner: handoff ? 'g08_receiver_operation' : loaded ? 'local_receiver_guide' : 'original_pickup_and_first_roll', phase: active ? last.phase : 'idle',
      load_transfer: { contact: support.contacts, gravity_support_proof: support.gravity_support_proof, support_polygon: support.support_polygon,
        reference_reactions_are_full_load_unit_weight_basis: true, current_allocated_reactions: support.contacts.map(row => ({ mesh_uuid: row.mesh_uuid, force_per_unit_weight: row.reaction_per_unit_weight.map(value => value * (handoff ? 1 - handoff.new_load_fraction : active ? path.load_fraction : 0)) })), allocation_is_admissible_witness_during_g08: Boolean(handoff), guide_load_fraction: handoff ? null : active ? path.load_fraction : 0, prior_support_residual: handoff ? 0 : active ? 1 - path.load_fraction : 1, verified: loaded && !handoff,
        accepted_receipt: accepted, held_s: accepted ? Math.max(0, last.elapsed_s - accepted.accepted_at_s) : 0, method: 'prescribed local quasi-static equilibrium, not force or pressure measurement' },
      gripReleased: active && path.gripReleased, padsRetracted: active && last.elapsed_s >= 8, pad_retraction_m: active ? d.pad_stroke_m * path.pad_fraction : 0, actual_pad_separation: gaps,
      specimen: lfTundishMeshFact(material), guide_meshes: guide.parts.map(lfTundishMeshFact), pads: hardware.pads.map(lfTundishMeshFact), target_meshes: targets.map(lfTundishMeshFact), target_contact: targetContact,
      collision_proof: handoff && currentProof ? { ...currentProof, historical_before_g08: true } : currentProof, preflight, region_m: region, target_load_transfer_claimed: false,
      constraint: 'new local bolted replacement-plate mount, moment-constrained screw stages and holding brakes; no industrial dynamics/load/thermal rating' };
  };
  const apply = (next: CastStrandReceiverGuideState, context: { readonly enabled: boolean; readonly sourceView: boolean; readonly bindingKey: string; readonly epoch: number }) => {
    if (handoff) throw new CastStrandGeometryError('G08 active custody requires controlled handoff API');
    const delta = next.elapsed_s - last.elapsed_s, advancing = delta > 1e-9 || next.status === 'running' && last.status !== 'running';
    if (advancing && (!context.enabled || context.sourceView)) throw new CastStrandGeometryError('수신 가이드 현재 활성 국소 보기 필요');
    if (!Number.isFinite(next.elapsed_s) || delta < -1e-9 || delta > .100001 || next.elapsed_s > 25 || next.duration_s !== 25 || next.total_elapsed_s !== 34 + next.elapsed_s || next.phase !== receiverGuidePhaseAt(next.elapsed_s)
      || last.status === 'idle' && (next.status !== 'running' || next.elapsed_s !== 0) || last.status !== 'running' && delta > 1e-9
      || last.status === 'finished' && next.status !== 'finished' || next.status === 'verifying' && next.elapsed_s !== 25
      || next.status === 'finished' && (next.elapsed_s !== 25 || !next.receipt_verified || last.status !== 'verifying' && last.status !== 'finished') || next.status !== 'finished' && next.receipt_verified) throw new CastStrandGeometryError(`수신 가이드 실제 순차 재생·일회성 시각 계약 불일치 (${delta > .100001 ? 'step-too-large' : 'sequence-contract'}; ${last.status}@${last.elapsed_s} → ${next.status}@${next.elapsed_s}; delta=${delta})`);
    if (!frozen) {
      frozen = { center: material.position.clone(), pads: hardware.pads.map(mesh => mesh.position.y), stemPositions: hardware.stems.map(mesh => mesh.position.y), stemScales: hardware.stems.map(mesh => mesh.scale.y) };
      certify();
    }
    assertStatic?.();
    if (next.elapsed_s >= 5 && (!accepted || accepted.binding_key !== context.bindingKey || accepted.epoch !== context.epoch || next.elapsed_s - accepted.accepted_at_s < 1 - 1e-7)) throw new CastStrandGeometryError('수신 가이드 실제 전량 지지 인계 후1초 유지 영수증 필요');
    try {
      pose(next.elapsed_s); const support = checkPose(next.elapsed_s);
      if (next.elapsed_s >= 4 && next.elapsed_s < 5 && support.valid && !accepted) accepted = Object.freeze({ binding_key: context.bindingKey, epoch: context.epoch, source_sample_uuid: assembly.sampleUuid, accepted_at_s: next.elapsed_s, material_world_matrix: Object.freeze(material.matrixWorld.toArray()) });
      last = next; return observe();
    } catch (error: unknown) { pose(last.elapsed_s); throw error; }
  };
  const reset = () => { handoff = null; frozen = null; last = initialCastStrandReceiverGuide(); accepted = null; preflight = { ...preflight, valid: false }; assertStatic = null; currentProof = null; massEnvelopeKg.clear(); guide.apply(0); };
  const beginG08 = (identity: CastStrandG08Identity, newOwnerValid: () => boolean) => {
    assertStatic?.(); const actual = observe();
    if (handoff || !actual.receipt_verified || last.status !== 'finished' || last.elapsed_s !== 25 || !accepted || identity.binding_key !== accepted.binding_key || identity.epoch !== accepted.epoch
      || identity.source_sample_uuid !== assembly.sampleUuid || identity.source_receiver_uuid !== material.uuid || identity.source_geometry_uuid !== material.geometry.uuid)
      throw new CastStrandGeometryError('G08 handoff requires actual current guide59 receipt and identical source lineage');
    const token = Object.freeze({}), prior = Object.freeze({ ...identity, elapsed_s: 25 as const, duration_s: 25 as const, total_elapsed_s: 59 as const, receipt_verified: true as const });
    handoff = { identity, prior, token, newOwnerValid, samplePosition: material.position.clone(), remote_x_m: 0, remote_y_m: 0, backoff_m: 0, new_load_fraction: 0 };
    return { token, prior };
  };
  const poseG08 = (token: object, next: { readonly remote_x_m: number; readonly remote_y_m: number; readonly backoff_m: number; readonly new_load_fraction: number }, options: { readonly rollback?: boolean; readonly preflight?: boolean } = {}) => {
    assertStatic?.();
    if (!handoff || token !== handoff.token || ![next.remote_x_m, next.remote_y_m, next.backoff_m, next.new_load_fraction].every(Number.isFinite) || next.remote_x_m < -.32 || next.remote_x_m > .01 || next.remote_y_m < 0 || next.remote_y_m > 1.251
      || next.backoff_m < 0 || next.backoff_m > .020 || next.new_load_fraction < 0 || next.new_load_fraction > 1 || (next.remote_y_m > 0 || next.remote_x_m !== 0) && (next.backoff_m > 0 || next.new_load_fraction > 0)
      || !options.rollback && !options.preflight && next.backoff_m > 0 && (next.new_load_fraction !== 1 || !handoff.newOwnerValid()))
      throw new CastStrandGeometryError('G08 old guide drive/handoff authorization mismatch');
    const before = { remote_x_m: handoff.remote_x_m, remote_y_m: handoff.remote_y_m, backoff_m: handoff.backoff_m, new_load_fraction: handoff.new_load_fraction }, sampleBefore = material.position.clone();
    const put = (pose: typeof before) => {
      guide.applyTerminalOffset(new Vector3(pose.remote_x_m, pose.remote_y_m, 0).addScaledVector(new Vector3(...d.tangent), pose.backoff_m));
      if (pose.new_load_fraction < 1 || pose.remote_y_m > 0) material.position.copy(handoff!.samplePosition).add(new Vector3(pose.remote_x_m, pose.remote_y_m, 0));
      assembly.group.updateWorldMatrix(true, true);
    };
    try {
      put(next);
      if (next.new_load_fraction < 1 && !observeCastStrandReceiverGuideSupport(material, guide).valid) throw new CastStrandGeometryError('G08 old guide lost measured gravity support before transfer');
      Object.assign(handoff, next);
    } catch (error: unknown) { put(before); material.position.copy(sampleBefore); assembly.group.updateWorldMatrix(true, true); throw error; }
  };
  const endG08 = (token: object) => { if (!handoff || token !== handoff.token) throw new CastStrandGeometryError('G08 rollback capability mismatch'); poseG08(token, { remote_x_m: 0, remote_y_m: 0, backoff_m: 0, new_load_fraction: 0 }, { rollback: true }); handoff = null; };
  return { hardware: guide, get massEnvelopeKg() { return new Map(massEnvelopeKg); }, target, targets, collision, region, apply, observe, reset, beginG08, poseG08, endG08, checkParked: () => { currentProof = proof.check(); return currentProof; } };
}
export type CastStrandReceiverGuide = ReturnType<typeof createCastStrandReceiverGuide>;
