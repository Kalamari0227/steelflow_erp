import json
import os
from functools import lru_cache
from hashlib import sha256
from math import pi
from pathlib import Path
from unittest.mock import patch

import pytest

from app.operations.world_contract import FactoryWorld
from app.operations.world_geometry import transform_point
from app.operations.world_types import Footprint, Pose, WorldContractError
from tools.factory_world.miniature_east_route import (
    CUSTOMER, HOME, ROAD_START, UNLOAD, EastRoute, build_east_route, hull_frame, trace_leg,
)
from tools.factory_world.miniature_layout import draft_miniature

ROOT = Path(__file__).resolve().parents[3]


@lru_cache(maxsize=1)
def world() -> FactoryWorld:
    return draft_miniature(ROOT).finish()


@lru_cache(maxsize=1)
def route() -> EastRoute:
    return build_east_route(world(), ROOT)


def test_actual_native_binding_and_indexed_bounds_keep_planned_fleet_separate() -> None:
    data = route()
    actual, planned = data.vessels

    assert actual.asset_id == data.actual_asset_id == 'steelflow:transport:ship-existing'
    assert actual.variant_id == 'variant:ship:SHIP'
    assert actual.placement_ids == ('equipment:SHIP',)
    assert planned.placement_ids == ('planned:scope:fleet:ship',)
    assert actual.glb_source.sha256 == '186a7272a7456789231ba46e4d52e33b3995f1a8775af0fac93fa34c9f63213a'
    assert planned.glb_source.sha256 == 'e115562278f704bde28ef0ad4acf9c553bb5cc52090786ae3c23d4b95852ce28'
    for vessel in data.vessels:
        assert vessel.bounds_min_m == pytest.approx((-74.,0.,-15.), abs=2e-6)
        assert vessel.bounds_max_m == pytest.approx((75.,34.,15.), abs=2e-6)
        assert vessel.hold_local_m == pytest.approx((1.,15.,0.), abs=2e-6)
        assert vessel.socket_declared_max_load_kg == 20000000
        assert vessel.socket_forms == ('ORE','COIL','SLAB','PACKAGED')
        assert vessel.delivery == 'private_local_source_envelope'
        assert vessel.excluded_marker_node_ids == ('axis_origin','axis_front','axis_side','axis_up')


def test_directed_outward_and_empty_returns_have_distinct_modes_and_endpoints() -> None:
    sea, sea_empty, road, road_empty = route().legs

    assert [leg.length_m for leg in route().legs] == [2200.,2200.,7325.5,7325.5]
    assert sea.edge_ids == tuple(f'miniature:sea:product:{i}:out' for i in range(4))
    assert sea_empty.edge_ids == tuple(f'miniature:sea:product:{i}:back' for i in (3,2,1,0))
    assert road.edge_ids == ('road:shared:314:out','road:shared:33:out','road:shared:34:out','road:shared:55:back')
    assert road_empty.edge_ids == ('road:shared:55:out','road:shared:34:back','road:shared:33:back','road:shared:314:back')
    assert [(leg.from_port_id,leg.to_port_id) for leg in route().legs] == [
        (HOME,UNLOAD),(UNLOAD,HOME),(ROAD_START,CUSTOMER),(CUSTOMER,ROAD_START)]
    assert [leg.cargo for leg in route().legs] == ['material','empty_vehicle','material','empty_vehicle']
    assert [edge.length_m for edge in sea.edges] == [500.,500.,600.,600.]
    assert sea.node_ids[-1] != road.node_ids[0]


@pytest.mark.parametrize(('reference','yaw','expected'), [
    ((2748.,15.,2860.),0.,(2749.,15.,2860.)),
    ((4948.,15.,2860.),pi,(4947.,15.,2860.)),
    ((3500.,15.,2860.),-pi/2,(3500.,15.,2861.)),
])
def test_hull_root_tracks_reference_while_true_hold_keeps_rotated_source_offset(reference,yaw,expected) -> None:
    frame = hull_frame(reference,yaw,route().vessels[0])

    assert frame.root_pose.position == (reference[0],0.,reference[2])
    assert frame.true_hold_position_m == pytest.approx(expected,abs=2e-6)
    assert transform_point((1.,15.,0.),frame.root_pose) == pytest.approx(expected,abs=2e-6)
    assert frame.hold_reference_gap_m == pytest.approx(1.,abs=2e-6)


def test_each_sea_edge_faces_its_genuine_direction_and_stops_at_its_endpoint() -> None:
    for leg in route().legs[:2]:
        for edge in leg.edges:
            assert len(edge.hull_frames) == 2
            for frame,reference in zip(edge.hull_frames,edge.points_m,strict=True):
                assert frame.reference_position_m == reference
                assert frame.root_pose.yaw_rad == pytest.approx(0. if leg.cargo == 'material' else -pi)
                assert frame.hold_reference_gap_m == pytest.approx(1.,abs=2e-6)
    assert route().legs[1].edges[-1].hull_frames[-1].root_pose.position == (2748.,0.,2860.)


def test_real_missing_operations_keep_all20_process_references_unadmitted() -> None:
    data = route()
    gaps = {g.id:g for g in data.handoffs}

    gap = gaps['t7:east:handoff:destination']
    assert gap.from_position_m == (4948.,15.,2860.)
    assert gap.to_position_m == (5148.,2.,3060.)
    assert gap.horizontal_gap_m == pytest.approx(282.842712474619)
    assert gap.elevation_delta_m == -13.
    assert gaps['t7:east:handoff:customer'].horizontal_gap_m == 100.
    assert gaps['t7:east:handoff:home-hold'].horizontal_gap_m == pytest.approx(1.,abs=2e-6)
    assert gaps['t7:east:handoff:destination-hold'].horizontal_gap_m == pytest.approx(1.,abs=2e-6)
    assert len(data.process_references) == len({r.product_id for r in data.process_references}) == 20
    assert all(r.status == 'gap' for r in data.process_references)
    assert data.path_admitted is data.physical_admitted is False
    assert data.load_admission == 'PENDING' and data.world_publications == 0


def test_full_path_berth_reservations_and_parking_footprints_remain_explicit() -> None:
    data = route()
    constraints = data.berth_constraints
    risks = {r.owner_id:r.classification for l in data.legs[:2] for e in l.edges for r in e.footprint_risks}

    assert len(constraints) == 1
    assert constraints[0].id == 'berth:product'
    assert constraints[0].usable_length_m == 300. and constraints[0].declared_depth_m == 30.
    assert constraints[0].reservation_scope == 'all_referenced_segments'
    assert all(e.berth_ids == ('berth:product',) for l in data.legs[:2] for e in l.edges)
    assert risks == {'SHIP':'own_registered_berth', 'bay:ship:03':'parking_registration_pending',
        'bay:ship:04':'parking_registration_pending'}


@pytest.mark.parametrize('yaw',[0.,pi/4])
def test_foreign_positive_volume_obstacle_is_a_pending_risk_without_ignoring_nearby_owners(yaw: float) -> None:
    baseline = world()
    obstacle = Footprint(id='east:obstacle',owner_id='review:obstacle',
        pose=Pose(position=(4000.,17.,2860.),yaw_rad=yaw),size_m=(.00001,1.,1.))
    changed = baseline.model_copy(update={'footprints':(*baseline.footprints,obstacle)})

    leg = trace_leg(changed,route().legs[0],route().vessels[0])

    assert [(r.owner_id,r.classification,r.status) for e in leg.edges for r in e.footprint_risks
        if r.footprint_id == obstacle.id] == [('review:obstacle','foreign_obstacle','PENDING')]


@pytest.mark.parametrize(('damage','code'), [
    ('missing','east_segment_missing'),('reverse','east_route_gap'),
    ('profile','east_mode_profile'),('contact','east_edge_contact'),('sea_level','east_sea_line'),
])
def test_false_directed_paths_are_rejected_without_synthesized_connecting_line(damage,code) -> None:
    baseline, leg = world(), route().legs[0]
    first = next(s for s in baseline.segments if s.id == leg.edge_ids[0])
    changed = baseline
    if damage == 'missing':
        changed = baseline.model_copy(update={'segments':tuple(s for s in baseline.segments if s.id != first.id)})
    elif damage == 'reverse':
        leg = leg.model_copy(update={'edge_ids':tuple(reversed(leg.edge_ids))})
    elif damage == 'profile':
        leg = leg.model_copy(update={'profile_id':'truck'})
    elif damage == 'contact':
        changed = baseline.model_copy(update={'segments':tuple(s.model_copy(update={'points':((0.,15.,0.),s.points[-1])}) if s.id == first.id else s for s in baseline.segments)})
    elif damage == 'sea_level':
        node = next(n for n in baseline.nodes if n.id == first.from_node_id)
        moved = (node.position[0],14.,node.position[2])
        changed = baseline.model_copy(update={
            'nodes':tuple(n.model_copy(update={'position':moved}) if n.id == node.id else n for n in baseline.nodes),
            'segments':tuple(s.model_copy(update={'points':(moved,s.points[-1])}) if s.id == first.id else s for s in baseline.segments)})

    with pytest.raises(WorldContractError,match=code):
        trace_leg(changed,leg,route().vessels[0])


def test_original_source_pin_mismatch_fails_before_geometry_is_delivered() -> None:
    with patch('tools.factory_world.miniature_east_route.MANIFEST_PIN','0'*64):
        with pytest.raises(WorldContractError,match='east_source_hash'):
            build_east_route(world(),ROOT)


def test_shifted_home_owner_cannot_be_substituted_for_actual_registered_berth() -> None:
    changed = world().model_copy(update={'owners':tuple(o.model_copy(update={
        'pose':Pose(position=(0.,0.,0.),yaw_rad=0.)}) if o.id == 'SHIP' else o for o in world().owners)})

    with pytest.raises(WorldContractError,match='east_home_registration'):
        build_east_route(changed,ROOT)


def test_contract_preserves_world_and_retains_private_provenance_with_reproducible_output() -> None:
    before = world().model_dump_json()
    old = ROOT / 'shared/factory-world-v2.json'
    old_sha = sha256(old.read_bytes()).hexdigest()

    data = build_east_route(world(),ROOT)

    assert data.model_dump_json() == route().model_dump_json()
    assert data.world_sha256 == sha256(before.encode()).hexdigest()
    assert world().model_dump_json() == before
    assert sha256(old.read_bytes()).hexdigest() == old_sha
    assert all(sha256(Path(s.resolved_path).read_bytes()).hexdigest() == s.sha256 for s in data.sources)
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    (evidence/'east-route.json').write_text(data.model_dump_json())
    (evidence/'east-proof.json').write_text(json.dumps({'world_sha256':sha256(before.encode()).hexdigest(),
        'old_world_sha256':old_sha,'leg_lengths_m':[l.length_m for l in data.legs],
        'process_product_ids':[r.product_id for r in data.process_references],
        'source_geometry':[s.model_dump(mode='json') for s in data.vessels],
        'handoffs':[h.model_dump(mode='json') for h in data.handoffs]},indent=2))
