from math import dist
from pathlib import Path
from hashlib import sha256
from typing import Literal, assert_never
import json
import os
import subprocess
import sys
from tempfile import TemporaryDirectory

import pytest

from app.operations.miniature_route_topology import (
    DirectedTopology, MiniatureRouteTopology, TopologyEdge, TopologyGap, Traversal, parse_route_topology,
)
from app.operations.world_types import WorldContractError
from app.operations.world_spatial_types import CraneReach
from tools.qa.coverage import parse_registry
from tools.factory_world.miniature_layout import draft_miniature
from tools.factory_world.miniature_routes import build_route_topology
from tools.factory_world.builder import Builder, socket
from tools.factory_world.design import Placement
from tools.build_miniature_route_topology import guarded_route_output

ROOT = Path(__file__).resolve().parents[3]


def road_builder() -> Builder:
    b = Builder()
    for identity, point in (('start', (0, 0, 0)), ('bend', (10, 0, 0)), ('end', (10, 0, 20))):
        b.owner(Placement(identity, 'probe', 'probe', point, (2, 2, 2), 'road'),
                (socket('dock', (0, 2, 0)),))
        b.port(identity, b.owners[-1].sockets[0], 'road')
    b.segment('first', ('v2:n:start:dock', 'v2:n:bend:dock'), 'road')
    b.segment('second', ('v2:n:bend:dock', 'v2:n:end:dock'), 'road')
    return b


def test_complete_topology_paths_keep_direction_order_metres_and_real_edge_ids() -> None:
    b = road_builder()
    result = DirectedTopology(b.finish()).resolve('v2:p:start:dock', 'v2:p:end:dock', 'road', 'truck')
    assert isinstance(result, Traversal)
    assert result.edge_ids == ('first', 'second')
    assert result.node_ids == ('v2:n:start:dock', 'v2:n:bend:dock', 'v2:n:end:dock')
    assert result.length_m == 30
    segments = {row.id: row for row in b.segments}
    assert result.length_m == sum(dist(a, c) for sid in result.edge_ids
                                 for a, c in zip(segments[sid].points, segments[sid].points[1:]))


@pytest.mark.parametrize('fault', ['reverse', 'deleted-edge', 'profile'])
def test_reject_disconnected_or_unpermitted_path(fault: Literal['reverse', 'deleted-edge', 'profile']) -> None:
    b = road_builder()
    start, end = 'v2:p:start:dock', 'v2:p:end:dock'
    match fault:
        case 'reverse':
            start, end = end, start
        case 'deleted-edge':
            b.segments.pop()
            b.policies.pop()
        case 'profile':
            b.policies[1] = b.policies[1].model_copy(update={'profile_ids': ('forklift',)})
        case unreachable:
            assert_never(unreachable)
    result = DirectedTopology(b.finish()).resolve(start, end, 'road', 'truck')
    assert isinstance(result, TopologyGap)
    assert result.code == 'disconnected_path'


def test_reject_false_contact_from_colocated_nodes_or_owner_membership() -> None:
    b = road_builder()
    b.owners[0] = b.owners[0].model_copy(update={'sockets': (
        *b.owners[0].sockets, socket('work', (0, 2, 0)))})
    b.port('start', b.owners[0].sockets[-1], 'road')
    b.cranes.append(CraneReach(id='unproved-reach', owner_id='start', socket_id='work',
        pick_port_ids=('v2:p:start:work', 'v2:p:start:dock'),
        drop_port_ids=('v2:p:start:work', 'v2:p:start:dock'),
        max_radius_m=100000, min_height_m=-100000, max_height_m=100000))
    result = DirectedTopology(b.finish()).resolve('v2:p:start:work', 'v2:p:end:dock', 'road', 'truck')
    assert isinstance(result, TopologyGap)
    assert result.code == 'disconnected_path'


def test_reject_profile_from_another_mode_even_at_the_same_port() -> None:
    result = DirectedTopology(road_builder().finish()).resolve(
        'v2:p:start:dock', 'v2:p:start:dock', 'road', 'roller')
    assert isinstance(result, TopologyGap)
    assert result.code == 'source_policy_pending'


def test_generator_rejects_mixed_roots_before_reading_sources() -> None:
    with pytest.raises(WorldContractError, match='route_source_root'):
        build_route_topology(ROOT.parent)


def test_blocked_geometry_requires_an_explicit_preview_and_never_becomes_a_normal_path() -> None:
    b = road_builder()
    b.segments.clear()
    b.policies.clear()
    points = ((0., 2., 0.), (10., 2., 20.))
    blocked = TopologyEdge(id='blocked', from_node_id='v2:n:start:dock', to_node_id='v2:n:end:dock',
        mode='road', points_m=points, length_m=dist(*points), profile_ids=('truck',),
        geometry_status='blocked_geometry', obstruction_ids=('actual-wall',))
    graph = DirectedTopology(b.finish(), extra_edges=(blocked,))
    ordinary = graph.resolve('v2:p:start:dock', 'v2:p:end:dock', 'road', 'truck')
    assert isinstance(ordinary, TopologyGap)
    preview = graph.resolve('v2:p:start:dock', 'v2:p:end:dock', 'road', 'truck', allow_blocked_geometry=True)
    assert isinstance(preview, Traversal)
    assert preview.geometry_status == 'blocked_geometry' and preview.blocked_edge_ids == ('blocked',)


@pytest.fixture(scope='module')
def projected() -> MiniatureRouteTopology:
    before = (ROOT / 'shared/factory-world-v2.json').read_bytes()
    result = build_route_topology(ROOT)
    assert (ROOT / 'shared/factory-world-v2.json').read_bytes() == before
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    raw = result.model_dump_json().encode() + b'\n'
    (evidence / 'route-topology.json').write_bytes(raw)
    (evidence / 'route-topology-proof.json').write_text(json.dumps({
        'sha256': sha256(raw).hexdigest(), 'summary': result.summary.model_dump(),
        'admission': result.admission.model_dump(), 'old_world_sha256_before': sha256(before).hexdigest(),
        'old_world_sha256_after': sha256((ROOT / 'shared/factory-world-v2.json').read_bytes()).hexdigest(),
        'sources': [row.model_dump() for row in result.sources]}, indent=2))
    return result


def test_complete_topology_paths_cover_every_source_route_stage_connection_and_receipt(projected: MiniatureRouteTopology) -> None:
    registry = parse_registry(ROOT / 'shared/coverage-registry.json')
    assert {row.product_id for row in projected.routes} == {row.id for row in registry.products}
    transitions = tuple(row for route in projected.routes for row in route.transitions)
    assert {source for row in transitions for source in row.source_ids if source.startswith('connection:')} == {
        row.id for row in registry.observed_inventory.compiled_connections}
    assert {row.id for row in registry.observed_inventory.compiled_steps} <= {
        source for route in projected.routes for row in route.stages for source in row.source_ids}
    assert {row.id for row in registry.approved_scope_requirements if row.id.startswith('scope:receipt:')} <= {
        source for route in projected.routes for row in route.branches for source in row.source_ids}
    for route in projected.routes:
        assert {'process', 'receipt', 'dispatch'} <= {row.kind for row in route.branches}
        assert {route.product_id + ':' + mode for mode in ('road', 'rail', 'sea')} <= {b.id for b in route.branches}
        assert 'CUSTOMER' in {row.equipment_id for row in route.stages}


def test_complete_topology_paths_retain_exact_draft_geometry_and_unadmitted_gates(projected: MiniatureRouteTopology) -> None:
    world = draft_miniature(ROOT).finish()
    nodes, edges, ports = ({row.id: row for row in values}
                           for values in (projected.nodes, projected.edges, projected.ports))
    assert projected.world_sha256 == sha256(world.model_dump_json().encode()).hexdigest()
    for row in world.nodes:
        assert (nodes[row.id].position_m, nodes[row.id].modes) == (row.position, row.modes)
    for row in world.segments:
        assert (edges[row.id].from_node_id, edges[row.id].to_node_id, edges[row.id].points_m, edges[row.id].mode) == (
            row.from_node_id, row.to_node_id, row.points, row.mode)
    for row in world.ports:
        assert (ports[row.id].owner_id, ports[row.id].socket_id, ports[row.id].node_id) == (
            row.owner_id, row.socket_id, row.node_id)
    assert world.spatial is not None
    functions = {row.owner_id for row in world.spatial.coverage if row.kind == 'source_function'}
    assert functions <= {row.equipment_id for route in projected.routes for row in route.stages}
    assert projected.admission.path_admitted is projected.admission.physical_admitted is False
    assert (projected.admission.legacy_reach_count, projected.admission.draft_reach_count,
            projected.world_publications) == (230, 0, 0)
    assert projected.summary.complete_route_count == 0


def test_real_partial_paths_survive_missing_work_handoffs(projected: MiniatureRouteTopology) -> None:
    row = next(row for route in projected.routes for row in route.transitions
               if 'connection:slab:002' in row.source_ids)
    assert row.status == 'gap'
    assert {gap.code for gap in row.gaps} == {'hardware_contact_pending', 'cargo_support_pending'}
    assert row.node_ids == row.edge_ids == ()
    assert len(row.legs) == 1 and row.legs[0].edge_ids
    ports = {p.id: p for p in projected.ports}
    assert row.from_port_id is not None and row.transport_from_port_id is not None
    assert ports[row.from_port_id].socket_id == 'work'
    assert ports[row.transport_from_port_id].socket_id == 'transfer'
    assert row.legs[0].from_port_id == row.transport_from_port_id
    assert row.material_form == 'ORE'
    assert row.legs[0].material_admission == 'PENDING'


def test_source_bound_preview_uses_actual_roller_edges_for_all_applicable_connections(projected: MiniatureRouteTopology) -> None:
    assert projected.roller_links is not None
    for link in projected.roller_links.links:
        matches = [row for route in projected.routes for row in route.transitions
                   if set(link.source_connection_ids) & set(row.source_ids)]
        assert {source for row in matches for source in row.source_ids if source in link.source_connection_ids} == set(link.source_connection_ids)
        for row in matches:
            assert row.status == 'connected'
            assert (row.from_port_id, row.to_port_id) == (link.from_port_id, link.to_port_id)
            assert row.edge_ids == link.edge_ids and row.node_ids == link.node_ids
            assert 'rated_load' in row.pending_checks
    assert projected.roller_links.world_publications == 0


def test_scope_only_receipts_and_load_sources_remain_explicitly_pending(projected: MiniatureRouteTopology) -> None:
    assert projected.route_loads is not None
    registry = parse_registry(ROOT / 'shared/coverage-registry.json')
    assert set(projected.route_loads['connections']) == {row.id for row in registry.observed_inventory.compiled_connections}
    for form in ('COAL', 'LIMESTONE', 'NICKEL_ORE'):
        branches = [b for r in projected.routes for b in r.branches if f':receipt:{form}:scope_only' in b.id]
        assert branches
        for branch in branches:
            row = next(t for r in projected.routes for t in r.transitions if t.id == branch.transition_ids[-1])
            assert any(g.code == 'source_policy_pending' for g in row.gaps)
    assert {row['status'] for row in projected.route_loads['connections'].values()} == {'PENDING'}


def test_same_port_phases_remain_pending_instead_of_counting_as_travel(projected: MiniatureRouteTopology) -> None:
    operations = [row for route in projected.routes for row in route.transitions if row.kind == 'operation']
    assert operations
    for row in operations:
        assert row.status == 'gap' and not row.node_ids and not row.edge_ids
        assert any(gap.code == 'source_operation_pending' for gap in row.gaps)
    assert all(leg.edge_ids and leg.length_m > 0 for route in projected.routes
               for row in route.transitions for leg in row.legs)
    assert projected.summary.connected_work_to_work_count == 10


def test_all_source_requirements_and_original_dispositions_have_an_explicit_mapping_status(projected: MiniatureRouteTopology) -> None:
    registry = parse_registry(ROOT / 'shared/coverage-registry.json')
    assert {row.id for row in projected.source_coverage.requirements} == {row.id for row in registry.requirements()}
    assert len(projected.source_coverage.requirements) == 334
    assert {row.id for row in projected.source_coverage.source_stages} == {row.id for row in registry.source_step_dispositions}
    assert len(projected.source_coverage.source_stages) == 187
    for row in projected.source_coverage.requirements:
        assert row.physical_status == 'PENDING'
        if row.status == 'geometry_mapped':
            assert row.port_ids
        else:
            assert row.gaps


@pytest.mark.parametrize('damage', ['drop-sources', 'move-source', 'drop-branch', 'drop-requirement'])
def test_reject_counterfeit_source_bindings_even_with_valid_geometry(projected: MiniatureRouteTopology, damage: str) -> None:
    raw = json.loads(projected.model_dump_json())
    expected = 'route_source_binding'
    if damage == 'drop-sources':
        raw['sources'] = []
        expected = 'route_source_inventory'
    elif damage == 'move-source':
        route = next(r for r in raw['routes'] if r['product_id'] == 'slab')
        source = 'connection:slab:006'
        original = next(row for row in route['transitions'] if source in row['source_ids'])
        original['source_ids'].remove(source)
        unrelated = next(row for row in route['transitions']
                         if row['status'] == 'connected' and row['branch_id'] != 'slab:process')
        unrelated['source_ids'].append(source)
    elif damage == 'drop-branch':
        raw['routes'][0]['branches'].pop()
        raw['summary']['branch_count'] -= 1
    else:
        raw['source_coverage']['requirements'].pop()
    with pytest.raises(WorldContractError, match=expected):
        parse_route_topology(json.dumps(raw).encode(), ROOT)


def test_road_service_overrides_are_exact_role_branch_and_mode_only(projected: MiniatureRouteTopology) -> None:
    assert projected.road_stations is not None
    ports = {p.id: p for p in projected.ports}
    overrides = {row.port_id: row for row in projected.road_stations.endpoint_overrides}
    for route in projected.routes:
        stages, branches = {s.id: s for s in route.stages}, {b.id: b for b in route.branches}
        for row in route.transitions:
            for sid, pid in ((row.from_stage_id, row.from_port_id), (row.to_stage_id, row.to_port_id)):
                if pid in overrides:
                    role = overrides[pid]
                    assert role.source_id in stages[sid].source_ids
                    assert branches[row.branch_id].kind == role.branch_kind
                    assert row.mode == role.mode == 'road'
                    assert row.profile_id in role.profile_ids
                    assert ports[pid].capacity_kg is None
    loads = [t for r in projected.routes for t in r.transitions
             if t.branch_id == 'slab:road' and 'scope:road:load' in t.source_ids]
    assert loads and all(row.status == 'gap' for row in loads)


def test_east_route_keeps_sea_and_last_mile_separate_with_real_handoff_gaps(projected: MiniatureRouteTopology) -> None:
    assert projected.east_route is not None
    for reference in projected.east_route.process_references:
        row = next(t for r in projected.routes for t in r.transitions if reference.source_connection_id in t.source_ids)
        assert row.status == 'gap' and not row.edge_ids
        assert [leg.mode for leg in row.legs] == ['sea', 'road']
        assert {gap.id for gap in projected.east_route.handoffs} <= {gap.reference for gap in row.gaps}
        assert row.legs[0].node_ids[-1] != row.legs[1].node_ids[0]


def test_ladle_geometry_is_exactly_scoped_blocked_and_separate_from_solid_work(projected: MiniatureRouteTopology) -> None:
    assert projected.ladle_corridor is not None
    source = projected.ladle_corridor
    assert len(source.source_connection_ids) == 10
    for identity in source.source_connection_ids:
        row = next(t for r in projected.routes for t in r.transitions if identity in t.source_ids)
        assert row.status == 'gap' and row.mode == 'ladle' and row.material_form == 'LIQUID_STEEL'
        assert row.from_port_id is row.to_port_id is None
        assert len(row.legs) == 1
        blocked = tuple(edge.id for edge in source.edges
                        if edge.direction == 'loaded' and edge.geometric_status == 'blocked')
        assert row.legs[0].blocked_edge_ids == blocked
        assert row.legs[0].geometry_status == ('blocked_geometry' if blocked else 'geometry_only')
        if blocked:
            assert any(gap.code == 'obstructed_path' for gap in row.gaps)
        assert set(source.pending_gates) <= {gap.reference for gap in row.gaps}
        assert all(not sid.startswith('miniature:ladle:') for sid in row.legs[0].edge_ids)
    expected = 10 if any(edge.geometric_status == 'blocked' for edge in source.edges if edge.direction == 'loaded') else 0
    assert projected.summary.blocked_geometry_leg_count == expected


def test_full_world_admission_still_rejects_unproven_work_handoffs() -> None:
    from tools.factory_world.assembly import assemble
    with pytest.raises(WorldContractError, match='hardware_contact_pending'):
        assemble(ROOT, profile='miniature-world-v1')


@pytest.mark.parametrize('damage', ['reversed-edge', 'missing-edge', 'false-contact', 'units', 'source-hash', 'profile', 'false-summary'])
def test_reject_disconnected_false_contact_or_mismatched_serialized_data(projected: MiniatureRouteTopology, damage: str) -> None:
    raw = json.loads(projected.model_dump_json())
    row = next(t for r in raw['routes'] for t in r['transitions'] if any(len(part['edge_ids']) >= 2 for part in t['legs']))
    leg = next(part for part in row['legs'] if len(part['edge_ids']) >= 2)
    expected = 'route_'
    if damage == 'reversed-edge':
        leg['edge_ids'].reverse()
    elif damage == 'missing-edge':
        leg['edge_ids'].pop(0)
    elif damage == 'false-contact':
        row['status'] = 'connected'
        row['gaps'] = []
        row['node_ids'], row['edge_ids'], row['length_m'] = leg['node_ids'], leg['edge_ids'], leg['length_m']
    elif damage == 'units':
        raw['units'] = 'scene'
        expected = 'units'
    elif damage == 'source-hash':
        raw['sources'][0]['sha256'] = '0' * 64
        expected = 'route_source_hash'
    elif damage == 'profile':
        leg['profile_id'] = 'nonexistent-profile'
        expected = 'route_traversal_profile'
    else:
        raw['summary']['gap_count'] = 0
        expected = 'route_summary'
    from pydantic import ValidationError
    with pytest.raises((WorldContractError, ValidationError), match=expected):
        parse_route_topology(json.dumps(raw).encode(), ROOT)


def test_generation_is_deterministic_and_consumes_the_same_data(projected: MiniatureRouteTopology) -> None:
    raw = build_route_topology(ROOT).model_dump_json().encode()
    assert raw == projected.model_dump_json().encode()
    assert parse_route_topology(raw, ROOT) == projected


@pytest.mark.parametrize('relative', ['shared/factory-world-v2.json', 'shared/factory-layout.json',
                                    '../shared/miniature-route-topology.json'])
def test_cli_rejects_protected_or_outside_outputs_before_building(relative: str) -> None:
    old = (ROOT / 'shared/factory-world-v2.json').read_bytes()
    completed = subprocess.run([sys.executable, str(ROOT / 'tools/build_miniature_route_topology.py'),
                               '--output', str(ROOT / relative)], capture_output=True, check=False)
    assert completed.returncode == 2
    assert b'protected_output' in completed.stderr
    assert (ROOT / 'shared/factory-world-v2.json').read_bytes() == old


def test_cli_output_guard_preserves_existing_markers_and_limits_current_evidence() -> None:
    run = Path(os.environ['TMPDIR']).parent
    marker = run / 'storage-run.json'
    before = marker.read_bytes()
    with pytest.raises(WorldContractError, match='route_output_ownership'):
        guarded_route_output(marker)
    assert marker.read_bytes() == before
    assert guarded_route_output(run / 'evidence' / 'new-route-probe.json') == run / 'evidence' / 'new-route-probe.json'
    with TemporaryDirectory() as directory:
        probe = Path(directory) / 'historical-proof.json'
        probe.write_bytes(b'preserve existing evidence')
        with pytest.raises(WorldContractError, match='route_output_ownership'):
            guarded_route_output(probe)
        assert probe.read_bytes() == b'preserve existing evidence'


def test_raw_corridor_geometry_keeps_true_edges_and_typed_corner_gaps(projected: MiniatureRouteTopology) -> None:
    assert projected.raw_corridor is not None
    assert {row.edge_id for row in projected.raw_corridor.runs} == {
        'miniature:conveyor:0:out', 'miniature:conveyor:1:out', 'miniature:conveyor:2:out'}
    assert {row.kind for row in projected.raw_corridor.transitions} == {
        'right_angle_transfer', 'stockpile_to_belt', 'belt_to_charge'}
    row = next(t for r in projected.routes for t in r.transitions if 'connection:slab:001' in t.source_ids)
    assert {p.id for p in projected.raw_corridor.transitions} <= {gap.reference for gap in row.gaps}
    assert row.status == 'gap' and len(row.legs) == 3
    edges = {edge.id: edge for edge in projected.edges}
    for leg, run in zip(row.legs, projected.raw_corridor.runs, strict=True):
        assert leg.geometry_basis == 'source_physical_deck' and leg.source_edge_id == run.edge_id
        assert len(leg.edge_ids) == 1
        assert edges[leg.edge_ids[0]].points_m == (run.deck_start_m, run.deck_end_m)
        assert leg.length_m == pytest.approx(run.deck_length_m)
    assert [leg.length_m for leg in row.legs] == pytest.approx((281, 417, 252.5))
    assert [edges[leg.edge_ids[0]].points_m[0][1] for leg in row.legs] == [12, 14, 12]
    assert projected.raw_corridor.path_admitted is projected.raw_corridor.physical_admitted is False


def test_all_thirteen_charge_references_keep_three_decks_and_original_intake_blocked(projected: MiniatureRouteTopology) -> None:
    assert projected.raw_corridor is not None and projected.raw_corridor.charge_intake is not None
    intake = projected.raw_corridor.charge_intake
    assert len(intake.source_connection_ids) == 13 and intake.final_gap.render_line is False
    north = []
    for route in projected.routes:
        stages = {stage.id: stage for stage in route.stages}
        north.extend(row for row in route.transitions if
            (stages[row.from_stage_id].equipment_id, stages[row.to_stage_id].equipment_id) == ('ORE-SOURCE', 'CHARGE-A'))
    assert len(north) == 26
    assert {source for row in north for source in row.source_ids if source.startswith('connection:')} == set(intake.source_connection_ids)
    for row in north:
        assert row.status == 'gap' and row.to_port_id is None
        assert row.transport_from_port_id == row.legs[0].from_port_id
        assert row.transport_to_port_id == row.legs[-1].to_port_id
        assert [leg.length_m for leg in row.legs] == pytest.approx((281, 417, 252.5))
        assert {pending.id for pending in projected.raw_corridor.transitions} <= {gap.reference for gap in row.gaps}
    runs = projected.raw_corridor.runs
    assert [dist(a.deck_end_m, b.deck_start_m) for a, b in zip(runs, runs[1:])] == pytest.approx((2.915475947, 2.915475947))
    for identity in intake.source_connection_ids:
        row = next(t for route in projected.routes for t in route.transitions if identity in t.source_ids)
        assert row.status == 'gap' and row.to_port_id is None
        assert len(row.legs) == 3 and len({leg.source_edge_id for leg in row.legs}) == 3
        assert all(leg.material_admission == 'PENDING' for leg in row.legs)
        assert 'charge-intake:CHARGE-A:final-gap' in {gap.reference for gap in row.gaps}
    assert intake.receptor_m != intake.nominal_draft_work_m
    assert intake.equipment.position_m == (54, 0, 10) and intake.equipment.scale == (1, 1, 1)
    assert {p.status for p in intake.nominal_pads} == {'NOMINAL_ONLY'}
    assert 'charge_intake' in {binding.provider_id for binding in projected.source_bindings}
    assert all(edge.geometry_basis == 'nominal_reference' for edge in projected.edges
               if edge.id.startswith('miniature:conveyor:'))


def test_api_rejects_tampered_continuous_nominal_raw_path(projected: MiniatureRouteTopology) -> None:
    assert projected.raw_corridor is not None
    raw = json.loads(projected.model_dump_json())
    row = next(t for route in raw['routes'] for t in route['transitions'] if 'connection:slab:001' in t['source_ids'])
    runs = projected.raw_corridor.runs
    row['legs'] = [{'mode': 'conveyor', 'profile_id': 'conveyor',
        'from_port_id': 'v2:p:raw-belt:0:belt', 'to_port_id': 'v2:p:raw-belt:3:belt',
        'node_ids': [runs[0].from_node_id, *(run.to_node_id for run in runs)],
        'edge_ids': [run.edge_id for run in runs], 'length_m': sum(run.length_m for run in runs)}]
    for edge in raw['edges']:
        if edge['id'] in row['legs'][0]['edge_ids']:
            edge['geometry_basis'] = 'draft_world'
    with pytest.raises(WorldContractError, match='route_raw_physical_path'):
        parse_route_topology(json.dumps(raw).encode())


def test_api_rejects_aliased_continuous_raw_path_and_missing_branch_span(projected: MiniatureRouteTopology) -> None:
    for branch in ('slab:process', 'slab:raw-sea'):
        raw = json.loads(projected.model_dump_json())
        row = next(t for route in raw['routes'] for t in route['transitions'] if t['branch_id'] == branch
                   and len(t['legs']) == 3 and t['legs'][0].get('geometry_basis') == 'source_physical_deck')
        nominal = [e for e in raw['edges'] if e['id'] in {f'miniature:conveyor:{i}:out' for i in range(3)}]
        for index, edge in enumerate(nominal):
            alias = dict(edge, id=f'counterfeit:continuous:{index}', geometry_basis='draft_world')
            raw['edges'].append(alias)
        row['legs'] = [dict(mode='conveyor', profile_id='conveyor',
            from_port_id='v2:p:raw-belt:0:belt', to_port_id='v2:p:raw-belt:3:belt',
            node_ids=[nominal[0]['from_node_id'], *(edge['to_node_id'] for edge in nominal)],
            edge_ids=[f'counterfeit:continuous:{i}' for i in range(3)],
            length_m=sum(edge['length_m'] for edge in nominal))]
        raw['summary']['traversal_count'] -= 2
        with pytest.raises(WorldContractError, match='route_raw_physical_path'):
            parse_route_topology(json.dumps(raw).encode())


def test_station_qualification_binds_full_source_evidence_without_operational_admission(projected: MiniatureRouteTopology) -> None:
    station, corridor = projected.ladle_station_clearance, projected.ladle_corridor
    assert station is not None and corridor is not None and corridor.station_qualification is not None
    qualified = corridor.station_qualification
    digest = sha256(station.model_dump_json().encode()).hexdigest()
    assert station.world_sha256 == station.corridor_world_sha256 == projected.world_sha256
    assert qualified.station_evidence_sha256 == digest
    assert qualified.operational_clearance_witness.measured_distance_m < qualified.operational_clearance_witness.source_policy_minimum_m
    assert qualified.operational_clearance_status == 'PENDING'
    assert corridor.path_admitted is corridor.physical_admitted is False
    assert station.path_admitted is station.physical_admitted is False
    for identity in station.source_connection_ids:
        row = next(t for route in projected.routes for t in route.transitions if identity in t.source_ids)
        assert row.status == 'gap' and row.geometric_qualification == 'continuous_geometric_path_proven'
        assert row.qualification_sha256 == row.legs[0].qualification_sha256 == digest
        assert 'operational_clearance_pending' in row.pending_checks
    assert projected.summary.qualified_geometric_transition_count == 10
    assert 'ladle_station_clearance' in {binding.provider_id for binding in projected.source_bindings}
    assert {row.path for row in projected.sources} >= {
        'tools/factory_world/miniature_charge_intake.py',
        'tools/factory_world/miniature_ladle_station_clearance.py'}
