import { bfTransferHead, bfTransferMovingParts } from './bfTransferDesign';
import type { BFTransferMechanismPose, BFTransferPoint, BFTransferPrimitive } from './bfTransferDesign';

export const BF_TRANSFER_START_M: BFTransferPoint = [53.95, 1.5099999509563722, 10.11];
export const BF_TRANSFER_END_M: BFTransferPoint = [114.35, .6100000238418579, 10.11];
const parked: BFTransferMechanismPose = { carriage_x_m: 60.5, head_y_m: BF_TRANSFER_START_M[1] + .10, extension_m: .35, yaw_rad: 0, jaw_gap_m: .04 };
type Support = 'native_chute' | 'force_closed_grip' | 'gravity' | 'native_inner_floor';
type Stage = {
  id: string;
  duration_s: number;
  end: BFTransferMechanismPose;
  support: Support;
  gate_start_s: number;
  gate_end_s: number;
  charge_start_s: number;
  charge_end_s: number;
};
const stages: Stage[] = [];
let pose = parked, gate = 0, charge = 1.5;
function stage(id: string, duration_s: number, change: Partial<BFTransferMechanismPose>, support: Support, gateEnd = gate, chargeEnd = charge) {
  pose = { ...pose, ...change };
  stages.push({ id, duration_s, end: pose, support, gate_start_s: gate, gate_end_s: gateEnd, charge_start_s: charge, charge_end_s: chargeEnd });
  gate = gateEnd; charge = chargeEnd;
}
stage('source_approach', 6, { carriage_x_m: 58.75, extension_m: 4.8 }, 'native_chute');
stage('source_lower_to_pick', 2, { head_y_m: BF_TRANSFER_START_M[1] }, 'native_chute');
stage('force_close', 1, { jaw_gap_m: .02 }, 'native_chute');
const gripStart = stages.reduce((sum, item) => sum + item.duration_s, 0);
stage('clear_work_plate', 2, { head_y_m: BF_TRANSFER_START_M[1] + .10 }, 'force_closed_grip');
stage('source_withdraw', 6, { extension_m: .35 }, 'force_closed_grip');
stage('source_gate_return', 1.5, {}, 'force_closed_grip', 0, 3);
stage('outside_hopper_lift', 12, { head_y_m: 10.2 }, 'force_closed_grip');
stage('travel_to_slew_bay', 8, { carriage_x_m: 70 }, 'force_closed_grip');
stage('hoist_settle', 4, {}, 'force_closed_grip');
stage('travel_to_bf_wait', 22, { carriage_x_m: 119.15 }, 'force_closed_grip');
export const BF_TRANSFER_CLOSED_STOP_S = stages.reduce((sum, item) => sum + item.duration_s, 0);
stage('native_gate_open', 1.5, {}, 'force_closed_grip', 1.5);
stage('lower_below_raised_seal', 2, { head_y_m: 9.58 }, 'force_closed_grip');
stage('side_insert', 2, { extension_m: 4.8 }, 'force_closed_grip');
const releaseStart = stages.reduce((sum, item) => sum + item.duration_s, 0);
const fallDuration = Math.sqrt(2 * (9.58 - BF_TRANSFER_END_M[1]) / 9.81);
stage('release', .5, { jaw_gap_m: .04 }, 'gravity');
stage('inside_furnace_fall', fallDuration - .5, {}, 'gravity');
stage('empty_head_withdraw', 2, { extension_m: .35 }, 'native_inner_floor');
stage('clear_seal_for_closing', 2, { head_y_m: 10.2 }, 'native_inner_floor');
stage('native_gate_close', 1.5, {}, 'native_inner_floor', 3);
stage('return_to_slew_bay', 22, { carriage_x_m: 70 }, 'native_inner_floor');
stage('return_settle', 4, {}, 'native_inner_floor');
stage('return_to_source', 8, { carriage_x_m: parked.carriage_x_m }, 'native_inner_floor');
stage('park_source_clear', 12, { head_y_m: parked.head_y_m }, 'native_inner_floor');

export type BFTransferPhase = {
  readonly id: string;
  readonly start_s: number;
  readonly end_s: number;
  readonly duration_s: number;
  readonly start_m: BFTransferPoint;
  readonly end_m: BFTransferPoint;
  readonly start_pose: BFTransferMechanismPose;
  readonly end_pose: BFTransferMechanismPose;
};
let clock = 0, previous = parked;
function materialPosition(time: number, current: BFTransferMechanismPose): BFTransferPoint {
  if (time <= gripStart) return BF_TRANSFER_START_M;
  if (time < releaseStart) return bfTransferHead(current);
  const elapsed = Math.min(fallDuration, Math.max(0, time - releaseStart));
  return [BF_TRANSFER_END_M[0], elapsed === fallDuration ? BF_TRANSFER_END_M[1] : 9.58 - 9.81 * elapsed * elapsed / 2, BF_TRANSFER_END_M[2]];
}
export const BF_TRANSFER_PHASES: readonly BFTransferPhase[] = stages.map(item => {
  const start = clock, startPose = previous;
  clock += item.duration_s; previous = item.end;
  return { id: item.id, start_s: start, end_s: clock, duration_s: item.duration_s, start_pose: startPose, end_pose: item.end, start_m: materialPosition(start, startPose), end_m: materialPosition(clock, item.end) };
});
export const BF_TRANSFER_DURATION_S = clock;
export type BFTransferSample = {
  readonly time_s: number;
  readonly phase: string;
  readonly position_m: BFTransferPoint;
  readonly rotation_xyz_rad: BFTransferPoint;
  readonly quaternion_xyzw: readonly [number, number, number, number];
  readonly parts: readonly BFTransferPrimitive[];
  readonly gate_clip_time_s: number;
  readonly charge_clip_time_s: number;
  readonly support: Support;
  readonly status: 'running' | 'gate_wait' | 'finished';
  readonly measures: {
    readonly gripper_gap_m: number;
    readonly sample_bottom_m: number;
    readonly furnace_floor_m: number;
    readonly release_elapsed_s: number;
    readonly velocity_y_m_s: number;
    readonly landed: boolean;
  };
};
const lerp = (a: number, b: number, f: number) => f === 0 ? a : f === 1 ? b : a + (b - a) * f;
export function sampleBFTransfer(timeS: number, gateMode: 'cycle' | 'closed' = 'cycle'): BFTransferSample {
  if (!Number.isFinite(timeS)) throw new RangeError('BF transfer time must be finite');
  const requested = Math.max(0, Math.min(BF_TRANSFER_DURATION_S, timeS));
  const time = gateMode === 'closed' ? Math.min(requested, BF_TRANSFER_CLOSED_STOP_S) : requested;
  const index = BF_TRANSFER_PHASES.findIndex((phase, index) => time < phase.end_s || index === BF_TRANSFER_PHASES.length - 1);
  const phase = BF_TRANSFER_PHASES[index]!, item = stages[index]!;
  const f = Math.max(0, Math.min(1, (time - phase.start_s) / phase.duration_s));
  const motionFraction = f * f * (3 - 2 * f);
  const a = phase.start_pose, b = phase.end_pose;
  const current: BFTransferMechanismPose = {
    carriage_x_m: lerp(a.carriage_x_m, b.carriage_x_m, motionFraction), head_y_m: lerp(a.head_y_m, b.head_y_m, motionFraction),
    extension_m: lerp(a.extension_m, b.extension_m, motionFraction), yaw_rad: lerp(a.yaw_rad, b.yaw_rad, motionFraction), jaw_gap_m: lerp(a.jaw_gap_m, b.jaw_gap_m, motionFraction),
  };
  const position = materialPosition(time, current), landed = time >= releaseStart + fallDuration;
  const sampleYaw = current.yaw_rad;
  return {
    time_s: time, phase: phase.id, position_m: position, parts: bfTransferMovingParts(current),
    rotation_xyz_rad: [0, sampleYaw, 0], quaternion_xyzw: [0, Math.sin(sampleYaw / 2), 0, Math.cos(sampleYaw / 2)],
    gate_clip_time_s: lerp(item.gate_start_s, item.gate_end_s, f), charge_clip_time_s: lerp(item.charge_start_s, item.charge_end_s, f),
    support: landed ? 'native_inner_floor' : item.support,
    status: gateMode === 'closed' && requested >= BF_TRANSFER_CLOSED_STOP_S ? 'gate_wait' : time === BF_TRANSFER_DURATION_S ? 'finished' : 'running',
    measures: { gripper_gap_m: current.jaw_gap_m, sample_bottom_m: position[1] - .01, furnace_floor_m: BF_TRANSFER_END_M[1] - .01, release_elapsed_s: Math.max(0, time - releaseStart), velocity_y_m_s: time >= releaseStart && !landed ? -9.81 * (time - releaseStart) : item.support === 'force_closed_grip' ? (b.head_y_m - a.head_y_m) * 6 * f * (1 - f) / phase.duration_s : 0, landed },
  };
}
