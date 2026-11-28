import { parseChargeTransferDesign, transferMechanismMotion, transferSamePoint } from './chargeTransferDesign';
import type { ChargeTransferDesign } from './chargeTransferDesign';
import { readTransferArtifact, TransferSourceError } from './chargeTransferSource';
import { sampleTransfer, transferDuration, transferMotionSchema } from './chargeTransferMotion';
import type { TransferMotion, TransferSample } from './chargeTransferMotion';
import { oreLoaderMotion } from './oreLoaderMotion';
import { parseOreLoaderPacket } from './oreLoaderPacket';
import { oreLoaderSchema } from './oreLoaderSchema';
import type { OreLoaderPacket } from './oreLoaderSchema';
import { assertOreLoaderArtifact, ORE_BASELINES, ORE_LOADER_SHA256 } from './oreLoaderSource';
import type { OreLoaderArtifact } from './oreLoaderSource';
import { rawCorridor } from './routeGeometry';
import { designPrimitives, parseRouteTopology } from './routeTopology';
import type { RouteTopology } from './routeTopology';

type Point = TransferMotion['sample_size_m'];
type Parts = TransferMotion['frames'][number]['parts'];
export type FullOreSectionId = 'source' | 'deck0' | 'corner0' | 'deck1' | 'corner1' | 'deck2' | 'terminal';
export type FullOreSection = {
  id: FullOreSectionId;
  start_s: number;
  end_s: number;
  motion: TransferMotion;
  deck_id?: string;
  edge_id?: string;
};
export type FullOreMotion = {
  motion: TransferMotion;
  sections: FullOreSection[];
  packet: OreLoaderPacket;
  design: ChargeTransferDesign;
  topology: RouteTopology;
  sourcePins: { loader: string; bypass: string; topology: string };
  sample_id: string;
  qualification: {
    path_admitted: false;
    physical_admitted: false;
    world_publications: 0;
    material_admission: 'PENDING';
    structural_admission: 'PENDING';
    wll_kg: null;
    throughput_kg_s: null;
  };
};
export type FullOreSample = TransferSample & { sample_id: string; section_id: FullOreSectionId; local_time_s: number };

const fail = (reference: string): never => { throw new TransferSourceError('invalid', `전체 원료 이송 ${reference}`); };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const cube = (size: readonly number[]) => size.length === 3 && size.every(value => value === .02);
const sameParts = (a: Parts, b: Parts) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([id, pose]) => {
  const other = b[id];
  return other && transferSamePoint(pose.position_m, other.position_m) && transferSamePoint(pose.size_m ?? [], other.size_m ?? []) && Math.abs(pose.yaw_rad - other.yaw_rad) < 1e-9;
});

function deckMotion(topology: RouteTopology, index: number, start: Point, end: Point): { motion: TransferMotion; deck_id: string; edge_id: string } {
  const raw = rawCorridor(topology), run = raw?.runs[index];
  if (!run) return fail('실제 덱 누락');
  const edge = topology.edges.find(edge => edge.id === `${run.id}:physical-deck:edge`);
  const deck = designPrimitives(topology).find(part => part.id === `${run.id}:deck`);
  if (!edge || edge.geometry_basis !== 'source_physical_deck' || edge.source_edge_id !== run.edge_id || edge.mode !== 'conveyor' || !deck || deck.role !== 'belt_deck' || deck.shape !== 'box') return fail(`${run.id} 실제 덱 출처`);
  const direction = run.deck_end_m.map((value, axis) => (value - (run.deck_start_m[axis] ?? Infinity)) / run.deck_length_m);
  const station = (point: Point) => point.reduce((sum, value, axis) => sum + (value - (run.deck_start_m[axis] ?? Infinity)) * (direction[axis] ?? Infinity), 0);
  for (const point of [start, end]) {
    const along = station(point);
    const projected = run.deck_start_m.map((value, axis) => value + (direction[axis] ?? Infinity) * along + (axis === 1 ? .01 : 0));
    const dx = point[0] - deck.position_m[0], dz = point[2] - deck.position_m[2];
    const cos = Math.cos(deck.yaw_rad), sin = Math.sin(deck.yaw_rad);
    const halfX = .01 * (Math.abs(cos) + Math.abs(sin));
    const localX = cos * dx - sin * dz, localZ = sin * dx + cos * dz;
    if (!transferSamePoint(point, projected) || Math.abs(point[1] - .01 - run.deck_top_m) > 1e-9 || Math.abs(deck.position_m[1] + deck.size_m[1] / 2 - run.deck_top_m) > 1e-9 || along < .01 - 1e-9 || along > run.deck_length_m - .01 + 1e-9 || Math.abs(localX) + halfX > deck.size_m[0] / 2 + 1e-9 || Math.abs(localZ) + halfX > deck.size_m[2] / 2 + 1e-9) return fail(`${run.id} 20mm 유한 덱 지지·높이`);
  }
  const distance = Math.hypot(...end.map((value, axis) => value - (start[axis] ?? Infinity)));
  if (!(station(end) > station(start)) || Math.abs(station(end) - station(start) - distance) > 1e-9) return fail(`${run.id} 유향 이동`);
  const motion = transferMotionSchema.parse({
    id: `deck${index}`, sample_size_m: [.02, .02, .02], closed_stop_s: null,
    frames: [
      { time_s: 0, sample_m: start, phase: `실제 덱 ${index + 1} 이동`, interpolation: 'linear', parts: {} },
      { time_s: distance / 5, sample_m: end, phase: `실제 덱 ${index + 1} 도착`, interpolation: 'linear', parts: {} },
    ],
  });
  return { motion, deck_id: deck.id, edge_id: edge.id };
}

function nativeSections(packet: OreLoaderPacket, design: ChargeTransferDesign, topology: RouteTopology): FullOreSection[] {
  oreLoaderSchema.parse(packet);
  if (!cube(design.sample.size_m) || packet.world_sha256 !== topology.world_sha256 || design.world_sha256 !== topology.world_sha256 || packet.baseline_sha256 !== ORE_BASELINES.topology || packet.charge_bypass_sha256 !== ORE_BASELINES.bypass || design.baseline_sha256 !== ORE_BASELINES.topology || design.proof.geometry_status !== 'VERIFIED_CONDITIONAL' || design.proof.phase_gaps !== 0 || design.proof.sample_collisions !== 0 || design.proof.support_failures !== 0 || design.proof.static_collisions !== 0 || design.proof.structural_admission !== 'PENDING' || design.path_admitted !== false || design.physical_admitted !== false || design.material_admission !== 'PENDING' || design.wll_kg !== null || design.throughput_kg_s !== null || design.world_publications !== 0) return fail('원본·20mm·조건부 검증');
  const source = oreLoaderMotion(packet).motion;
  const native = (id: 'corner0' | 'corner1' | 'terminal') => {
    const mechanism = design.mechanisms.find(mechanism => mechanism.id === id);
    if (!mechanism || mechanism.qualification !== 'CONDITIONAL_PROJECT_DESIGN') return fail(`${id} 기구`);
    return transferMechanismMotion(design, mechanism);
  };
  const corner0 = native('corner0'), corner1 = native('corner1'), terminal = native('terminal');
  const endpoint = (motion: TransferMotion, end = false): Point => {
    const frame = end ? motion.frames.at(-1) : motion.frames[0];
    if (!frame) return fail('표본 끝점');
    return frame.sample_m;
  };
  const specs: { id: FullOreSectionId; motion: TransferMotion; deck_id?: string; edge_id?: string }[] = [
    { id: 'source', motion: source },
    { id: 'deck0', ...deckMotion(topology, 0, endpoint(source, true), endpoint(corner0)) },
    { id: 'corner0', motion: corner0 },
    { id: 'deck1', ...deckMotion(topology, 1, endpoint(corner0, true), endpoint(corner1)) },
    { id: 'corner1', motion: corner1 },
    { id: 'deck2', ...deckMotion(topology, 2, endpoint(corner1, true), endpoint(terminal)) },
    { id: 'terminal', motion: terminal },
  ];
  let clock = 0;
  return specs.map(spec => {
    const start_s = clock;
    clock += transferDuration(spec.motion);
    return { ...spec, start_s, end_s: clock };
  });
}

function compose(sections: readonly FullOreSection[], sampleId: string): TransferMotion {
  const parked: Parts = {}, frames: TransferMotion['frames'] = [];
  let stop: number | null = null;
  for (const section of sections) {
    const first = section.motion.frames[0];
    if (!first) return fail(`${section.id} 초기 자세`);
    for (const [id, pose] of Object.entries(first.parts)) {
      if (parked[id]) return fail(`${id} 중복 기구`);
      parked[id] = pose;
    }
  }
  for (const section of sections) {
    if (section.motion.closed_stop_s !== null) {
      if (section.id !== 'terminal' || stop !== null) return fail('게이트 소유권');
      stop = section.start_s + section.motion.closed_stop_s;
    }
    for (const [index, frame] of section.motion.frames.entries()) {
      const parts = { ...parked, ...frame.parts };
      const next = { ...frame, time_s: section.start_s + frame.time_s, parts };
      const previous = frames.at(-1);
      if (index === 0 && previous) {
        if (previous.time_s !== next.time_s || !transferSamePoint(previous.sample_m, next.sample_m) || !sameParts(previous.parts, parts)) return fail(`${section.id} 표본·개별 기구 인계`);
        previous.phase = frame.phase;
        previous.interpolation = frame.interpolation;
      } else frames.push(next);
    }
    Object.assign(parked, section.motion.frames.at(-1)?.parts);
  }
  if (stop === null) return fail('닫힘 대기 누락');
  return transferMotionSchema.parse({ id: sampleId, sample_size_m: [.02, .02, .02], closed_stop_s: stop, frames });
}

export async function compileFullOreMotion(artifact: OreLoaderArtifact): Promise<FullOreMotion> {
  assertOreLoaderArtifact(artifact);
  const packet = parseOreLoaderPacket(artifact);
  const topology = parseRouteTopology(JSON.parse(artifact.baselineText));
  const transferArtifact = await readTransferArtifact(async () => artifact.bypassText, async () => artifact.baselineText);
  const design = parseChargeTransferDesign(transferArtifact, topology);
  const sections = nativeSections(packet, design, topology);
  const plan: FullOreMotion = {
    motion: compose(sections, packet.sample_id), sections, packet, design, topology,
    sourcePins: { loader: artifact.sha256, ...ORE_BASELINES }, sample_id: packet.sample_id,
    qualification: { path_admitted: false, physical_admitted: false, world_publications: 0, material_admission: 'PENDING', structural_admission: 'PENDING', wll_kg: null, throughput_kg_s: null },
  };
  validateFullOreMotion(plan);
  return plan;
}

export function validateFullOreMotion(plan: FullOreMotion): void {
  if (!same(plan.sourcePins, { loader: ORE_LOADER_SHA256, ...ORE_BASELINES }) || plan.sample_id !== plan.packet.sample_id || !cube(plan.motion.sample_size_m) || !same(plan.qualification, { path_admitted: false, physical_admitted: false, world_publications: 0, material_admission: 'PENDING', structural_admission: 'PENDING', wll_kg: null, throughput_kg_s: null })) return fail('출처·표본·미승인 계약');
  const sections = nativeSections(plan.packet, plan.design, plan.topology);
  const motion = compose(sections, plan.sample_id);
  if (!same(sections, plan.sections) || !same(motion, plan.motion)) return fail('원본 단계·시각·표본·개별 기구 자세');
}

export function sampleFullOreMotion(plan: FullOreMotion, timeS: number): FullOreSample {
  if (!Number.isFinite(timeS) || timeS < 0) throw new RangeError('전체 원료 표본 시각이 올바르지 않습니다.');
  const time = Math.min(timeS, transferDuration(plan.motion));
  const section = plan.sections.find(section => time < section.end_s) ?? plan.sections.at(-1);
  if (!section) return fail('구간 누락');
  return { ...sampleTransfer(plan.motion, time), sample_id: plan.sample_id, section_id: section.id, local_time_s: time - section.start_s };
}
