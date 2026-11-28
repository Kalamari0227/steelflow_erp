// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { inspectionSearch, parseInspectionSearch, traceTransition } from './routeTopology';
import { connectedMovement, edgeBlocked, parseRouteTopology, stageLabel, traceablePaths, transitionPaths } from './routeTopology';
import { createFactoryContext, disposeRouteGroup, edgePositions, footprintBox } from './routeScene';
import { factoryBounds, fitRouteCamera } from './routeScene';
import { designPrimitives } from './routeTopology';
import { boxCorners } from '../scene/miniatureCompositionMath';
import { nominalLoadSummary, RouteLoadDetail } from './RouteLoadDetail';
import { LadleCorridorDetail } from './LadleCorridorDetail';
import { ladleCorridor } from './routeLadle';
import { inspectionGeometryPaths, rawCorridor } from './routeGeometry';
import { prepareRouteTrace, sampleRouteTrace } from './routeTrace';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import registry from '../../../shared/coverage-registry.json';
import { Box3, InstancedMesh, Matrix4, Mesh, OrthographicCamera, Quaternion, Vector3 } from 'three';

const topologyJson: unknown = JSON.parse(readFileSync(process.env.STEELFLOW_ROUTE_TOPOLOGY_TEST_INPUT ?? resolve('shared/miniature-route-topology.json'), 'utf8'));

describe('route inspection never bridges an unresolved handoff', () => {
  const edge = { id: 'edge-a', from_node_id: 'a', to_node_id: 'b', mode: 'road', points_m: [[0, 2, 0], [0, 2, 8], [7, 2, 8]], length_m: 15 };
  const transition = { id: 'leg-a', from_stage_id: 'stage-a', to_stage_id: 'stage-b', source_ids: ['policy-a'], mode: 'road', from_port_id: 'port-a', to_port_id: 'port-b', status: 'connected' as const, node_ids: ['a', 'b'], edge_ids: ['edge-a'], length_m: 15, gaps: [] };
  it('preserves the actual bent edge rather than joining the endpoint ports', () => {
    expect(traceTransition(transition, new Map([[edge.id, edge]])).map(row => row.points_m)).toEqual([edge.points_m]);
  });
  it('draws no traversal for a gap, even if stale edge IDs are present', () => {
    expect(traceTransition({ ...transition, status: 'gap' }, new Map([[edge.id, edge]]))).toEqual([]);
  });
  it('rejects missing or reversed directed edges without returning partial geometry', () => {
    expect(() => traceTransition(transition, new Map())).toThrow('edge-a');
    expect(() => traceTransition(transition, new Map([[edge.id, { ...edge, from_node_id: 'b', to_node_id: 'a' }]]))).toThrow('leg-a');
  });
  it('retains leg order and the exact shared handoff point', () => {
    const edge2 = { ...edge, id: 'edge-b', from_node_id: 'b', to_node_id: 'c', points_m: [[7, 2, 8], [12, 2, 8]], length_m: 5 };
    expect(traceTransition({ ...transition, node_ids: ['a', 'b', 'c'], edge_ids: ['edge-a', 'edge-b'] }, new Map([[edge.id, edge], [edge2.id, edge2]]))).toEqual([edge, edge2]);
    expect(() => traceTransition({ ...transition, node_ids: ['a', 'b', 'c'], edge_ids: ['edge-a', 'edge-b'] }, new Map([[edge.id, edge], [edge2.id, { ...edge2, points_m: [[99, 2, 8], [12, 2, 8]] }]]))).toThrow('leg-a');
  });
});

describe('actual generated fullsite source', () => {
  const data = parseRouteTopology(topologyJson);
  const edges = new Map(data.edges.map(row => [row.id, row]));
  it('retains every source product and all 428 canonical process connections', () => {
    expect(data.routes.map(row => row.product_id).sort()).toEqual(registry.products.map(row => row.id).sort());
    const renderedIds = new Set(data.routes.flatMap(row => row.transitions.flatMap(leg => leg.source_ids)));
    expect(registry.observed_inventory.compiled_connections.filter(row => !renderedIds.has(row.id))).toEqual([]);
    expect(registry.observed_inventory.compiled_connections).toHaveLength(428);
    expect(data.world_publications).toBe(0);
  });
  it('names all selectable source stages in Korean while keeping exact equipment IDs separately', () => {
    expect(data.routes.flatMap(row => row.stages).filter(row => !/[가-힣]/.test(stageLabel(row))).map(row => row.equipment_id)).toEqual([]);
  });
  it('retains connected partial geometry and never draws across the missing work handoff', () => {
    const partial = data.routes.flatMap(row => row.transitions).find(row => row.status === 'gap' && row.legs.length > 0);
    expect(partial).toBeDefined();
    if (!partial) throw new Error('Actual source must retain unresolved work handoffs');
    expect(traceTransition(partial, edges)).toEqual([]);
    const paths = transitionPaths(partial, edges);
    expect(paths.length).toBe(partial.legs.length);
    for (const [index, path] of paths.entries()) {
      expect(path.edges.map(row => row.id)).toEqual(partial.legs[index]?.edge_ids);
      expect(edgePositions(path.edges)).toEqual(path.edges.flatMap(row => row.points_m.slice(1).flatMap((point, i) => [...(row.points_m[i] ?? []), ...point])));
    }
  });
  it('rejects changed endpoint coordinates instead of rendering a false attachment', () => {
    const tampered = structuredClone(data);
    const edge = tampered.edges[0];
    if (!edge?.points_m[0]) throw new Error('Missing actual edge');
    edge.points_m[0][0] = (edge.points_m[0][0] ?? 0) + 1;
    expect(() => parseRouteTopology(tampered)).toThrow('간선과 노드');
  });
  it('renders the source-oriented equipment footprint at unit scale', () => {
    const footprint = data.footprints.find(row => row.owner_id === 'BF-A');
    if (!footprint) throw new Error('Actual blast furnace footprint is required');
    const context = createFactoryContext(data);
    try {
      const mesh = context.children.find(row => row.userData.footprintId === footprint.id);
      expect(mesh).toBeInstanceOf(Mesh);
      if (!mesh) throw new Error('Source footprint was not instantiated');
      expect(mesh.position.toArray()).toEqual(footprint.position_m);
      expect(mesh.scale.toArray()).toEqual([1, 1, 1]);
      expect(new Box3().setFromObject(mesh).getSize(new Vector3()).toArray()).toEqual(footprintBox(footprint).getSize(new Vector3()).toArray());
    } finally { disposeRouteGroup(context); }
  });
  it('renders every supplied roller or conveyor support primitive with its true world transform', () => {
    const primitives = designPrimitives(data), context = createFactoryContext(data);
    try {
      const actual = new Map<string, Matrix4>();
      for (const mesh of context.children) if (mesh instanceof InstancedMesh) {
        const ids: unknown = mesh.userData.designPrimitiveIds;
        if (!Array.isArray(ids)) throw new Error('Instanced geometry requires exact source IDs');
        ids.forEach((id: string, index: number) => { const matrix = new Matrix4(); mesh.getMatrixAt(index, matrix); actual.set(id, matrix); });
      }
      expect([...actual.keys()].sort()).toEqual(primitives.map(row => row.id).sort());
      for (const part of primitives) {
        const position = new Vector3(), scale = new Vector3(), rotation = new Quaternion();
        actual.get(part.id)?.decompose(position, rotation, scale);
        part.position_m.forEach((value, axis) => expect(position.getComponent(axis)).toBeCloseTo(value, 3));
        scale.toArray().forEach(value => expect(value).toBeCloseTo(1, 6));
        expect(rotation.angleTo(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), part.yaw_rad))).toBeLessThan(.001);
      }
      expect(primitives.some(row => row.role === 'roller')).toBe(true);
      expect(primitives.some(row => row.role === 'leg')).toBe(true);
    } finally { disposeRouteGroup(context); }
  });
  it.each([390, 1440])('fits the real onsite factory bounds inside a %ipx viewport', width => {
    const bounds = factoryBounds(data), camera = new OrthographicCamera();
    fitRouteCamera(camera, bounds, width, 580, false);
    expect(boxCorners(bounds).every(point => { point.project(camera); return Math.abs(point.x) < .92 && Math.abs(point.y) < .92 && point.z > -1 && point.z < 1; })).toBe(true);
  });
  it('shows actual recipe net and separate fixture mass while leaving gross and reactions unknown', () => {
    const leg = data.routes.flatMap(row => row.transitions).find(row => row.source_ids.includes('connection:slab:005'));
    if (!leg) throw new Error('Actual slab source connection required');
    const text = renderToStaticMarkup(createElement(RouteLoadDetail, { data, leg }));
    expect(text).toContain('20,000 kg');
    expect(text).toContain('100,000 kg');
    expect(text).toContain('인양 총중량');
    expect(text).toContain('미확인');
    expect(text).toContain('별도 원본 시나리오 순하중');
    expect(text).toContain('받침 반력');
  });
  it('excludes zero-motion and partial diagnostic rows from the visible connected movement count', () => {
    const movement = data.routes.flatMap(row => row.transitions).find(row => connectedMovement(row, edges));
    if (!movement) throw new Error('Actual connected movement required');
    expect(connectedMovement({ ...movement, length_m: 0, edge_ids: [] }, edges)).toBe(false);
    expect(connectedMovement({ ...movement, kind: 'operation' }, edges)).toBe(false);
    expect(connectedMovement({ ...movement, status: 'gap' }, edges)).toBe(false);
    if (typeof data.summary.pending_operation_count === 'number') expect(data.routes.flatMap(row => row.transitions).filter(row => connectedMovement(row, edges))).toHaveLength(data.summary.connected_transition_count);
  });
  it('never includes an actual physically blocked global LADLE edge in a cursor path', () => {
    for (const row of data.routes.flatMap(route => route.transitions).filter(row => row.mode === 'ladle')) {
      const paths = transitionPaths(row, edges), blocked = new Set(paths.flatMap(path => path.edges.filter(edgeBlocked).map(edge => edge.id)));
      const trace = traceablePaths(paths).flatMap(path => path.edges);
      expect(trace.some(edge => blocked.has(edge.id))).toBe(false);
      expect(trace.every(edge => !edgeBlocked(edge))).toBe(true);
    }
  });
  it('traces each actual raw deck separately at12/14/12m and stops at its trimmed physical endpoint', () => {
    const raw = rawCorridor(data);
    if (!raw) return;
    const leg = data.routes.flatMap(route => route.transitions).find(row => raw.runs.every(run => row.legs.some(path => path.edge_ids.some(id => id === run.edge_id || edges.get(id)?.source_edge_id === run.edge_id))));
    if (!leg) throw new Error('Actual raw three-edge source path required');
    const paths = inspectionGeometryPaths(data, transitionPaths(leg, edges));
    expect(paths).toHaveLength(3);
    expect(paths.map(path => path.edges[0]?.length_m)).toEqual([281, 417, 252.5]);
    expect(paths.map(path => path.edges[0]?.points_m[0]?.[1])).toEqual([12, 14, 12]);
    for (const [index, path] of paths.entries()) {
      const prepared = prepareRouteTrace(path), run = raw.runs[index];
      expect(prepared.status).toBe('ready');
      if (prepared.status !== 'ready' || !run) throw new Error('Actual deck must be traceable separately');
      expect(sampleRouteTrace(prepared.trace, 0).position_m).toEqual(run.deck_start_m);
      expect(sampleRouteTrace(prepared.trace, prepared.trace.length_m + 1000).position_m).toEqual(run.deck_end_m);
      expect(path.edges[0]?.source_edge_id).toBe(run.edge_id);
    }
    expect(paths[0]?.edges.at(-1)?.points_m.at(-1)).not.toEqual(paths[1]?.edges[0]?.points_m[0]);
    expect(paths[1]?.edges.at(-1)?.points_m.at(-1)).not.toEqual(paths[2]?.edges[0]?.points_m[0]);
    if (data.edges.some(edge => edge.geometry_basis === 'source_physical_deck')) {
      const canonicalLegs = data.routes.flatMap(route => route.transitions).filter(row => row.legs.some(part => part.geometry_basis === 'source_physical_deck'));
      expect(canonicalLegs).toHaveLength(26);
      for (const row of canonicalLegs) {
        const original = transitionPaths(row, edges), actual = inspectionGeometryPaths(data, original);
        expect(actual.map(path => path.id)).toEqual(original.map(path => path.id));
        expect(actual.flatMap(path => path.edges.map(edge => edge.id))).toEqual(original.flatMap(path => path.edges.map(edge => edge.id)));
        expect(actual.map(path => path.edges[0]?.length_m)).toEqual([281, 417, 252.5]);
        expect(actual.map(path => path.edges[0]?.points_m[0]?.[1])).toEqual([12, 14, 12]);
      }
    }
    const route = data.routes.find(row => row.transitions.includes(leg));
    if (!route) throw new Error('Actual route required');
    const highlighted = inspectionGeometryPaths(data, route.transitions.flatMap(row => transitionPaths(row, edges))).flatMap(path => path.edges);
    for (const run of raw.runs) {
      expect(highlighted.some(edge => edge.id === run.edge_id)).toBe(false);
      expect(highlighted.find(edge => edge.source_edge_id === run.edge_id)?.points_m).toEqual([run.deck_start_m, run.deck_end_m]);
    }
  });
  it('renders available source aperture solids and keeps baseline wall failures separate', () => {
    const corridor = ladleCorridor(data);
    if (!corridor) return;
    const leg = data.routes.flatMap(row => row.transitions).find(row => row.source_ids.some(id => corridor.source_connection_ids.includes(id)));
    if (!leg) throw new Error('Ladle connection source missing');
    const text = renderToStaticMarkup(createElement(LadleCorridorDetail, { data, leg, onBlueprint: () => {}, onFocusRoute: () => {} }));
    expect(text).toContain('267.5 m');
    expect(text).toContain('운영 승인 대기');
    if (corridor.apertures.length) {
      expect(text).toContain('LF 출측 벽면 도면');
      expect(text).toContain('CAST 입측 벽면 도면');
      expect(text).toContain('이전 벽 차단 근거');
      for (const id of corridor.apertures[0]?.geometry_ids ?? []) expect(text).toContain(id);
      expect(corridor.baseline_clearance.filter(row => row.status === 'BLOCKED')).toHaveLength(2);
    }
  });
  it('retains nominal canonical-family lookup provenance without replacing literal forms or runtime admission', () => {
    const summary = nominalLoadSummary(data);
    expect(summary).not.toBeNull();
    if (!summary?.canonical) return;
    expect(summary).toEqual({ count: 412, literal: 269, canonical: 143, unrecorded: 0 });
    const leg = data.routes.flatMap(row => row.transitions).find(row => row.source_ids.includes('connection:slab:003'));
    if (!leg) throw new Error('Actual molten connection required');
    const text = renderToStaticMarkup(createElement(RouteLoadDetail, { data, leg }));
    expect(text).toContain('HOT_METAL');
    expect(text).toContain('LIQUID_IRON');
    expect(text).toContain('canonical_family');
    expect(text).toContain('NOMINAL_ONLY_RUNTIME_UNVERIFIED');
    expect(text).toContain('motion_bindings.py');
    expect(text).toContain('명목 정격 조회만');
  });
});

describe('route inspection deep links', () => {
  it('round trips route, stage, leg and factory camera scope without production navigation data', () => {
    const selection = { routeId: 'route:ti-cr', stageId: 'stage:ti/input', transitionId: 'leg:01', view: 'focus' as const };
    expect(parseInspectionSearch(inspectionSearch(selection))).toEqual(selection);
    expect(inspectionSearch(selection)).toContain('inspect=routes');
  });
  it('defaults an unknown view to the factory overview', () => {
    expect(parseInspectionSearch('?inspect=routes&view=unknown').view).toBe('factory');
  });
});

describe('explicit site blockage stops the geometric cursor', () => {
  const span = (id: string, from: number, status?: string) => ({ id, from_node_id: String(from), to_node_id: String(from + 1), mode: 'ladle', points_m: [[from, 2, 10], [from + 1, 2, 10]], length_m: 1, geometric_status: status });
  it('keeps separate unblocked portions instead of jumping across a blocked wall edge', () => {
    const before = span('before', 0), wall = span('wall', 1, 'blocked'), after = span('after', 2);
    expect(traceablePaths([{ id: 'actual-ladle-corridor', edges: [before, wall, after] }]).map(path => path.edges.map(edge => edge.id))).toEqual([['before'], ['after']]);
  });
  it('offers no movement path for a selected blocked edge or a stationary operation', () => {
    expect(traceablePaths([{ id: 'wall', edges: [span('wall', 0, 'blocked')] }, { id: 'stationary', edges: [] }])).toEqual([]);
  });
  it('honors the authoritative global geometry_status field as well as provider geometric_status', () => {
    expect(traceablePaths([{ id: 'global-wall', edges: [{ ...span('wall', 0), geometry_status: 'blocked_geometry' }] }])).toEqual([]);
  });
});
