import { z } from 'zod';
import { chargeEquipmentSchema, chargeIntake } from './routeCharge';
import { chargeTransferLegs } from './chargeTransferSelection';
import { assertTransferArtifact, TransferSourceError } from './chargeTransferSource';
import type { TransferArtifactText } from './chargeTransferSource';
import { sampleTransfer, transferMotionSchema } from './chargeTransferMotion';
import type { TransferMotion } from './chargeTransferMotion';
import type { RouteTopology } from './routeTopology';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const bounds = z.object({ min: point, max: point });
const partPose = z.object({ id: z.string(), position_m: point, size_m: point.refine(size => size.every(v => v > 0)), yaw_rad: z.number().finite() });
const phase = z.object({ id: z.string(), kind: z.enum(['driven_feed', 'carrier_slide', 'powered_lift', 'split_release', 'gravity']), interpolation: z.enum(['linear', 'gravity']), support_mode: z.enum(['full_footprint', 'com_bracket', 'gravity']), open_only: z.boolean(), duration_s: z.number().finite().positive(), contact_ids: z.array(z.string()), frames: z.tuple([z.object({ at_s: z.number().finite().nonnegative(), sample_position_m: point, parts: z.array(partPose) }), z.object({ at_s: z.number().finite().nonnegative(), sample_position_m: point, parts: z.array(partPose) })]) });
const schema = z.object({
  schema_version: z.literal(1), revision: z.literal('task7-charge-bypass-v1'), units: z.literal('m'), up_axis: z.literal('Y'), status: z.literal('CONDITIONAL_PROJECT_DESIGN'),
  path_admitted: z.literal(false), physical_admitted: z.literal(false), world_publications: z.literal(0), wll_kg: z.null(), throughput_kg_s: z.null(), material_admission: z.literal('PENDING'),
  sources: z.array(z.object({ path: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })), baseline_sha256: z.string(), world_sha256: z.string(),
  historical_sources: z.array(z.object({ source_path: z.string(), resolved_path: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })).length(5),
  source_connection_ids: z.array(z.string()).length(13), occurrences: z.array(z.object({ id: z.string(), product_id: z.string(), branch_id: z.string(), source_connection_id: z.string(), from_stage_id: z.string(), to_stage_id: z.string() })).length(26),
  source_equipment: chargeEquipmentSchema.omit({ native_bounds_m: true }),
  sample: z.object({ size_m: point.refine(size => size.every(v => v > 0 && v <= .04)), mass_kg: z.null(), scope: z.literal('representative_design_granule') }),
  baseline: z.object({ status: z.literal('REJECTED') }).passthrough(),
  geometry: z.array(z.object({ id: z.string(), assembly_id: z.string(), role: z.string(), shape: z.literal('box'), position_m: point, size_m: point.refine(size => size.every(v => v > 0)), yaw_rad: z.number().finite(), origin: z.literal('new_project_design'), motion_group: z.string().nullable() })).min(1),
  mechanisms: z.array(z.object({ id: z.enum(['corner0', 'corner1', 'terminal']), kind: z.string(), qualification: z.literal('CONDITIONAL_PROJECT_DESIGN'), part_ids: z.array(z.string()), support_ids: z.array(z.string()), source_start_m: point, source_end_m: point, closed_wait_s: z.number().finite().nonnegative().nullable(), closed_wait_m: point.nullable(), phases: z.array(phase).min(1) })).length(3),
  apertures: z.array(z.object({ id: z.string(), source_hall_id: z.string(), wall_face: z.literal('north'), wall_thickness_m: z.number().finite().positive(), outer_bounds_m: bounds, clear_bounds_m: bounds, frame_ids: z.array(z.string()), structural_status: z.literal('PENDING') })),
  gate_scenarios: z.array(z.object({ id: z.enum(['closed', 'open']), source_time_s: z.number(), hold_source_pose: z.literal(true), stop_m: point, source_contact_node_id: z.string(), source_triangle_ids: z.array(z.number().int()) })).length(2),
  proof: z.object({ geometry_status: z.literal('VERIFIED_CONDITIONAL'), static_collisions: z.literal(0), sample_collisions: z.literal(0), support_failures: z.literal(0), phase_gaps: z.literal(0), structural_admission: z.literal('PENDING') }).passthrough(), limitations: z.array(z.string()),
});
export type ChargeTransferDesign = z.infer<typeof schema>;
export type ChargeTransferPart = ChargeTransferDesign['geometry'][number];
export type ChargeTransferMechanism = ChargeTransferDesign['mechanisms'][number];
export const transferSamePoint = (a: readonly number[], b: readonly number[]) => a.length === 3 && b.length === 3 && a.every((v, index) => Math.abs(v - (b[index] ?? Infinity)) < 1e-6);

export function parseChargeTransferDesign(artifact: TransferArtifactText, baseline: RouteTopology): ChargeTransferDesign {
  assertTransferArtifact(artifact);
  let raw: unknown;
  try { raw = JSON.parse(artifact.text); } catch { throw new TransferSourceError('invalid', 'JSON'); }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new TransferSourceError('invalid', parsed.error.issues[0]?.path.join('.') ?? 'schema');
  const design = parsed.data, intake = chargeIntake(baseline);
  if (!intake || artifact.baselineSha256 !== '3528d27d9c75ff50b9968b37f141d7d88ffc5963a7b7fdedeb5c03efdc0c65f6' || design.baseline_sha256 !== artifact.baselineSha256 || design.world_sha256 !== baseline.world_sha256) throw new TransferSourceError('stale', '기준 공장·월드');
  const actual = [...intake.source_connection_ids].sort(), designed = [...design.source_connection_ids].sort();
  if (actual.join('|') !== designed.join('|') || new Set(designed).size !== 13) throw new TransferSourceError('invalid', '원료 원본 13건');
  const equipment = chargeEquipmentSchema.omit({ native_bounds_m: true }).parse(intake.equipment);
  if (JSON.stringify(design.source_equipment) !== JSON.stringify(equipment) || !design.sources.some(row => row.path === equipment.source_glb_path && row.sha256 === equipment.source_glb_sha256) || !design.sources.some(row => row.path === 'shared/miniature-route-topology.json' && row.sha256 === artifact.baselineSha256)) throw new TransferSourceError('stale', 'CHARGE 원본 배치·형상');
  const rawSources = z.object({ sources: z.array(z.object({ path: z.string(), resolved_path: z.string(), sha256: z.string() })) }).parse(baseline.raw_corridor).sources;
  if (new Set(design.historical_sources.map(row => row.source_path)).size !== 5 || design.historical_sources.some(row => !rawSources.some(original => original.path === row.source_path && original.resolved_path === row.resolved_path && original.sha256 === row.sha256) || design.sources.some(current => current.path === row.source_path))) throw new TransferSourceError('stale', '기존 컨베이어 과거 원본 근거');
  const expected = baseline.routes.flatMap(route => {
    const legs = chargeTransferLegs(baseline, route), reference = legs.flatMap(leg => leg.source_ids).find(id => actual.includes(id));
    return legs.map(leg => ({ id: leg.id, product_id: route.product_id, branch_id: leg.branch_id, source_connection_id: reference, from_stage_id: leg.from_stage_id, to_stage_id: leg.to_stage_id }));
  });
  if (expected.length !== 26 || new Set(design.occurrences.map(row => row.id)).size !== 26 || expected.some(row => !design.occurrences.some(other => other.id === row.id && other.product_id === row.product_id && other.branch_id === row.branch_id && other.source_connection_id === row.source_connection_id && other.from_stage_id === row.from_stage_id && other.to_stage_id === row.to_stage_id))) throw new TransferSourceError('invalid', '제품·공정·해상 원본 분기');
  const partIds = new Set(design.geometry.map(part => part.id));
  if (partIds.size !== design.geometry.length || new Set(design.mechanisms.map(row => row.id)).size !== design.mechanisms.length) throw new TransferSourceError('invalid', '중복 기구');
  for (const mechanism of design.mechanisms) {
    if ([...mechanism.part_ids, ...mechanism.support_ids].some(id => !partIds.has(id))) throw new TransferSourceError('invalid', mechanism.id);
    const nearSource = (sample: readonly number[], surface: readonly number[]) => Math.hypot(...sample.map((v, i) => v - (surface[i] ?? Infinity))) <= .06;
    if (!nearSource(mechanism.phases[0]?.frames[0].sample_position_m ?? [], mechanism.source_start_m) || !nearSource(mechanism.phases.at(-1)?.frames[1].sample_position_m ?? [], mechanism.source_end_m)) throw new TransferSourceError('invalid', `${mechanism.id} 원본 끝점`);
    const firstParts = mechanism.phases[0]?.frames[0].parts ?? [];
    for (const part of design.geometry.filter(part => part.motion_group !== null && mechanism.part_ids.includes(part.id))) {
      const pose = firstParts.find(pose => pose.id === part.id);
      if (!pose || !transferSamePoint(part.position_m, pose.position_m) || !transferSamePoint(part.size_m, pose.size_m) || Math.abs(part.yaw_rad - pose.yaw_rad) > 1e-6) throw new TransferSourceError('invalid', `${part.id} 초기 배치 불일치`);
    }
    transferMechanismMotion(design, mechanism);
  }
  const closed = design.gate_scenarios.find(row => row.id === 'closed'), open = design.gate_scenarios.find(row => row.id === 'open');
  if (!closed || !open || closed.source_time_s !== 0 || open.source_time_s !== 1.5 || closed.source_contact_node_id !== 'metering_slide' || open.source_contact_node_id !== 'feed_chute') throw new TransferSourceError('invalid', '원본 게이트 정지 표본');
  for (const aperture of design.apertures) if (!baseline.areas.some(area => area.id === aperture.source_hall_id && area.kind === 'hall') || aperture.frame_ids.some(id => !partIds.has(id))) throw new TransferSourceError('invalid', '원본 홀 개구부');
  return design;
}

function pointTime(start: readonly number[], end: readonly number[], point: readonly number[]): number | null {
  const delta = end.map((v, i) => v - (start[i] ?? Infinity)), axis = delta.findIndex(v => Math.abs(v) > 1e-9);
  if (axis < 0) return transferSamePoint(start, point) ? 0 : null;
  const fraction = ((point[axis] ?? Infinity) - (start[axis] ?? Infinity)) / (delta[axis] ?? NaN);
  return fraction >= 0 && fraction <= 1 && transferSamePoint(start.map((v, i) => v + (delta[i] ?? Infinity) * fraction), point) ? fraction : null;
}

export function transferMechanismMotion(design: ChargeTransferDesign, mechanism: ChargeTransferMechanism): TransferMotion {
  const frames: TransferMotion['frames'] = [];
  const partIds = new Set(design.geometry.map(part => part.id));
  const closed = design.gate_scenarios.find(row => row.id === 'closed'), open = design.gate_scenarios.find(row => row.id === 'open');
  const gated = mechanism.id === 'terminal';
  let time = 0, stop: number | null = mechanism.closed_wait_s ?? null;
  for (const [index, item] of mechanism.phases.entries()) {
    const start = item.frames[0], end = item.frames[1];
    if (Math.abs(start.at_s - time) > 1e-6 || Math.abs(end.at_s - start.at_s - item.duration_s) > 1e-6 || (item.kind === 'gravity') !== (item.interpolation === 'gravity')) throw new TransferSourceError('invalid', item.id);
    const interpolation = item.interpolation;
    const label = `${index + 1}단계 · ${{ driven_feed: '구동 받침 위 투입', carrier_slide: '운반대 동행 이송', powered_lift: '동력 승강', split_release: '분할 바닥 개방', gravity: '원본 슈트로 낙하' }[item.kind]}`;
    const normalizeParts = (parts: typeof start.parts) => Object.fromEntries(parts.map(part => {
      if (!partIds.has(part.id) || !mechanism.part_ids.includes(part.id)) throw new TransferSourceError('invalid', `${item.id} 기구 자세`);
      return [part.id, { position_m: part.position_m, size_m: part.size_m, yaw_rad: part.yaw_rad }];
    }));
    const startParts = normalizeParts(start.parts), endParts = normalizeParts(end.parts), previous = frames.at(-1);
    const movingIds = design.geometry.filter(part => part.motion_group !== null && mechanism.part_ids.includes(part.id)).map(part => part.id).sort();
    if (start.parts.length !== movingIds.length || end.parts.length !== movingIds.length || Object.keys(startParts).sort().join('|') !== movingIds.join('|') || Object.keys(endParts).sort().join('|') !== movingIds.join('|')) throw new TransferSourceError('invalid', `${item.id} 이동 부품 누락`);
    if (previous && (!transferSamePoint(previous.sample_m, start.sample_position_m) || movingIds.some(id => {
      const a = previous.parts[id], b = startParts[id];
      return !a || !b || !transferSamePoint(a.position_m, b.position_m) || !transferSamePoint(a.size_m ?? [], b.size_m) || Math.abs(a.yaw_rad - b.yaw_rad) > 1e-6;
    }))) throw new TransferSourceError('invalid', `${item.id} 기구 단계 연속성`);
    if (previous) { previous.phase = label; previous.interpolation = interpolation; }
    else frames.push({ time_s: 0, sample_m: start.sample_position_m, phase: label, interpolation, parts: startParts });
    if (gated && closed && stop === null) {
      const fraction = pointTime(start.sample_position_m, end.sample_position_m, closed.stop_m);
      if (fraction !== null) stop = time + (interpolation === 'gravity' ? Math.sqrt(fraction) : fraction) * item.duration_s;
    }
    time += item.duration_s;
    frames.push({ time_s: time, sample_m: end.sample_position_m, phase: '기구 설계 표본 도착', interpolation: 'linear', parts: endParts });
  }
  if (gated && stop === null) throw new TransferSourceError('invalid', '닫힘 대기점이 설계 경로에 없습니다.');
  const normalized = transferMotionSchema.safeParse({ id: mechanism.id, sample_size_m: design.sample.size_m, closed_stop_s: gated ? stop : null, frames });
  if (!normalized.success) throw new TransferSourceError('invalid', `${mechanism.id} 표본 시간축`);
  const plan = normalized.data;
  if (gated && (!closed || !open || stop === null || !mechanism.closed_wait_m || !transferSamePoint(sampleTransfer(plan, stop).position_m, mechanism.closed_wait_m) || !transferSamePoint(mechanism.closed_wait_m, closed.stop_m) || !transferSamePoint(frames.at(-1)?.sample_m ?? [], open.stop_m) || mechanism.phases.some(item => item.open_only && item.frames[0].at_s < stop - 1e-6))) throw new TransferSourceError('invalid', '게이트 대기·열림 인계');
  return plan;
}
