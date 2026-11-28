import json
from hashlib import sha256
from math import cos, sin
from typing import Literal, assert_never

import pytest

from app.operations.world_contract import FactoryWorld, parse_world
from app.operations.world_geometry import inside_envelope
from app.operations.world_layout_physics import validate_sweeps
from app.operations.world_spatial_types import DesignProfile
from app.operations.world_trajectory import Trajectory
from app.operations.world_types import Footprint, Point, WorldContractError
from tools.factory_world.miniature_contacts import receiver_approach, receiver_diagnostics
from tools.factory_world.miniature_receiver_models import ReceiverAlignment
from test_miniature_layout import HISTORY_ROOT, receiver_inputs


def test_receiver_foreign_footprint_uses_actual_rotated_hit_and_endpoint() -> None:
    documents, alignments = receiver_inputs()
    premise_raw = (HISTORY_ROOT / '.artifacts/runs/cb894d38-b8fa-4eb1-899c-da09e9aa13de/evidence/foreign-premise.json').read_bytes()
    assert sha256(premise_raw).hexdigest() == 'c5b6d78810e33cdb49c6ba4d9d2b6112cf2e21620981e783c1bb1b7644ff3143'
    premise = json.loads(premise_raw)
    alignment = ReceiverAlignment.model_validate(premise['alignment'])
    alignments = tuple(alignment if a.owner_id == alignment.owner_id else a for a in alignments)
    world = parse_world(documents.draft.raw)
    hit = next(f for f in world.footprints if f.id == 'fp:hall-casting-bloom')
    own = next(f for f in world.footprints if f.id == 'fp:CAST-SLAB')
    endpoint = tuple(premise['approach'][-1])
    dx, dy, dz = (a-b for a,b in zip(endpoint, hit.pose.position))
    yaw = hit.pose.yaw_rad
    local = (dx*cos(yaw)-dz*sin(yaw), dy, dz*cos(yaw)+dx*sin(yaw))
    assert local == pytest.approx((-42, -12, 10))
    assert all(abs(p) < size/2 for p,size in zip(local, hit.size_m))
    assert not inside_envelope(endpoint, own.pose, own.size_m)

    result = receiver_diagnostics(documents, alignments)

    issue = next(r for r in result.receivers if r.receiver_id == alignment.owner_id).physical_issue
    assert issue is not None
    assert (issue.code, issue.reference, issue.segment_id, issue.footprint_id) == (
        'swept_obstruction', 'probe:CAST-SLAB:ladle:approach:fp:hall-casting-bloom',
        'probe:CAST-SLAB:ladle:approach', hit.id)
    assert issue.interference_witness_m == endpoint == (900, 4, 10)
    assert issue.interference_witness_basis == 'trajectory_reference_point_inside_original_footprint'
    assert result.world_publications == 0 and result.path_admitted is False


def corridor(points: tuple[Point, ...]) -> FactoryWorld:
    documents, _ = receiver_inputs()
    source = parse_world(documents.draft.raw)
    assert source.spatial is not None
    profile = next(p for p in source.spatial.profiles if p.id == 'ladle-car')
    return parse_world(json.dumps({
        'version':2,'units':'m','up_axis':'Y','forward_axis':'+X','yaw_unit':'rad',
        'nodes':[{'id':identity,'position':point,'modes':['ladle']}for identity,point in zip(('v2:a','v2:b'),(points[0],points[-1]))],
        'segments':[{'id':'original:edge:with:colons','from_node_id':'v2:a','to_node_id':'v2:b','mode':'ladle',
            'points':points,'conflict_zone_ids':[],'speed_m_per_sim_s':1}],
        'conflict_zones':[],'owners':[{'id':'receiver','kind':'equipment','pose':{'position':[0,0,0],'yaw_rad':0},
            'sockets':[{'id':'work','pose':{'position':[0,0,0],'yaw_rad':0}}],'modes':['ladle']}],
        'slots':[],'ports':[],'footprints':[{'id':'foreign:box:with:colons','owner_id':'receiver',
            'pose':{'position':[0,5,0],'yaw_rad':0},'size_m':[20,20,20]}],'allowed_interiors':[],
        'spatial':{'schema_version':1,'zones':[],'halls':[],'openings':[],'profiles':[profile.model_dump()],
            'segment_policies':[{'id':'original:policy','segment_id':'original:edge:with:colons','width_m':20,
                'height_m':30,'profile_ids':[profile.id],'stop_ids':[],'rail_block_ids':[],'berth_ids':[]}],
            'interior_access':[],'stops':[],'rail_blocks':[],'berths':[],'crane_reaches':[],'parking':[],
            'coverage':[],'routes':[]}}))


@pytest.mark.parametrize('inside', [True, False])
def test_receiver_witness_distinguishes_reference_inside_from_envelope_only(inside: bool) -> None:
    points = ((-50,4,100),(50,4,100))
    world = corridor(points)
    approach = ((-50,4,0),(0,4,0)) if inside else ((-50,4,20),(50,4,20))
    assert all(inside_envelope(p,world.footprints[0].pose,world.footprints[0].size_m) is False for p in approach[:-1])

    issue = receiver_approach(world, 'receiver', approach)

    assert issue is not None
    assert (issue.code,issue.reference,issue.footprint_id) == (
        'swept_obstruction','probe:receiver:ladle:approach:foreign:box:with:colons','foreign:box:with:colons')
    assert issue.interference_witness_m == ((0,4,0) if inside else None)
    assert issue.interference_witness_basis == ('trajectory_reference_point_inside_original_footprint' if inside
        else 'conservative_envelope_hit_no_verified_inside_point')


@pytest.mark.parametrize('blocked', [True, False])
def test_sweep_observer_preserves_first_error_or_success_count(blocked: bool) -> None:
    world = corridor(((-50,4,0),(0,4,0)) if blocked else ((-50,4,100),(50,4,100)))
    observed: list[tuple[Trajectory,DesignProfile,tuple[str,...],Footprint]] = []
    def receive(trajectory: Trajectory, profile: DesignProfile, ids: tuple[str,...], box: Footprint) -> None:
        observed.append((trajectory,profile,ids,box))

    if blocked:
        with pytest.raises(WorldContractError) as default:
            validate_sweeps(world)
        with pytest.raises(WorldContractError) as diagnostic:
            validate_sweeps(world,on_obstruction=receive)
        assert (default.value.code,default.value.reference) == (diagnostic.value.code,diagnostic.value.reference) == (
            'swept_obstruction','original:edge:with:colons:foreign:box:with:colons')
        assert len(observed) == 1
        trajectory,profile,ids,box = observed[0]
        assert ids == ('original:edge:with:colons',) and profile.id == 'ladle-car' and box == world.footprints[0]
        assert (trajectory.primitives[0].start,trajectory.primitives[-1].end) == ((-50,4,0),(0,4,0))
    else:
        assert validate_sweeps(world) == validate_sweeps(world,on_obstruction=receive) == 1
        assert observed == []


@pytest.mark.parametrize('damage', ['obstruction','turn','lane_width'])
def test_receiver_does_not_relabel_an_existing_segment_error(damage: Literal['obstruction','turn','lane_width']) -> None:
    match damage:
        case 'obstruction':
            world = corridor(((-50,4,0),(0,4,0)))
        case 'turn':
            world = corridor(((-10,4,100),(0,4,110),(0,4,100)))
        case 'lane_width':
            raw = json.loads(corridor(((-50,4,100),(50,4,100))).model_dump_json())
            raw['spatial']['segment_policies'][0]['width_m'] = 1
            world = parse_world(json.dumps(raw))
        case unreachable:
            assert_never(unreachable)
    with pytest.raises(WorldContractError) as original:
        validate_sweeps(world)

    with pytest.raises(WorldContractError) as diagnostic:
        receiver_approach(world,'receiver',((-50,4,100),(50,4,100)))

    assert (diagnostic.value.code,diagnostic.value.reference) == (original.value.code,original.value.reference)
    if damage == 'lane_width':
        assert (diagnostic.value.code,diagnostic.value.reference) == ('lane_width','original:edge:with:colons')


@pytest.mark.parametrize('narrow_opening', [True, False])
def test_sweep_observer_is_absent_for_permitted_interior_or_opening_error(narrow_opening: bool) -> None:
    raw = json.loads(corridor(((-200,4,0),(100,4,0))).model_dump_json())
    box = raw['footprints'][0]
    box['size_m'] = [400,40,400]
    raw['allowed_interiors'] = [{'id':'interior','footprint_id':box['id'],'owner_id':'receiver',
        'pose':box['pose'],'size_m':box['size_m']}]
    spatial = raw['spatial']
    spatial['zones'] = [{'id':'zone','name':'test hall','owner_ids':['receiver']}]
    spatial['halls'] = [{'id':'hall','zone_id':'zone','footprint_id':box['id']}]
    spatial['openings'] = [{'id':'door','hall_id':'hall','interior_id':'interior','node_id':'v2:a',
        'width_m':1 if narrow_opening else 50,'height_m':30,'mode':'ladle','profile_ids':['ladle-car']}]
    spatial['interior_access'] = [{'id':'access','interior_id':'interior','opening_ids':['door'],
        'segment_ids':['original:edge:with:colons'],'profile_ids':['ladle-car'],'mode':'ladle'}]
    world = parse_world(json.dumps(raw))
    observed: list[str] = []
    def receive(trajectory: Trajectory, profile: DesignProfile, ids: tuple[str,...], hit: Footprint) -> None:
        observed.append(hit.id)

    if narrow_opening:
        with pytest.raises(WorldContractError) as default:
            validate_sweeps(world)
        with pytest.raises(WorldContractError) as diagnostic:
            validate_sweeps(world,on_obstruction=receive)
        assert (default.value.code,default.value.reference) == (diagnostic.value.code,diagnostic.value.reference) == (
            'opening_clearance','door')
    else:
        assert validate_sweeps(world) == validate_sweeps(world,on_obstruction=receive) == 1
    assert observed == []


def test_sweep_observer_is_absent_for_turn_failure() -> None:
    world = corridor(((-10,4,100),(0,4,110),(0,4,100)))
    observed: list[str] = []
    def receive(trajectory: Trajectory, profile: DesignProfile, ids: tuple[str,...], hit: Footprint) -> None:
        observed.append(hit.id)

    with pytest.raises(WorldContractError) as default:
        validate_sweeps(world)
    with pytest.raises(WorldContractError) as diagnostic:
        validate_sweeps(world,on_obstruction=receive)
    assert (default.value.code,default.value.reference) == (diagnostic.value.code,diagnostic.value.reference) == (
        'turn_tangent','1')
    assert observed == []
