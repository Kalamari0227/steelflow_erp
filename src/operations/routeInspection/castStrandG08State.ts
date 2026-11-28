import type { CastStrandState } from './castStrandState';

// Structural UI boundary accepted by geometry/CONTRACT.md. Geometry supplies every schedule and physical fact.
export type CastStrandInstallationProfile = 'native-v5' | 'original-guide-only';
export const CAST_STRAND_G08_PREFIX_REVISION = 'g08-guide-native-roundtrips-hold-v1';
export const CAST_STRAND_G08_PREFIX_DIGEST = '7c3295dfe2a499e80e59a1ae54f7595e92effba4b93c60a4ff68b8f7ce466e36';
export type CastStrandG08Identity = {
  readonly binding_key: string; readonly epoch: number;
  readonly source_sample_uuid: string; readonly source_receiver_uuid: string; readonly source_geometry_uuid: string;
};
export type CastStrandG08Program = {
  readonly revision: string; readonly duration_s: number; readonly stops_s: readonly number[];
  readonly digest_sha256?: string; readonly physical_sha256?: string;
};
export type CastStrandG08Fit = {
  readonly points_m: readonly (readonly [number, number, number])[];
  readonly eye_offset_m: readonly [number, number, number];
  readonly up?: readonly [number, number, number];
};
export type CastStrandG08Receipt = CastStrandG08Identity & {
  readonly program_revision: string; readonly program_sha256?: string; readonly physical_sha256?: string; readonly elapsed_s: number; readonly total_elapsed_s: number;
};
export const CAST_STRAND_G08_MOUNT_BOUNDARY = '실제 CAST 원본 프레임의 국소 모델 하중, 건물/제철 운전 정격 미확인';
export type CastStrandG08MountSupport = {
  readonly kind: 'native-cast-frame-v5';
  readonly admitted: boolean; readonly qualified: boolean; readonly source_preserved: boolean; readonly mount_preserved: boolean;
  readonly geometry_verified: boolean; readonly source_native_verified: boolean; readonly positive_backing_verified: boolean;
  readonly old_guide_path_verified: boolean; readonly new_carrier_path_verified: boolean; readonly gravity_verified: boolean; readonly wrench_verified: boolean; readonly rigid_model_verified: boolean;
  readonly program_revision: string; readonly program_digest_sha256: string; readonly physical_sha256: string; readonly source_root_uuid: string;
  readonly source_sha256: string; readonly package_sha256: string; readonly installation_epoch: number;
  readonly anchors: readonly {
    readonly source_semantic: string; readonly source_role: 'structural-boss' | 'bearing-housing' | 'pressure-body' | 'upper-frame'; readonly source_mesh_uuid: string; readonly source_geometry_uuid: string; readonly source_parent_uuid: string;
    readonly source_instance_index: number | null; readonly fixture_mesh_uuid: string; readonly recipient: 'receiver-frame' | 'old-guide-frame';
    readonly force_N: readonly [number, number, number]; readonly moment_Nm: readonly [number, number, number]; readonly reference_m: readonly [number, number, number]; readonly verified: boolean;
  }[];
};
export type CastStrandG08PrefixReceipt = CastStrandG08Identity & {
  readonly kind: 'native-roundtrips-held'; readonly program_revision: string; readonly program_sha256: string;
  readonly elapsed_s: number; readonly total_elapsed_s: number;
  readonly dwell_receipts: Readonly<Record<string, { readonly held_s: number; readonly mesh_uuid: string; readonly geometry_uuid: string; readonly roll_name: string }>>;
};
export type CastStrandG08Observation = CastStrandG08Identity & {
  readonly program: CastStrandG08Program;
  readonly elapsed_s: number;
  readonly installation_profile?: CastStrandInstallationProfile; readonly selected_capability?: string;
  readonly new_hardware_installed?: boolean; readonly prefix_qualified?: boolean;
  readonly prefix_receipt?: unknown; readonly full_receiver_transfer_receipt?: null | CastStrandG08Receipt;
  readonly mount_support?: unknown;
  readonly physical_support_verified?: boolean;
  readonly native_support?: {
    readonly contact_roll_names: readonly string[]; readonly simultaneous_distinct_native_contacts: boolean | null;
    readonly feasible: boolean; readonly upward_fraction_range: readonly number[] | null; readonly upward_witness_fraction: number | null;
  };
  readonly phase?: string; readonly phase_label?: string;
  readonly load_semantics?: string;
  readonly load_family?: {
    readonly old_guide_fraction_range: readonly number[]; readonly new_receiver_fraction_range: readonly number[];
    readonly witness_parameter: number | null;
  } | null;
  readonly guide_clearance?: { readonly verified: boolean; readonly min_gap_m: number | null };
  readonly native_load_path_clear?: boolean;
  readonly preflight: { readonly contact_verified: boolean; readonly support_verified: boolean; readonly isolation_verified: boolean };
  readonly prior_guide_receipt: (CastStrandG08Identity & {
    readonly elapsed_s: 25; readonly duration_s: 25; readonly total_elapsed_s: 59; readonly receipt_verified: boolean;
  }) | null;
  readonly receipt_verified: boolean; readonly receipt: CastStrandG08Receipt | null;
  readonly current_owner: string | null;
  readonly reactions: {
    readonly additional_native_roll_contact: boolean | null;
    readonly native_upward_weight_fraction: number | null;
    readonly native_horizontal_reaction_per_unit_weight: number | null;
    readonly old_guide_weight_fraction: number | null; readonly new_receiver_weight_fraction: number | null;
  };
  readonly camera_fit: { readonly mounted: CastStrandG08Fit | null; readonly close: CastStrandG08Fit | null };
};
export type CastStrandG08State = {
  readonly status: 'idle' | 'running' | 'paused' | 'verifying' | 'finished' | 'held';
  readonly elapsed_s: number; readonly total_elapsed_s: number; readonly duration_s: number | null;
  readonly program: CastStrandG08Program | null; readonly receipt_verified: boolean; readonly mount_identity?: string | null; readonly selected_capability?: string | null; readonly prefix_receipt_verified?: boolean;
};
export const initialCastStrandG08 = (): CastStrandG08State => ({ status: 'idle', elapsed_s: 0, total_elapsed_s: 59, duration_s: null, program: null, receipt_verified: false, mount_identity: null, selected_capability: null, prefix_receipt_verified: false });
const sameProgram = (a: CastStrandG08Program, b: CastStrandG08Program) => a.revision === b.revision && a.digest_sha256 === b.digest_sha256 && a.physical_sha256 === b.physical_sha256 && a.duration_s === b.duration_s
  && a.stops_s.length === b.stops_s.length && a.stops_s.every((time, index) => time === b.stops_s[index]);
function validProgram(program: CastStrandG08Program) {
  return Boolean(program.revision) && Number.isFinite(program.duration_s) && program.duration_s > 0
    && program.stops_s.every((time, index) => Number.isFinite(time) && time > 0 && time <= program.duration_s && (index === 0 || time > program.stops_s[index - 1]!));
}
function sameIdentity(state: CastStrandState, actual: CastStrandG08Identity) {
  const first = state.first_withdrawal_receipt;
  return Boolean(first && Number.isSafeInteger(state.epoch) && state.epoch >= 0 && state.bindingKey && actual.binding_key === state.bindingKey && actual.epoch === state.epoch
    && first.binding_key === state.bindingKey && first.epoch === state.epoch
    && first.source_sample_uuid && first.source_receiver_uuid && first.source_geometry_uuid
    && actual.source_sample_uuid === first.source_sample_uuid && actual.source_receiver_uuid === first.source_receiver_uuid && actual.source_geometry_uuid === first.source_geometry_uuid);
}
export function castStrandG08PriorComplete(state: CastStrandState) {
  const first = state.first_withdrawal_receipt, post = state.post_finish, guide = state.receiver_guide;
  return state.status === 'finished' && state.stage === 'supported' && state.elapsed_s === 31 && first?.elapsed_s === 31 && first.roll_angle_rad === -.04
    && post.status === 'finished' && post.receipt_verified && post.elapsed_s === 3 && post.duration_s === 3 && post.total_elapsed_s === 34 && post.additional_angle_rad === -.03
    && guide.status === 'finished' && guide.receipt_verified && guide.phase === 'terminal' && guide.elapsed_s === 25 && guide.duration_s === 25 && guide.total_elapsed_s === 59;
}
export function castStrandG08ObservationMatches(state: CastStrandState, actual: CastStrandG08Observation | null): actual is CastStrandG08Observation {
  return Boolean(actual && sameIdentity(state, actual) && validProgram(actual.program) && actual.elapsed_s === state.g08_receiver.elapsed_s
    && (state.g08_receiver.program === null || sameProgram(state.g08_receiver.program, actual.program)));
}
function priorGuideReceiptMatches(state: CastStrandState, actual: CastStrandG08Observation): boolean {
  const prior = actual.prior_guide_receipt;
  return Boolean(prior && sameIdentity(state, prior) && prior.receipt_verified && prior.elapsed_s === 25 && prior.duration_s === 25 && prior.total_elapsed_s === 59);
}
export function castStrandG08ReadyObservation(state: CastStrandState, actual: CastStrandG08Observation | null): actual is CastStrandG08Observation {
  return castStrandG08PriorComplete(state) && castStrandG08ObservationMatches(state, actual)
    && actual.preflight.contact_verified && actual.preflight.support_verified && actual.preflight.isolation_verified && priorGuideReceiptMatches(state, actual);
}
export function canStartCastStrandG08(state: CastStrandState, actual: CastStrandG08Observation | null): boolean {
  const next = state.g08_receiver;
  if (!castStrandG08ReadyObservation(state, actual) || next.status !== 'idle' && next.status !== 'paused'
    || !Number.isFinite(next.elapsed_s) || next.elapsed_s < 0 || next.elapsed_s > actual.program.duration_s || next.total_elapsed_s !== 59 + next.elapsed_s || next.receipt_verified
    || next.status === 'idle' && (next.elapsed_s !== 0 || next.duration_s !== null || next.program !== null || next.mount_identity != null)
    || !(state.installation_profile === 'original-guide-only' ? castStrandG08PrefixObservationMatches(state, actual) : castStrandG08QualifiedMount(state, actual))
    || next.status === 'paused' && !castStrandG08SupportMatches(state, actual)
    || next.status === 'paused' && (next.duration_s !== actual.program.duration_s || next.program === null)) return false;
  return true;
}
export function startCastStrandG08(state: CastStrandState, admitted: boolean, actual: CastStrandG08Observation | null): CastStrandState {
  if (!admitted || !canStartCastStrandG08(state, actual) || !actual) return state;
  const mount = readCastStrandG08MountSupport(actual.mount_support);
  if (state.installation_profile !== 'original-guide-only' && !mount) return state;
  const program = Object.freeze({ ...actual.program, stops_s: Object.freeze([...actual.program.stops_s]) });
  return { ...state, g08_receiver: { ...state.g08_receiver, program, duration_s: program.duration_s, mount_identity: mount ? castStrandG08MountIdentity(mount) : null, selected_capability: actual.selected_capability ?? 'native-full-transfer', status: state.g08_receiver.elapsed_s === program.duration_s ? 'verifying' : 'running' } };
}
export function advanceCastStrandG08(value: CastStrandG08State, dt: number): CastStrandG08State {
  if (value.status !== 'running' || !value.program || !validProgram(value.program) || value.duration_s !== value.program.duration_s || !Number.isFinite(dt) || dt <= 0
    || !Number.isFinite(value.elapsed_s) || value.elapsed_s < 0 || value.elapsed_s > value.program.duration_s || value.total_elapsed_s !== 59 + value.elapsed_s || value.receipt_verified) return value;
  const nextStop = value.program.stops_s.find(time => time > value.elapsed_s) ?? value.program.duration_s;
  const elapsed_s = Math.min(value.program.duration_s, nextStop, value.elapsed_s + Math.min(.1, dt));
  return { ...value, elapsed_s, total_elapsed_s: 59 + elapsed_s, status: elapsed_s === value.program.duration_s ? 'verifying' : 'running', receipt_verified: false };
}
export function confirmCastStrandG08(state: CastStrandState, actual: CastStrandG08Observation | null): CastStrandState {
  const value = state.g08_receiver;
  if (state.installation_profile === 'original-guide-only') return confirmCastStrandG08Prefix(state, actual);
  if (!castStrandG08PriorComplete(state) || value.status !== 'verifying' || !value.program || value.duration_s !== value.program.duration_s
    || value.elapsed_s !== value.program.duration_s || value.total_elapsed_s !== 59 + value.elapsed_s || !castStrandG08ObservationMatches(state, actual)) return state;
  const receipt = actual.receipt, gate = actual.preflight;
  if (!actual.receipt_verified || !castStrandG08MountMatches(state, actual) || !priorGuideReceiptMatches(state, actual) || actual.load_semantics !== 'receiver-only' || !actual.guide_clearance?.verified
    || !Number.isFinite(actual.guide_clearance.min_gap_m) || !(actual.guide_clearance.min_gap_m! > 0) || !actual.native_load_path_clear
    || !gate.contact_verified || !gate.support_verified || !gate.isolation_verified || !receipt || !sameIdentity(state, receipt)
    || receipt.program_revision !== value.program.revision || receipt.program_sha256 !== value.program.digest_sha256 || receipt.physical_sha256 !== value.program.physical_sha256 || receipt.elapsed_s !== value.elapsed_s || receipt.total_elapsed_s !== value.total_elapsed_s) return state;
  return { ...state, g08_receiver: { ...value, status: 'finished', receipt_verified: true } };
}

export function validCastStrandG08Fit(fit: CastStrandG08Fit | null | undefined): fit is CastStrandG08Fit {
  if (!fit || fit.points_m.length < 2 || !fit.points_m.every(point => point.length === 3 && point.every(Number.isFinite))
    || !fit.eye_offset_m.every(Number.isFinite) || !(fit.up ?? [0, 1, 0]).every(Number.isFinite)) return false;
  const [x, y, z] = fit.eye_offset_m, [u, v, w] = fit.up ?? [0, 1, 0];
  return Math.hypot(x, y, z) > 0 && Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) > 0;
}

// Keep mesh arrays and full solver evidence out of React publication.
export function snapshotCastStrandG08Observation(actual: (Omit<CastStrandG08Observation, 'mount_support'> & { readonly mount_support?: unknown }) | null): CastStrandG08Observation | null {
  if (!actual) return null;
  return {
    binding_key: actual.binding_key, epoch: actual.epoch, source_sample_uuid: actual.source_sample_uuid,
    source_receiver_uuid: actual.source_receiver_uuid, source_geometry_uuid: actual.source_geometry_uuid,
    installation_profile: actual.installation_profile, selected_capability: actual.selected_capability, new_hardware_installed: actual.new_hardware_installed,
    prefix_qualified: actual.prefix_qualified, prefix_receipt: readCastStrandG08PrefixReceipt(actual.prefix_receipt), full_receiver_transfer_receipt: actual.full_receiver_transfer_receipt,
    mount_support: readCastStrandG08MountSupport(actual.mount_support), program: actual.program, elapsed_s: actual.elapsed_s, physical_support_verified: actual.physical_support_verified, native_support: actual.native_support, phase: actual.phase, phase_label: actual.phase_label,
    load_semantics: actual.load_semantics, load_family: actual.load_family, guide_clearance: actual.guide_clearance,
    native_load_path_clear: actual.native_load_path_clear,
    preflight: { contact_verified: actual.preflight.contact_verified, support_verified: actual.preflight.support_verified, isolation_verified: actual.preflight.isolation_verified },
    prior_guide_receipt: actual.prior_guide_receipt, receipt_verified: actual.receipt_verified, receipt: actual.receipt ? {
      binding_key: actual.receipt.binding_key, epoch: actual.receipt.epoch, source_sample_uuid: actual.receipt.source_sample_uuid,
      source_receiver_uuid: actual.receipt.source_receiver_uuid, source_geometry_uuid: actual.receipt.source_geometry_uuid,
      program_revision: actual.receipt.program_revision, program_sha256: actual.receipt.program_sha256, physical_sha256: actual.receipt.physical_sha256,
      elapsed_s: actual.receipt.elapsed_s, total_elapsed_s: actual.receipt.total_elapsed_s,
    } : null,
    current_owner: actual.current_owner, reactions: { ...actual.reactions }, camera_fit: actual.camera_fit,
  };
}

export function castStrandG08ObservationKey(actual: CastStrandG08Observation | null): string {
  if (!actual) return '';
  const fitKey = (fit: CastStrandG08Fit | null) => fit ? [fit.eye_offset_m.join(','), fit.up?.join(',') ?? '', ...fit.points_m.map(point => point.join(','))].join(';') : '';
  const prefixReceipt = readCastStrandG08PrefixReceipt(actual.prefix_receipt);
  const gate = actual.preflight, prior = actual.prior_guide_receipt, reaction = actual.reactions, receipt = actual.receipt;
  return [actual.binding_key, actual.epoch, actual.source_sample_uuid, actual.source_receiver_uuid, actual.source_geometry_uuid,
    actual.program.revision, actual.program.digest_sha256, actual.program.physical_sha256, actual.program.duration_s, actual.program.stops_s.join(','), actual.elapsed_s, actual.installation_profile, actual.selected_capability, actual.new_hardware_installed, actual.prefix_qualified, prefixReceipt?.kind, prefixReceipt?.program_sha256, prefixReceipt?.elapsed_s, prefixReceipt?.total_elapsed_s, ...['native-y', 'g08-return-1', 'native-xy', 'g08-return-2'].map(key => { const row = prefixReceipt?.dwell_receipts[key]; return row ? [row.held_s, row.mesh_uuid, row.geometry_uuid, row.roll_name].join(':') : ''; }), mountDisplayKey(actual.mount_support), actual.physical_support_verified, actual.native_support?.contact_roll_names.join(','),
    actual.native_support?.simultaneous_distinct_native_contacts, actual.native_support?.feasible, actual.native_support?.upward_fraction_range?.join(','), actual.native_support?.upward_witness_fraction, actual.phase, actual.phase_label,
    gate.contact_verified, gate.support_verified, gate.isolation_verified,
    prior?.binding_key, prior?.epoch, prior?.source_sample_uuid, prior?.source_receiver_uuid, prior?.source_geometry_uuid,
    prior?.elapsed_s, prior?.duration_s, prior?.total_elapsed_s, prior?.receipt_verified,
    actual.receipt_verified, receipt?.binding_key, receipt?.epoch, receipt?.source_sample_uuid, receipt?.source_receiver_uuid, receipt?.source_geometry_uuid,
    receipt?.program_revision, receipt?.program_sha256, receipt?.physical_sha256, receipt?.elapsed_s, receipt?.total_elapsed_s, actual.current_owner,
    reaction.additional_native_roll_contact, reaction.native_upward_weight_fraction, reaction.native_horizontal_reaction_per_unit_weight,
    reaction.old_guide_weight_fraction, reaction.new_receiver_weight_fraction, actual.load_semantics,
    actual.load_family?.old_guide_fraction_range.join(','), actual.load_family?.new_receiver_fraction_range.join(','), actual.load_family?.witness_parameter,
    actual.guide_clearance?.verified, actual.guide_clearance?.min_gap_m, actual.native_load_path_clear,
    fitKey(actual.camera_fit.mounted), fitKey(actual.camera_fit.close)].join('|');
}

// Caption-only compact bridge. It never copies contact matrices, body arrays or solver output.
export function retainCastStrandG08Display(state: CastStrandState, actual: CastStrandG08Observation | null): CastStrandState {
  const applied = actual && Number.isFinite(actual.elapsed_s) && actual.elapsed_s >= 0 && actual.elapsed_s <= actual.program.duration_s && actual.elapsed_s <= state.g08_receiver.elapsed_s
    ? { ...state, g08_receiver: { ...state.g08_receiver, elapsed_s: actual.elapsed_s } } : null;
  const valid = state.g08_receiver.status !== 'idle' && actual?.physical_support_verified === true && applied && castStrandG08ReadyObservation(applied, actual) && castStrandG08SupportMatches(applied, actual);
  const display = valid ? actual : null;
  if (state.g08_display === display || castStrandG08ObservationKey(state.g08_display ?? null) === castStrandG08ObservationKey(display)) return state;
  return { ...state, g08_display: display };
}
export function compactCastStrandG08Display(actual: CastStrandG08Observation): CastStrandG08Observation {
  return { ...snapshotCastStrandG08Observation(actual)!, camera_fit: { mounted: null, close: null } };
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const present = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
const triple = (value: unknown): value is readonly [number, number, number] => Array.isArray(value) && value.length === 3 && value.every(item => typeof item === 'number' && Number.isFinite(item));
export function readCastStrandG08MountSupport(value: unknown): CastStrandG08MountSupport | null {
  if (!record(value) || value.kind !== 'native-cast-frame-v5' || !['admitted', 'qualified', 'source_preserved', 'mount_preserved', 'geometry_verified', 'source_native_verified', 'positive_backing_verified', 'old_guide_path_verified', 'new_carrier_path_verified', 'gravity_verified', 'wrench_verified', 'rigid_model_verified'].every(key => typeof value[key] === 'boolean')
    || !present(value.program_revision) || !digest(value.program_digest_sha256) || !present(value.source_root_uuid) || !digest(value.physical_sha256) || !digest(value.source_sha256) || !digest(value.package_sha256)
    || typeof value.installation_epoch !== 'number' || !Number.isSafeInteger(value.installation_epoch) || value.installation_epoch < 0
    || !Array.isArray(value.anchors) || value.anchors.length === 0 || value.anchors.length > 64) return null;
  const anchors: CastStrandG08MountSupport['anchors'][number][] = [];
  for (const row of value.anchors) {
    if (!record(row) || !present(row.source_semantic) || row.source_role !== 'structural-boss' && row.source_role !== 'bearing-housing' && row.source_role !== 'pressure-body' && row.source_role !== 'upper-frame' || !present(row.source_mesh_uuid) || !present(row.source_geometry_uuid) || !present(row.source_parent_uuid)
      || !present(row.fixture_mesh_uuid) || row.recipient !== 'receiver-frame' && row.recipient !== 'old-guide-frame'
      || row.source_instance_index !== null && (typeof row.source_instance_index !== 'number' || !Number.isSafeInteger(row.source_instance_index) || row.source_instance_index < 0)
      || !triple(row.force_N) || !triple(row.moment_Nm) || !triple(row.reference_m) || typeof row.verified !== 'boolean') return null;
    anchors.push({ source_semantic: row.source_semantic, source_role: row.source_role, source_mesh_uuid: row.source_mesh_uuid, source_geometry_uuid: row.source_geometry_uuid,
      source_parent_uuid: row.source_parent_uuid, source_instance_index: row.source_instance_index, fixture_mesh_uuid: row.fixture_mesh_uuid, recipient: row.recipient,
      force_N: [row.force_N[0], row.force_N[1], row.force_N[2]], moment_Nm: [row.moment_Nm[0], row.moment_Nm[1], row.moment_Nm[2]], reference_m: [row.reference_m[0], row.reference_m[1], row.reference_m[2]], verified: row.verified });
  }
  const ids = anchors.map(row => [row.source_semantic, row.source_mesh_uuid, row.source_geometry_uuid, row.fixture_mesh_uuid, row.recipient].join(':'));
  if (new Set(ids).size !== ids.length) return null;
  return { kind: value.kind, admitted: value.admitted === true, qualified: value.qualified === true, source_preserved: value.source_preserved === true,
    mount_preserved: value.mount_preserved === true, geometry_verified: value.geometry_verified === true, source_native_verified: value.source_native_verified === true,
    positive_backing_verified: value.positive_backing_verified === true, old_guide_path_verified: value.old_guide_path_verified === true, new_carrier_path_verified: value.new_carrier_path_verified === true,
    gravity_verified: value.gravity_verified === true, wrench_verified: value.wrench_verified === true, rigid_model_verified: value.rigid_model_verified === true,
    program_digest_sha256: value.program_digest_sha256, program_revision: value.program_revision, physical_sha256: value.physical_sha256,
    source_root_uuid: value.source_root_uuid, source_sha256: value.source_sha256, package_sha256: value.package_sha256, installation_epoch: value.installation_epoch, anchors };
}
export function castStrandG08MountIdentity(mount: CastStrandG08MountSupport): string {
  return [mount.kind, mount.program_revision, mount.program_digest_sha256, mount.physical_sha256, mount.source_root_uuid, mount.source_sha256, mount.package_sha256, mount.installation_epoch,
    ...mount.anchors.map(row => [row.source_semantic, row.source_role, row.source_mesh_uuid, row.source_geometry_uuid, row.source_parent_uuid, row.source_instance_index, row.fixture_mesh_uuid, row.recipient].join(':')).sort()].join('|');
}
export function castStrandG08QualifiedMount(state: CastStrandState, actual: CastStrandG08Observation | null): boolean {
  const mount = readCastStrandG08MountSupport(actual?.mount_support);
  return Boolean(actual && mount && sameIdentity(state, actual) && mount.kind === 'native-cast-frame-v5' && mount.admitted && mount.qualified && mount.source_preserved && mount.mount_preserved
    && mount.program_revision === actual.program.revision && mount.program_digest_sha256 === actual.program.digest_sha256 && mount.physical_sha256 === actual.program.physical_sha256
    && mount.geometry_verified && mount.source_native_verified && mount.positive_backing_verified && mount.old_guide_path_verified && mount.new_carrier_path_verified
    && mount.gravity_verified && mount.wrench_verified && mount.rigid_model_verified
    && mount.anchors.some(row => row.recipient === 'receiver-frame') && mount.anchors.some(row => row.recipient === 'old-guide-frame') && mount.anchors.every(row => row.verified));
}
export function castStrandG08MountMatches(state: CastStrandState, actual: CastStrandG08Observation | null): boolean {
  const mount = readCastStrandG08MountSupport(actual?.mount_support);
  return Boolean(actual && actual.physical_support_verified === true && state.g08_receiver.program && sameProgram(state.g08_receiver.program, actual.program)
    && Number.isFinite(actual.elapsed_s) && actual.elapsed_s >= 0 && actual.elapsed_s <= state.g08_receiver.elapsed_s
    && castStrandG08QualifiedMount(state, actual) && state.g08_receiver.mount_identity && mount && state.g08_receiver.mount_identity === castStrandG08MountIdentity(mount));
}
function mountDisplayKey(value: unknown): string {
  const mount = readCastStrandG08MountSupport(value);
  return mount ? [castStrandG08MountIdentity(mount), mount.admitted, mount.qualified, mount.source_preserved, mount.mount_preserved, mount.geometry_verified, mount.source_native_verified, mount.positive_backing_verified, mount.old_guide_path_verified, mount.new_carrier_path_verified, mount.gravity_verified, mount.wrench_verified, mount.rigid_model_verified,
    ...mount.anchors.map(row => [row.verified, ...row.force_N, ...row.moment_Nm, ...row.reference_m].join(','))].join(';') : '';
}

export function invalidateCastStrandG08Support(state: CastStrandState): CastStrandState {
  if (state.g08_receiver.status === 'idle') return state.g08_display == null ? state : { ...state, g08_display: null };
  return { ...state, g08_receiver: { ...state.g08_receiver, status: 'paused', receipt_verified: false, prefix_receipt_verified: false }, g08_display: null };
}

export function castStrandG08PrefixObservationMatches(state: CastStrandState, actual: CastStrandG08Observation | null): actual is CastStrandG08Observation {
  return Boolean(actual && state.installation_profile === 'original-guide-only' && actual.installation_profile === 'original-guide-only'
    && actual.selected_capability === 'original-guide-native-roundtrips-only' && actual.new_hardware_installed === false && actual.prefix_qualified === true
    && actual.program.revision === CAST_STRAND_G08_PREFIX_REVISION && actual.program.digest_sha256 === CAST_STRAND_G08_PREFIX_DIGEST && actual.program.duration_s === 40
    && actual.physical_support_verified === true && actual.current_owner === 'local_receiver_guide' && actual.reactions.old_guide_weight_fraction === 1 && actual.reactions.new_receiver_weight_fraction === 0
    && actual.receipt === null && actual.receipt_verified === false && actual.full_receiver_transfer_receipt === null && castStrandG08ReadyObservation(state, actual));
}
export function castStrandG08PrefixSelected(state: CastStrandState): boolean {
  return state.installation_profile === 'original-guide-only' && state.g08_receiver.selected_capability === 'original-guide-native-roundtrips-only'
    && state.g08_receiver.program?.revision === CAST_STRAND_G08_PREFIX_REVISION && state.g08_receiver.program.digest_sha256 === CAST_STRAND_G08_PREFIX_DIGEST;
}
export function castStrandG08SupportMatches(state: CastStrandState, actual: CastStrandG08Observation | null): boolean {
  return state.installation_profile === 'original-guide-only' ? castStrandG08PrefixObservationMatches(state, actual) : castStrandG08MountMatches(state, actual);
}
function confirmCastStrandG08Prefix(state: CastStrandState, actual: CastStrandG08Observation | null): CastStrandState {
  if (!castStrandG08PrefixSelected(state) || state.g08_receiver.status !== 'verifying' || !castStrandG08PrefixObservationMatches(state, actual)
    || state.g08_receiver.elapsed_s !== 40 || state.g08_receiver.total_elapsed_s !== 99) return state;
  const receipt = readCastStrandG08PrefixReceipt(actual.prefix_receipt);
  if (!receipt || receipt.kind !== 'native-roundtrips-held' || !sameIdentity(state, receipt) || receipt.program_revision !== actual.program.revision
    || receipt.program_sha256 !== actual.program.digest_sha256 || receipt.elapsed_s !== 40 || receipt.total_elapsed_s !== 99
    || !['native-y', 'g08-return-1', 'native-xy', 'g08-return-2'].every(key => { const row = receipt.dwell_receipts[key]; return row && Number.isFinite(row.held_s) && row.held_s >= 2 - 1e-7 && row.mesh_uuid && row.geometry_uuid && row.roll_name; })) return state;
  return { ...state, g08_receiver: { ...state.g08_receiver, status: 'held', receipt_verified: false, prefix_receipt_verified: true } };
}

export function readCastStrandG08PrefixReceipt(value: unknown): CastStrandG08PrefixReceipt | null {
  if (!record(value) || value.kind !== 'native-roundtrips-held' || !present(value.binding_key) || typeof value.epoch !== 'number' || !Number.isSafeInteger(value.epoch)
    || !present(value.source_sample_uuid) || !present(value.source_receiver_uuid) || !present(value.source_geometry_uuid) || !present(value.program_revision)
    || !digest(value.program_sha256) || typeof value.elapsed_s !== 'number' || !Number.isFinite(value.elapsed_s) || typeof value.total_elapsed_s !== 'number' || !Number.isFinite(value.total_elapsed_s)
    || !record(value.dwell_receipts)) return null;
  const dwell_receipts: Record<string, CastStrandG08PrefixReceipt['dwell_receipts'][string]> = {};
  for (const key of ['native-y', 'g08-return-1', 'native-xy', 'g08-return-2']) {
    const row = value.dwell_receipts[key];
    if (!record(row) || typeof row.held_s !== 'number' || !Number.isFinite(row.held_s) || row.held_s < 0 || !present(row.mesh_uuid) || !present(row.geometry_uuid) || !present(row.roll_name)) return null;
    dwell_receipts[key] = { held_s: row.held_s, mesh_uuid: row.mesh_uuid, geometry_uuid: row.geometry_uuid, roll_name: row.roll_name };
  }
  return { kind: value.kind, binding_key: value.binding_key, epoch: value.epoch, source_sample_uuid: value.source_sample_uuid, source_receiver_uuid: value.source_receiver_uuid,
    source_geometry_uuid: value.source_geometry_uuid, program_revision: value.program_revision, program_sha256: value.program_sha256, elapsed_s: value.elapsed_s, total_elapsed_s: value.total_elapsed_s, dwell_receipts };
}
