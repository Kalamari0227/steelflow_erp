import { sampleTransfer, transferMotionSchema } from './chargeTransferMotion';
import type { TransferMotion } from './chargeTransferMotion';
import { TransferSourceError } from './chargeTransferSource';
import { transferSamePoint } from './chargeTransferDesign';
import type { OreLoaderPacket } from './oreLoaderSchema';
import type { OreLoaderPose, OreLoaderVisual } from './oreLoaderVisual';

const stages = { acquire: '기구 접근·표본 지지 확보', hoist: '표본과 지지 기구 승강', travel: '상부 로더 주행', lower: '첫 벨트 투입점 하강', release: '지지 기구 분리', fall: '첫 벨트로 낙하', belt_travel: '동일 표본의 벨트 하류 이동' } as const;
export function oreLoaderMotion(packet: OreLoaderPacket): { readonly motion: TransferMotion; readonly at: OreLoaderVisual['at']; readonly handoffTime: number } {
  const moving = packet.geometry.filter(part => part.motion_group !== null), movingIds = moving.map(part => part.id).sort().join('|');
  const acquire = packet.phases.filter(phase => phase.stage === 'acquire');
  const first = acquire[0]?.frames[0], engaged = acquire.at(-1)?.frames[1];
  const tines = packet.geometry.filter(part => part.role === 'fork_tine');
  const contactArea = (frame: NonNullable<typeof first>, id: string) => {
    const part = frame.parts.find(part => part.id === id);
    if (!part || Math.abs(part.position_m[1] + part.size_m[1] / 2 - frame.sample_position_m[1] + .01) > 1e-6) return 0;
    const overlap = (axis: 0 | 2) => Math.max(0, Math.min(part.position_m[axis] + part.size_m[axis] / 2, frame.sample_position_m[axis] + .01) - Math.max(part.position_m[axis] - part.size_m[axis] / 2, frame.sample_position_m[axis] - .01));
    return overlap(0) * overlap(2);
  };
  if (!first || !engaged || tines.length !== 2 || tines.some(part => contactArea(first, part.id) > 1e-12) || tines.some(part => contactArea(engaged, part.id) <= 1e-12) || !transferSamePoint(first.sample_position_m, engaged.sample_position_m)) throw new TransferSourceError('invalid', '원료 접촉에서 시작하는 실제 포크 접근·지지 전환 없음');
  const frames: TransferMotion['frames'] = [];
  let clock = 0, handoffTime = -1;
  for (const [index, phase] of packet.phases.entries()) {
    const [a, b] = phase.frames, previous = frames.at(-1);
    if (Math.abs(a.at_s - clock) > 1e-6 || Math.abs(b.at_s - a.at_s - phase.duration_s) > 1e-6 || (phase.kind === 'gravity') !== (phase.interpolation === 'gravity')) throw new TransferSourceError('invalid', `${phase.id} 시간·보간`);
    if (index && packet.phases[index - 1]?.ownership_after !== phase.ownership_before) throw new TransferSourceError('invalid', `${phase.id} 지지 인계`);
    for (const frame of [a, b]) if (frame.parts.length !== moving.length || frame.parts.map(part => part.id).sort().join('|') !== movingIds) throw new TransferSourceError('invalid', `${phase.id} 이동 기구 누락`);
    const normalized = (frame: typeof a) => Object.fromEntries(frame.parts.map(part => [part.id, { position_m: part.position_m, size_m: part.size_m, yaw_rad: part.yaw_rad }]));
    const start = normalized(a), end = normalized(b);
    if (previous && (!transferSamePoint(previous.sample_m, a.sample_position_m) || Object.keys(start).some(id => {
      const before = previous.parts[id], after = start[id];
      return !before || !after || !transferSamePoint(before.position_m, after.position_m) || !transferSamePoint(before.size_m ?? [], after.size_m);
    }))) throw new TransferSourceError('invalid', `${phase.id} 연속 인계`);
    if (!previous && moving.some(part => { const pose = start[part.id]; return !pose || !transferSamePoint(part.position_m, pose.position_m) || !transferSamePoint(part.size_m, pose.size_m); })) throw new TransferSourceError('invalid', '초기 로더 배치');
    const label = `${index + 1}단계 · ${stages[phase.stage]}`;
    if (previous) { previous.phase = label; previous.interpolation = phase.interpolation; }
    else frames.push({ time_s: 0, sample_m: a.sample_position_m, phase: label, interpolation: phase.interpolation, parts: start });
    clock = b.at_s;
    frames.push({ time_s: clock, sample_m: b.sample_position_m, phase: '첫 벨트 하류 도착', interpolation: 'linear', parts: end });
    if (phase.stage === 'fall') handoffTime = b.at_s;
  }
  const normalized = transferMotionSchema.safeParse({ id: packet.sample_id, sample_size_m: packet.sample.size_m, closed_stop_s: null, frames });
  if (!normalized.success || handoffTime < 0 || packet.phases[0]?.stage !== 'acquire' || packet.phases[0].ownership_before !== 'stockpile' || packet.phases.at(-1)?.stage !== 'belt_travel' || packet.phases.at(-1)?.ownership_after !== 'belt') throw new TransferSourceError('invalid', '집기·표본 경로');
  const motion = normalized.data;
  if (!transferSamePoint(sampleTransfer(motion, handoffTime).position_m, packet.receiver.handoff_m) || !transferSamePoint(frames.at(-1)?.sample_m ?? [], packet.receiver.downstream_m)) throw new TransferSourceError('invalid', '첫 벨트 인계·하류 도착');
  return { motion, handoffTime, at: timeS => {
    const sample = sampleTransfer(motion, timeS), parts: Record<string, OreLoaderPose> = {};
    for (const [id, pose] of Object.entries(sample.parts)) {
      if (!pose.size_m) throw new TransferSourceError('invalid', `${id} 실제 치수`);
      parts[id] = { position_m: pose.position_m, size_m: pose.size_m, quaternion_xyzw: [0, Math.sin(pose.yaw_rad / 2), 0, Math.cos(pose.yaw_rad / 2)] };
    }
    return { position_m: sample.position_m, quaternion_xyzw: [0, 0, 0, 1], parts };
  } };
}
