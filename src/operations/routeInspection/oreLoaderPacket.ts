import { z } from 'zod';
import { assertOreLoaderArtifact, ORE_BASELINES } from './oreLoaderSource';
import type { OreLoaderArtifact } from './oreLoaderSource';
import { TransferSourceError } from './chargeTransferSource';
import { parseRouteTopology } from './routeTopology';
import { chargeTransferLegs } from './chargeTransferSelection';
import { transferSamePoint } from './chargeTransferDesign';
import { oreLoaderSchema, orePoint } from './oreLoaderSchema';
import type { OreLoaderPacket } from './oreLoaderSchema';
import { oreLoaderMotion } from './oreLoaderMotion';

export function parseOreLoaderPacket(artifact: OreLoaderArtifact): OreLoaderPacket {
  assertOreLoaderArtifact(artifact);
  let raw: unknown;
  try { raw = JSON.parse(artifact.text); } catch (reason: unknown) { if (reason instanceof SyntaxError) throw new TransferSourceError('invalid', '야적장 투입 JSON'); throw reason; }
  const decoded = oreLoaderSchema.safeParse(raw);
  if (!decoded.success) throw new TransferSourceError('invalid', `야적장 투입 ${decoded.error.issues[0]?.path.join('.') ?? 'schema'}`);
  const packet = decoded.data, baseline = parseRouteTopology(JSON.parse(artifact.baselineText));
  if (packet.baseline_sha256 !== ORE_BASELINES.topology || packet.charge_bypass_sha256 !== ORE_BASELINES.bypass || packet.world_sha256 !== baseline.world_sha256) throw new TransferSourceError('stale', '야적장 투입 기준 좌표');
  const expected = baseline.routes.flatMap(route => {
    const legs = chargeTransferLegs(baseline, route), reference = legs.flatMap(leg => leg.source_ids).find(id => id.startsWith('connection:'));
    return legs.map(leg => ({ id: leg.id, product_id: route.product_id, branch_id: leg.branch_id, source_connection_id: reference, from_stage_id: leg.from_stage_id, to_stage_id: leg.to_stage_id }));
  });
  const refs = [...new Set(expected.flatMap(row => row.source_connection_id ?? []))].sort();
  if (expected.length !== 26 || refs.length !== 13 || [...packet.source_connection_ids].sort().join('|') !== refs.join('|') || new Set(packet.occurrences.map(row => row.id)).size !== 26 || expected.some(row => !packet.occurrences.some(other => other.id === row.id && other.product_id === row.product_id && other.branch_id === row.branch_id && other.source_connection_id === row.source_connection_id && other.from_stage_id === row.from_stage_id && other.to_stage_id === row.to_stage_id))) throw new TransferSourceError('invalid', '실제 원료 13제품·26개 연결');
  if ([...packet.source.replaced_proxy_ids].sort().join('|') !== ['fp:ORE-SOURCE', 'fp:facility-ore-source'].sort().join('|')) throw new TransferSourceError('invalid', '원본 야적장 대체 범위');
  if (!transferSamePoint(packet.source.registration_translation_m, [387.5, 0, -290]) || !transferSamePoint(packet.source.original_work_m, [-305, .94, -100]) || !transferSamePoint(packet.source.miniature_work_m, [82.5, 2, -390])) throw new TransferSourceError('invalid', '기존 원료 더미 좌표 등록');
  const pile = packet.source.piles.find(row => row.id === packet.source.selected_pile_id);
  if (packet.source.fixed_boxes.filter(row => row.role === 'retaining_frame').length !== 5 || packet.source.fixed_boxes.filter(row => row.role === 'apron').length !== 1 || packet.source.fixed_boxes.filter(row => row.role === 'lane_marker').length !== 8) throw new TransferSourceError('invalid', '원본 야적장 프레임·포장면·표식');
  if (!pile || pile.material !== 'ORE' || [...packet.source.piles, ...packet.source.prepared_meshes].some(row => row.triangles.some(triangle => triangle.some(index => index >= row.vertices_m.length)))) throw new TransferSourceError('invalid', '원본 재료 표면 삼각형');
  const activeIds = [...packet.source.piles.filter(row => row.id !== pile.id), ...packet.source.prepared_meshes].map(row => row.id).sort();
  const preparation = packet.source.preparation;
  if (new Set(packet.source.active_material_mesh_ids).size !== 6 || [...packet.source.active_material_mesh_ids].sort().join('|') !== activeIds.join('|') || preparation.source_pile_id !== pile.id || packet.source.prepared_meshes.some(row => row.material !== 'ORE') || Math.abs(preparation.original_volume_m3 - preparation.retained_volume_m3 - preparation.removed_volume_m3) > 1e-6 || preparation.body_top_m >= preparation.ridge_top_m || preparation.ridge_top_m > pile.bounds_m.max[1] || Math.abs(preparation.ridge_top_m - packet.source.pickup_material_m[1]) > 1e-6 || packet.proof.initial_material_contact_m2 > .0004 + 1e-9) throw new TransferSourceError('invalid', '기존 더미와 신규 준비 재료의 분리·접촉');
  const ids = [...packet.source.piles, ...packet.source.prepared_meshes, ...packet.source.fixed_boxes, ...packet.geometry].map(row => row.id);
  if (new Set(ids).size !== ids.length) throw new TransferSourceError('invalid', '중복된 원본·로더 부품');
  const receiver = packet.receiver;
  const original = z.object({ runs: z.array(z.object({ edge_id: z.string(), deck_start_m: orePoint, deck_top_m: z.number() })), geometry: z.array(z.object({ id: z.string(), position_m: orePoint, size_m: orePoint })) }).parse(baseline.raw_corridor);
  const run = original.runs[0], deck = original.geometry.find(row => row.id === receiver.deck_id);
  if (!run || !deck || receiver.edge_id !== run.edge_id || receiver.deck_id !== 't7:raw:run:miniature:conveyor:0:out:deck' || !transferSamePoint(receiver.entry_m, run.deck_start_m) || !transferSamePoint(receiver.direction_m, [-1, 0, 0])) throw new TransferSourceError('invalid', '실제 첫 벨트 등록');
  const min = deck.position_m.map((v, i) => v - (deck.size_m[i] ?? Infinity) / 2), max = deck.position_m.map((v, i) => v + (deck.size_m[i] ?? Infinity) / 2);
  if (!transferSamePoint(receiver.deck_bounds_m.min, min) || !transferSamePoint(receiver.deck_bounds_m.max, max) || Math.abs(receiver.downstream_m[0] - receiver.handoff_m[0] + receiver.downstream_distance_m) > 1e-6) throw new TransferSourceError('invalid', '첫 벨트 실제 외곽·하류 거리');
  for (const point of [receiver.handoff_m, receiver.downstream_m]) if (Math.abs(point[1] - run.deck_top_m - .01) > 1e-6 || point[0] - .01 < (min[0] ?? Infinity) || point[0] + .01 > (max[0] ?? -Infinity) || point[2] - .01 < (min[2] ?? Infinity) || point[2] + .01 > (max[2] ?? -Infinity)) throw new TransferSourceError('invalid', '20mm 표본의 벨트 지지');
  const first = packet.phases[0]?.frames[0].sample_position_m;
  if (!first || !transferSamePoint(first, [packet.source.pickup_material_m[0], packet.source.pickup_material_m[1] + .01, packet.source.pickup_material_m[2]])) throw new TransferSourceError('invalid', '원본 표면 표본의 시작점');
  oreLoaderMotion(packet);
  return packet;
}
