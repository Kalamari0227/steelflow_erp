import { z } from 'zod';
import type { RouteEdge, RouteTopology } from './routeTopology';
import { chargeIntake } from './routeCharge';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const schema = z.object({
  runs: z.array(z.object({ id: z.string(), edge_id: z.string(), deck_start_m: point, deck_end_m: point, deck_length_m: z.number().positive(), deck_top_m: z.number() })),
  transitions: z.array(z.object({ id: z.string(), incoming_edge_id: z.string().nullable(), outgoing_edge_id: z.string().nullable(), incoming_deck_end_m: point.nullable(), outgoing_deck_start_m: point.nullable(), gap_distance_m: z.number().nullable(), reason: z.string(), status: z.literal('PENDING') })),
});
export type GeometryPath = { id: string; mode: string | null; edges: RouteEdge[] };
export function rawCorridor(data: RouteTopology) { return data.raw_corridor === undefined ? null : schema.parse(data.raw_corridor); }

class CanonicalRawPathError extends Error {
  constructor(readonly reference: string) { super(`원료 실제 3구간·인계 누락 계약 불일치: ${reference}`); }
}

export function validateCanonicalRawPaths(data: RouteTopology): void {
  if (!data.edges.some(edge => edge.geometry_basis === 'source_physical_deck')) return;
  const raw = rawCorridor(data), intake = chargeIntake(data);
  if (!raw || raw.runs.length !== 3 || !intake) throw new CanonicalRawPathError('원본 덱·CHARGE 증거');
  const samePoint = (actual: readonly number[] | undefined, expected: readonly number[]) => actual?.length === 3 && actual.every((v, i) => Math.abs(v - (expected[i] ?? Infinity)) < .000001);
  const canonical = raw.runs.map(run => {
    const edge = data.edges.find(edge => edge.id === `${run.id}:physical-deck:edge`);
    if (!edge || edge.geometry_basis !== 'source_physical_deck' || edge.source_edge_id !== run.edge_id || edge.points_m.length !== 2 || !samePoint(edge.points_m[0], run.deck_start_m) || !samePoint(edge.points_m[1], run.deck_end_m) || Math.abs(edge.length_m - run.deck_length_m) > .000001) throw new CanonicalRawPathError(run.id);
    return edge;
  });
  const sourceIds = new Set<string>();
  let applicable = 0;
  for (const route of data.routes) for (const leg of route.transitions) {
    const from = route.stages.find(stage => stage.id === leg.from_stage_id), to = route.stages.find(stage => stage.id === leg.to_stage_id);
    if (from?.equipment_id !== 'ORE-SOURCE' || to?.equipment_id !== 'CHARGE-A') continue;
    applicable++;
    for (const id of leg.source_ids) if (intake.source_connection_ids.includes(id)) sourceIds.add(id);
    if (leg.status !== 'gap' || leg.node_ids.length || leg.edge_ids.length || leg.legs.length !== canonical.length || !raw.transitions.every(transition => leg.gaps.some(gap => gap.reference === transition.id))) throw new CanonicalRawPathError(leg.id);
    for (const [index, edge] of canonical.entries()) {
      const part = leg.legs[index], run = raw.runs[index];
      if (!part || !run || part.id !== `${run.id}:physical-deck` || part.geometry_basis !== 'source_physical_deck' || part.source_edge_id !== run.edge_id || part.edge_ids.length !== 1 || part.edge_ids[0] !== edge.id || part.node_ids.length !== 2 || part.node_ids[0] !== edge.from_node_id || part.node_ids[1] !== edge.to_node_id || Math.abs(part.length_m - edge.length_m) > .000001) throw new CanonicalRawPathError(`${leg.id}:${index}`);
    }
  }
  if (applicable !== intake.source_connection_ids.length * 2 || sourceIds.size !== intake.source_connection_ids.length) throw new CanonicalRawPathError('13개 원본·26개 경로 가지');
}

export function inspectionGeometryPaths(data: RouteTopology, paths: readonly GeometryPath[]): GeometryPath[] {
  const raw = rawCorridor(data);
  if (!raw) return [...paths];
  const graph = new Map(data.edges.map(edge => [edge.id, edge]));
  return paths.flatMap(path => {
    const result: GeometryPath[] = [];
    let ordinary: RouteEdge[] = [];
    const flush = () => { if (ordinary.length) { result.push({ id: `${path.id}:topology:${result.length + 1}`, mode: path.mode, edges: ordinary }); ordinary = []; } };
    for (const edge of path.edges) {
      if (edge.geometry_basis === 'source_physical_deck') {
        flush();
        result.push({ id: path.id, mode: path.mode, edges: [{ ...edge, coordinate_space: 'physical_deck' }] });
        continue;
      }
      const run = raw.runs.find(row => {
        const source = graph.get(row.edge_id);
        return row.edge_id === edge.id || source && source.mode === edge.mode && source.from_node_id === edge.to_node_id && source.to_node_id === edge.from_node_id;
      });
      if (!run) { ordinary.push(edge); continue; }
      flush();
      const reverse = edge.id !== run.edge_id, id = `${run.id}:physical-deck${reverse ? ':reverse' : ''}`;
      result.push({ id, mode: edge.mode, edges: [{
        id, source_edge_id: edge.id, coordinate_space: 'physical_deck', mode: edge.mode,
        from_node_id: `${id}:start`, to_node_id: `${id}:end`,
        points_m: reverse ? [run.deck_end_m, run.deck_start_m] : [run.deck_start_m, run.deck_end_m], length_m: run.deck_length_m,
        geometry_status: edge.geometry_status, geometric_status: edge.geometric_status, obstruction_ids: edge.obstruction_ids,
      }] });
    }
    if (!result.length) return [path];
    flush();
    return result;
  });
}
