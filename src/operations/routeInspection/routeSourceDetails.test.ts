// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Group } from 'three';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseRouteTopology } from './routeTopology';
import { chargeForLeg, chargeIntake } from './routeCharge';
import { loadRouteEquipment } from './routeAssets';
import { disposeChargeSource, sampleChargeSource } from './routeChargeScene';
import { createFactoryContext, disposeRouteGroup } from './routeScene';
import { ladleCorridor } from './routeLadle';
import { stationClearance, StationClearanceDetail } from './StationClearanceDetail';

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const data = parseRouteTopology(readJson(process.env.STEELFLOW_ROUTE_TOPOLOGY_TEST_INPUT ?? resolve('shared/miniature-route-topology.json')));
afterEach(() => vi.unstubAllGlobals());

describe('final source records reach the actual inspection consumers', () => {
  it('renders the three actual north spans without nominal links or a box covering the native CHARGE model', () => {
    const context = createFactoryContext(data), drawn = new Set<string>(), footprints = new Set<string>();
    try {
      context.traverse(object => {
        const ids: unknown = object.userData.edgeIds;
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') drawn.add(id);
        const footprint: unknown = object.userData.footprintId;
        if (typeof footprint === 'string') footprints.add(footprint);
      });
      const physical = data.edges.filter(edge => edge.geometry_basis === 'source_physical_deck');
      expect(physical).toHaveLength(3);
      for (const edge of physical) expect(drawn.has(edge.id)).toBe(true);
      for (const edge of data.edges.filter(edge => edge.geometry_basis === 'nominal_reference')) expect(drawn.has(edge.id)).toBe(false);
      for (const footprint of data.footprints.filter(row => row.owner_id === 'CHARGE-A')) expect(footprints.has(footprint.id)).toBe(false);
    } finally { disposeRouteGroup(context); }
  });
  it.each(['process', 'raw-sea'])('rejects a forged continuous northern alias in the actual %s branch', branch => {
    const forged = structuredClone(data);
    const route = forged.routes.find(route => route.transitions.some(leg => leg.id.includes(`:${branch}:`) && leg.legs.some(part => part.geometry_basis === 'source_physical_deck')));
    const leg = route?.transitions.find(leg => leg.id.includes(`:${branch}:`) && leg.legs.some(part => part.geometry_basis === 'source_physical_deck'));
    const nominal = ['miniature:conveyor:0:out', 'miniature:conveyor:1:out', 'miniature:conveyor:2:out'].map(id => forged.edges.find(edge => edge.id === id));
    const first = nominal[0], last = nominal[2];
    if (!leg || !first || !last) throw new Error('Actual canonical ORE row and retained nominal source required');
    const alias = { ...first, id: 'adversarial:continuous-north', to_node_id: last.to_node_id, geometry_basis: undefined, source_edge_id: undefined, points_m: nominal.flatMap(edge => edge?.points_m ?? []), length_m: 956.5 };
    forged.edges.push(alias);
    leg.legs = [{ mode: 'conveyor', from_port_id: null, to_port_id: null, node_ids: [alias.from_node_id, alias.to_node_id], edge_ids: [alias.id], length_m: alias.length_m, blocked_edge_ids: [] }];
    expect(() => parseRouteTopology(forged)).toThrow('원료 실제 3구간·인계 누락 계약 불일치');
  });

  it('limits the real blocked CHARGE intake to the thirteen original ORE source identities', () => {
    const charge = chargeIntake(data);
    if (!charge) throw new Error('Final source must contain the real CHARGE intake');
    const matching = data.routes.flatMap(route => route.transitions).filter(leg => chargeForLeg(data, leg));
    expect(new Set(matching.flatMap(leg => leg.source_ids.filter(id => charge.source_connection_ids.includes(id))))).toEqual(new Set(charge.source_connection_ids));
    expect(charge.source_connection_ids).toHaveLength(13);
    const unrelated = data.routes.flatMap(route => route.transitions).find(leg => !leg.source_ids.some(id => charge.source_connection_ids.includes(id)));
    if (!unrelated) throw new Error('Unrelated production leg required');
    expect(chargeForLeg(data, unrelated)).toBeNull();
    expect(charge.final_gap.render_line).toBe(false);
    expect(charge.final_gap.blockers).toHaveLength(4);
    expect(charge.receptor_m).toEqual([53.44999998807907, 3.799999952316284, 10.00000011920929]);
    expect(charge.final_gap.horizontal_m).toBeCloseTo(110.00137511067376, 8);
    expect(charge.final_gap.drop_m).toBeCloseTo(8.200000047683716, 8);
  });

  it('loads the original public GLB bytes at unit scale and samples both actual CHARGE gate poses', async () => {
    const charge = chargeIntake(data);
    if (!charge) throw new Error('Final CHARGE source required');
    vi.stubGlobal('window', { location: { origin: 'http://steelflow.test' } });
    vi.stubGlobal('fetch', async (url: URL) => new Response(readFileSync(resolve('public', url.pathname.slice(1)))));
    const context = new Group();
    try {
      await loadRouteEquipment(data, new AbortController().signal, root => context.add(root));
      const asset = context.getObjectByName('sourceCHARGE');
      if (!asset) throw new Error('Original CHARGE model must be displayed');
      expect(asset.position.toArray()).toEqual([54, 0, 10]);
      expect(asset.scale.toArray()).toEqual([1, 1, 1]);
      expect(asset.userData.sourceSha256).toBe(charge.equipment.source_glb_sha256);
      for (const state of charge.states) {
        const position = sampleChargeSource(context, state.source_time_s);
        if (!position) throw new Error('Actual source metering gate missing');
        for (let axis = 0; axis < 3; axis++) expect(position[axis]).toBeCloseTo((charge.equipment.position_m[axis] ?? 0) + (state.gate_translation_m[axis] ?? 0), 5);
      }
    } finally { disposeChargeSource(context); disposeRouteGroup(context); }
  });

  it('exposes the qualified native sweep while retaining the below-policy distance and false admissions', () => {
    const corridor = ladleCorridor(data), station = stationClearance(data);
    if (!corridor?.station_qualification || !station) throw new Error('Final qualified station source required');
    const witness = corridor.station_qualification.operational_clearance_witness;
    expect(witness.measured_distance_m).toBeCloseTo(1.9278790320933117, 8);
    expect(witness.source_policy_minimum_m).toBe(2);
    expect(corridor.station_qualification.operational_clearance_status).toBe('PENDING');
    expect(station.path_admitted).toBe(false);
    expect(station.physical_admitted).toBe(false);
    expect(station.world_publications).toBe(0);
    expect(corridor.station_qualification.terminals.map(row => row.continuous_distance_m)).toEqual([267.5, 267.5]);
    const markup = renderToStaticMarkup(createElement(StationClearanceDetail, { data, corridor }));
    expect(markup).toContain(`data-station-clearance-m="${witness.measured_distance_m}"`);
    for (const terminal of corridor.station_qualification.terminals) expect(markup).toContain(`data-station-owner="${terminal.owner_id}"`);
    expect(corridor.station_qualification.reverse_custody_admitted).toBe(false);
  });
});
