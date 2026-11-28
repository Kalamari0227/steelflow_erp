import copy
import json
import os
import shutil
from functools import lru_cache
from hashlib import sha256
from math import cos, dist, pi, sin, sqrt
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from pydantic import ValidationError

from app.operations.world_types import Footprint, Pose, WorldContractError
from tools.factory_world.miniature_layout import draft_miniature
from tools.factory_world.miniature_raw_corridor import (
    EDGE_IDS, HISTORY, ORIGINAL_PINS, TRANSPORT, Primitive, RawCorridor, build_raw_corridor, check_clearance,
    inspect_run, measure_source, validate_design, verified_sources,
)

ROOT = Path(__file__).resolve().parents[3]


@lru_cache(maxsize=1)
def world():
    return draft_miniature(ROOT).finish()


@lru_cache(maxsize=1)
def corridor():
    return build_raw_corridor(world(), ROOT)


def test_actual_three_directed_runs_have_source_width_ground_support_and_no_world_mutation() -> None:
    original = world().model_dump_json()
    old_world = ROOT / 'shared/factory-world-v2.json'
    old_hash = sha256(old_world.read_bytes()).hexdigest()

    data = corridor()

    assert [r.edge_id for r in data.runs] == list(EDGE_IDS)
    assert [r.length_m for r in data.runs] == [282.5, 420., 254.]
    assert [r.yaw_rad for r in data.runs] == pytest.approx([-pi, -pi / 2, 0.], abs=1e-12)
    for run in data.runs:
        deck = next(p for p in data.geometry if p.bed_id == run.id and p.role == 'belt_deck')
        axis = (cos(deck.yaw_rad), 0., -sin(deck.yaw_rad))
        endpoints = [tuple(deck.position_m[i] + sign * axis[i] * deck.size_m[0] / 2
                           + (.045 if i == 1 else 0.) for i in range(3)) for sign in (-1., 1.)]
        assert endpoints[0] == pytest.approx(run.deck_start_m, abs=1e-9)
        assert endpoints[1] == pytest.approx(run.deck_end_m, abs=1e-9)
        assert deck.size_m == pytest.approx((run.deck_length_m, .09, 1.4))
        assert run.proof.minimum_foot_bottom_m == pytest.approx(0.)
        assert run.proof.maximum_standard_span_m <= 4. + 1e-9
        assert run.proof.maximum_portal_span_m <= 18.
        assert run.proof.maximum_idler_pitch_m <= .9 + 1e-9
        assert run.proof.deck_gap_m == 0.
    assert world().model_dump_json() == original
    assert data.world_sha256 == sha256(original.encode()).hexdigest()
    assert sha256(old_world.read_bytes()).hexdigest() == old_hash
    assert data.path_admitted is data.physical_admitted is False
    assert [r.deck_top_m for r in data.runs] == [12., 14., 12.]
    assert [r.deck_length_m for r in data.runs] == [281., 417., 252.5]
    assert data.world_publications == 0 and data.load_admission == 'PENDING'
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    (evidence / 'raw-corridor.json').write_text(data.model_dump_json())
    (evidence / 'raw-proof.json').write_text(json.dumps({
        'world_before_sha256': sha256(original.encode()).hexdigest(),
        'world_after_sha256': sha256(world().model_dump_json().encode()).hexdigest(),
        'old_world_sha256': old_hash, 'geometry_count': len(data.geometry),
        'runs': [r.model_dump(mode='json') for r in data.runs],
        'source_measurement': data.source_measurement.model_dump(mode='json'),
        'sources': [s.model_dump(mode='json') for s in data.sources],
        'clearance': data.clearance.model_dump(mode='json'),
        'transitions': [t.model_dump(mode='json') for t in data.transitions],
    }, indent=2))


def test_fixed_source_pads_are_distinct_from_new_uninterrupted_deck_and_corners_remain_pending() -> None:
    data = corridor()

    assert data.source_measurement.belt_length_m == pytest.approx(18., abs=1e-5)
    assert data.source_measurement.deck_top_m == pytest.approx(2.045, abs=1e-5)
    assert data.source_measurement.fixed_pad_plane_m == pytest.approx(2.085, abs=1e-5)
    assert data.source_measurement.pad_step_m == pytest.approx(.04, abs=1e-5)
    for actual, expected in zip(data.source_measurement.socket_positions_m,
            ((-8.2, 2.085, 0.), (0., 2.085, 0.), (8.2, 2.085, 0.)), strict=True):
        assert actual == pytest.approx(expected, abs=1e-5)
    assert data.source_measurement.socket_declared_max_load_kg == 40000
    assert data.source_measurement.socket_rating_is_flow_admission is False
    assert len(data.transitions) == 4
    assert [t.kind for t in data.transitions] == [
        'stockpile_to_belt', 'right_angle_transfer', 'right_angle_transfer', 'belt_to_charge']
    assert all(t.status == 'PENDING' for t in data.transitions)
    for turn in data.transitions[1:3]:
        assert turn.turn_angle_rad == pytest.approx(pi / 2)
        assert turn.geometric_overlap_area_m2 == 0.
        assert turn.gap_distance_m == pytest.approx(sqrt(8.5))
        assert turn.incoming_deck_end_m != turn.outgoing_deck_start_m


@pytest.mark.parametrize(('damage', 'code'), [
    ('floating_leg', 'raw_ground_support'), ('missing_leg', 'raw_ground_support'),
    ('missing_foot', 'raw_ground_support'), ('missing_beam', 'raw_support'),
    ('missing_crosshead', 'raw_ground_support'), ('short_deck', 'raw_deck_gap'),
    ('missing_deck', 'raw_deck_gap'), ('missing_return', 'raw_deck_gap'),
    ('missing_pulley', 'raw_pulley'), ('missing_shaft', 'raw_pulley'),
    ('missing_idler', 'raw_idler_gap'), ('wrong_orientation', 'raw_geometry_yaw'),
    ('wrong_width', 'raw_deck_gap'), ('missing_bearing_seat', 'raw_shaft_support'),
])
def test_delivered_geometry_rejects_actual_missing_or_misplaced_support(damage: str, code: str) -> None:
    data = corridor()
    run = data.runs[0]
    geometry = [p for p in data.geometry if p.bed_id == run.id]
    match damage:
        case 'floating_leg':
            p = next(p for p in geometry if p.role == 'leg')
            geometry[geometry.index(p)] = p.model_copy(update={'position_m': (p.position_m[0], p.position_m[1] + 10., p.position_m[2])})
        case 'short_deck' | 'wrong_width' | 'wrong_orientation':
            p = next(p for p in geometry if p.role == 'belt_deck')
            updates = {'short_deck': {'size_m': (run.deck_length_m - .2, .09, 1.4)},
                'wrong_width': {'size_m': (run.deck_length_m, .09, .0014)},
                'wrong_orientation': {'yaw_rad': 0.}}[damage]
            geometry[geometry.index(p)] = p.model_copy(update=updates)
        case _:
            role = damage.removeprefix('missing_')
            role = {'beam': 'longitudinal_support', 'deck': 'belt_deck', 'return': 'return_belt'}.get(role, role)
            rows = [p for p in geometry if p.role == role]
            geometry.remove(rows[len(rows) // 2])

    with pytest.raises(WorldContractError) as caught:
        inspect_run(tuple(geometry), run.deck_start_m, run.deck_end_m, run.belt_width_m,
            support_spans=run.support_spans)
    assert caught.value.code == code


@pytest.mark.parametrize(('damage', 'code'), [
    ('units', 'raw_world_units'), ('missing_segment', 'raw_segment_missing'),
    ('reverse_segment', 'raw_endpoint'), ('route_gap', 'raw_route'),
    ('moved_endpoint', 'raw_endpoint'),
])
def test_world_cannot_silently_drop_reverse_or_rescale_actual_route(damage: str, code: str) -> None:
    original = world()
    first = next(s for s in original.segments if s.id == EDGE_IDS[0])
    match damage:
        case 'units':
            bad = original.model_copy(update={'units': 'mm'})
        case 'missing_segment':
            bad = original.model_copy(update={'segments': tuple(s for s in original.segments if s.id != first.id)})
        case 'reverse_segment' | 'moved_endpoint':
            points = tuple(reversed(first.points)) if damage == 'reverse_segment' else (
                (first.points[0][0] + 1., *first.points[0][1:]), first.points[1])
            bad = original.model_copy(update={'segments': tuple(s.model_copy(update={'points': points})
                if s.id == first.id else s for s in original.segments)})
        case 'route_gap':
            spatial = original.spatial
            assert spatial is not None
            bad = original.model_copy(update={'spatial': spatial.model_copy(update={'routes': tuple(
                r.model_copy(update={'segment_ids': (EDGE_IDS[0], EDGE_IDS[2])}) if r.id == 'raw:loaded' else r
                for r in spatial.routes)})})

    with pytest.raises(WorldContractError) as caught:
        build_raw_corridor(bad, ROOT)
    assert caught.value.code == code


@pytest.mark.parametrize('relative', tuple(ORIGINAL_PINS))
def test_each_original_native_manifest_and_lod_is_byte_verified(relative: str) -> None:
    originals = verified_sources(ROOT)
    with TemporaryDirectory() as directory:
        temporary = Path(directory)
        for source in originals:
            target = temporary / source.path
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source.resolved_path, target)
        target = temporary / HISTORY / relative
        target.write_bytes(target.read_bytes() + b' ')

        with pytest.raises(WorldContractError) as caught:
            verified_sources(temporary, historical_root=temporary)
        assert caught.value.code == 'raw_source_hash'


@pytest.mark.parametrize('damage', ['units', 'rating', 'form'])
def test_original_source_units_rating_and_form_are_not_inferred(damage: str) -> None:
    paths = {s.path: Path(s.resolved_path) for s in verified_sources(ROOT)}
    manifest = copy.deepcopy(json.loads(paths[HISTORY + '/' + TRANSPORT + 'manifest.json'].read_bytes()))
    asset = next(a for a in manifest['assets'] if a['id'] == 'steelflow:transport:conveyor')
    match damage:
        case 'units':
            asset['coordinate_system']['length'] = 'mm'
        case 'rating':
            asset['sockets'][0]['max_load_kg'] = 40000000
        case 'form':
            asset['sockets'][0]['forms'] = ['SLAB']

    with pytest.raises(WorldContractError) as caught:
        measure_source(json.dumps(manifest).encode(), paths[HISTORY + '/' + TRANSPORT + 'conveyor-lod0.glb'].read_bytes())
    assert caught.value.code == ('raw_source_units' if damage == 'units' else 'raw_source_socket')


@pytest.mark.parametrize('thickness', [.3, .00000008])
def test_clearance_reports_even_thin_actual_obstruction_at_moving_deck(thickness: float) -> None:
    data = corridor()
    probe = Footprint(id='fp:t7-raw-obstruction', owner_id='t7-raw-obstruction',
        pose=Pose(position=(-100., 11.955, -520.), yaw_rad=.2), size_m=(thickness, .3, 1.))
    bad = world().model_copy(update={'footprints': (*world().footprints, probe)})

    result = check_clearance(bad, data.runs, data.geometry)

    hits = [f for f in result.findings if f.reference_id == probe.id]
    assert len(hits) == 1 and hits[0].status == 'PENDING'
    deck = next(p for p in data.geometry if p.bed_id == data.runs[0].id and p.role == 'belt_deck')
    assert deck.id in hits[0].geometry_ids


def test_reengineered_portals_clear_actual_profiles_and_preserve_allocated_policy_gates() -> None:
    data = corridor()

    assert data.clearance.actual_collision_count == 0
    assert data.clearance.footprint_collision_count == data.clearance.swept_collision_count == 0
    assert data.clearance.minimum_crossing_vertical_clearance_m >= .25
    assert data.clearance.status == 'PENDING'
    assert {f.kind for f in data.clearance.findings} == {'corridor_crossing'}
    assert all(f.geometry_ids and f.status == 'PENDING' for f in data.clearance.findings)
    run = data.runs[1]
    assert run.proof.portal_span_count == 3
    assert run.proof.maximum_portal_span_m == pytest.approx(10.1)
    assert run.proof.maximum_standard_span_m <= 4. + 1e-9
    for p in data.geometry:
        if p.bed_id == run.id and p.role == 'foot':
            zmin, zmax = p.position_m[2] - p.size_m[0] / 2, p.position_m[2] + p.size_m[0] / 2
            assert zmax <= -184.75 or zmin >= -175.25
            assert zmax <= -293.25 or zmin >= -286.75
            assert zmax <= -482.25 or zmin >= -477.75
    sweeps = [s for s in data.clearance.profile_sweeps if s.profile_id == 'torpedo' and s.component == 'load']
    assert len(sweeps) == 2
    for sweep in sweeps:
        assert sweep.box.pose.position[1] + sweep.box.size_m[1] / 2 == 12.
        assert sweep.box.size_m[2] == 9.


@pytest.mark.parametrize('damage', ['remove_header', 'move_header', 'floating_portal_leg', 'wrong_span_limit'])
def test_portal_span_cannot_survive_removed_support_or_wrong_transform(damage: str) -> None:
    data = corridor()
    run = data.runs[1]
    geometry = [p for p in data.geometry if p.bed_id == run.id]
    spans = run.support_spans
    match damage:
        case 'remove_header' | 'move_header':
            header = next(p for p in geometry if p.role == 'portal_header')
            if damage == 'remove_header':
                geometry.remove(header)
            else:
                geometry[geometry.index(header)] = header.model_copy(update={
                    'position_m': (header.position_m[0], header.position_m[1] + .1, header.position_m[2])})
            code = 'raw_portal_header'
        case 'floating_portal_leg':
            leg = next(p for p in geometry if p.role == 'leg')
            geometry[geometry.index(leg)] = leg.model_copy(update={
                'position_m': (leg.position_m[0], leg.position_m[1] + 1., leg.position_m[2])})
            code = 'raw_ground_support'
        case 'wrong_span_limit':
            spans = tuple(s.model_copy(update={'limit_m': 100.}) if s.kind == 'portal_bridge' else s for s in spans)
            code = 'raw_portal_header'

    with pytest.raises(WorldContractError) as caught:
        inspect_run(tuple(geometry), run.deck_start_m, run.deck_end_m, run.belt_width_m, support_spans=spans)
    assert caught.value.code == code


@pytest.mark.parametrize('damage', ['leg_in_torpedo', 'leg_in_footprint', 'deck_in_torpedo'])
def test_real_clearance_rejects_reintroduced_old_candidate_collisions(damage: str) -> None:
    data = corridor()
    run = data.runs[1]
    geometry = list(data.geometry)
    match damage:
        case 'leg_in_torpedo' | 'leg_in_footprint':
            p = next(p for p in geometry if p.bed_id == run.id and p.role == 'leg')
            z = -180. if damage == 'leg_in_torpedo' else -480.
            geometry[geometry.index(p)] = p.model_copy(update={'position_m': (-200., p.position_m[1], z)})
        case 'deck_in_torpedo':
            p = next(p for p in geometry if p.bed_id == run.id and p.role == 'belt_deck')
            geometry[geometry.index(p)] = p.model_copy(update={
                'position_m': (p.position_m[0], 11.955, p.position_m[2])})

    result = check_clearance(world(), data.runs, tuple(geometry))

    assert result.actual_collision_count > 0
    if damage == 'leg_in_footprint':
        assert any(f.reference_id == 'fp:raw-belt:1' and p.id in f.geometry_ids for f in result.findings)
    else:
        assert any(f.kind == 'profile_sweep_intersection' and ':torpedo:' in f.reference_id
            and p.id in f.geometry_ids for f in result.findings)


def test_rerouted_actual_road_invalidates_old_support_layout_and_new_geometry_replans() -> None:
    data = corridor()
    original = world()
    detour = ((-400., 2., -270.), (0., 2., -270.))
    segments = tuple(s.model_copy(update={'points': (s.points[0],
        *(detour if s.id.endswith(':out') else tuple(reversed(detour))), s.points[-1])})
        if s.id.startswith('road:shared:96:') else s for s in original.segments)
    rerouted = type(original).model_validate(original.model_copy(update={'segments': segments}).model_dump())

    old_clearance = check_clearance(rerouted, data.runs, data.geometry)
    with pytest.raises(WorldContractError) as caught:
        validate_design(rerouted, data.runs, data.geometry)
    changed = build_raw_corridor(rerouted, ROOT)

    assert any(f.kind == 'profile_sweep_intersection' and 'road:shared:96:' in f.reference_id
        for f in old_clearance.findings)
    assert caught.value.code == 'raw_design_collision'
    assert changed.clearance.actual_collision_count == 0
    assert changed.runs[1].support_spans != data.runs[1].support_spans
    assert original.model_dump_json() == world().model_dump_json()


def test_geometry_shift_cannot_relabel_its_route_anchor_or_keep_old_proof() -> None:
    data = corridor()
    run = data.runs[0]
    delta = (0., 0., .2)
    changed_run = run.model_copy(update={
        'deck_start_m': tuple(run.deck_start_m[i] + delta[i] for i in range(3)),
        'deck_end_m': tuple(run.deck_end_m[i] + delta[i] for i in range(3))})
    changed_geometry = tuple(p.model_copy(update={
        'position_m': tuple(p.position_m[i] + delta[i] for i in range(3))}) if p.bed_id == run.id else p
        for p in data.geometry)

    with pytest.raises(WorldContractError) as caught:
        validate_design(world(), (changed_run, *data.runs[1:]), changed_geometry)
    assert caught.value.code == 'raw_deck_gap'


def test_end_shafts_clear_shortened_beams_and_are_supported_by_four_seats() -> None:
    data = corridor()
    for run in data.runs:
        parts = [p for p in data.geometry if p.bed_id == run.id]
        beams = [p for p in parts if p.role == 'longitudinal_support']
        seats = [p for p in parts if p.role == 'bearing_seat']
        assert len(seats) == 4
        for shaft in (p for p in parts if p.role == 'shaft'):
            assert shaft.radius_m is not None
            axis = (cos(run.yaw_rad), -sin(run.yaw_rad))
            x = (shaft.position_m[0] - run.deck_start_m[0]) * axis[0] + (
                shaft.position_m[2] - run.deck_start_m[2]) * axis[1]
            for beam in beams:
                center = (beam.position_m[0] - run.deck_start_m[0]) * axis[0] + (
                    beam.position_m[2] - run.deck_start_m[2]) * axis[1]
                assert x + shaft.radius_m < center - beam.size_m[0] / 2 or (
                    x - shaft.radius_m > center + beam.size_m[0] / 2)
            supporting = [s for s in seats if abs(s.position_m[1] + s.size_m[1] / 2
                - (shaft.position_m[1] - shaft.radius_m)) < 1e-9
                and dist((s.position_m[0], 0., s.position_m[2]),
                    (shaft.position_m[0], 0., shaft.position_m[2])) <= .85]
            assert len(supporting) == 2


def test_raising_vehicle_profile_beyond_new_design_range_is_rejected() -> None:
    original = world()
    spatial = original.spatial
    assert spatial is not None
    profiles = tuple(p.model_copy(update={'load_offset_m': (0., 5., 0.)})
        if p.id == 'torpedo' else p for p in spatial.profiles)
    changed = original.model_copy(update={'spatial': spatial.model_copy(update={'profiles': profiles})})

    with pytest.raises(WorldContractError) as caught:
        build_raw_corridor(changed, ROOT)
    assert caught.value.code == 'raw_design_height'


def test_omitting_entire_designed_run_fails_before_clearance_can_report_success() -> None:
    data = corridor()
    geometry = tuple(p for p in data.geometry if p.bed_id != data.runs[1].id)

    with pytest.raises(WorldContractError) as caught:
        validate_design(world(), data.runs, geometry)
    assert caught.value.code == 'raw_geometry'


@pytest.mark.parametrize(('identity', 'radius', 'length'), [
    ('t7:raw:run:miniature:conveyor:0:out:deck', 200., 500.),
    ('t7:raw:run:miniature:conveyor:0:out:foot:0:-1.0', 150., 360.),
])
@pytest.mark.parametrize('boundary', ['report_json', 'design'])
def test_independent_16a5_large_cylinder_cannot_keep_small_box_clearance(
        identity: str, radius: float, length: float, boundary: str) -> None:
    data = corridor()
    mutation = {'shape': 'cylinder', 'radius_m': radius, 'length_m': length, 'axis_m': (0., 0., 1.)}

    with pytest.raises(ValidationError, match='raw_primitive_role_shape'):
        match boundary:
            case 'report_json':
                report = json.loads(data.model_dump_json())
                primitive = next(p for p in report['geometry'] if p['id'] == identity)
                primitive.update(mutation)
                RawCorridor.model_validate_json(json.dumps(report))
            case 'design':
                geometry = tuple(p.model_copy(update=mutation) if p.id == identity else p for p in data.geometry)
                validate_design(world(), data.runs, geometry)


@pytest.mark.parametrize(('field', 'value', 'message'), [
    ('shape', 'box', 'raw_primitive_role_shape'),
    ('role', 'belt_deck', 'raw_primitive_role_shape'),
    ('radius_m', None, 'raw_primitive_cylinder'),
    ('length_m', None, 'raw_primitive_cylinder'),
    ('axis_m', None, 'raw_primitive_cylinder'),
    ('axis_m', (0., 1., 0.), 'raw_primitive_cylinder'),
    ('axis_m', (0., 0., 2.), 'raw_primitive_cylinder'),
    ('radius_m', .31, 'raw_primitive_bounds'),
    ('length_m', 1.5, 'raw_primitive_bounds'),
    ('radius_m', 0., 'greater than 0'),
    ('length_m', -1., 'greater than 0'),
    ('size_m', (.6, 1.4, .6), 'raw_primitive_bounds'),
    ('yaw_rad', float('nan'), 'finite'),
    ('yaw_rad', float('inf'), 'finite'),
    ('radius_m', float('inf'), 'finite'),
    ('length_m', float('nan'), 'finite'),
    ('axis_m', (0., 0., float('inf')), 'finite'),
    ('position_m', (0., float('-inf'), 0.), 'finite'),
    ('size_m', (.6, float('inf'), 1.4), 'finite'),
    ('radius_m', '0.3', 'valid number'),
])
def test_source_dimension_literal_requires_exact_cylinder_render_bounds(
        field: str, value: str | float | tuple[float, float, float] | None, message: str) -> None:
    literal = json.loads('{"id":"source:pulley","bed_id":"source:conveyor","role":"pulley",'
        '"shape":"cylinder","position_m":[9,1.75,0],"size_m":[0.6,0.6,1.4],'
        '"yaw_rad":0,"radius_m":0.3,"length_m":1.4,"axis_m":[0,0,1],"origin":"new_design"}')
    valid = Primitive.model_validate(literal)
    literal[field] = value

    with pytest.raises(ValidationError, match=message):
        Primitive.model_validate(literal)
    assert valid.size_m == (.6, .6, 1.4)


@pytest.mark.parametrize(('field', 'value'), [
    ('radius_m', .3), ('length_m', 1.4), ('axis_m', (0., 0., 1.)),
])
def test_ground_foot_literal_forbids_cylinder_only_properties(
        field: str, value: float | tuple[float, float, float]) -> None:
    literal = json.loads('{"id":"new:foot","bed_id":"new:conveyor","role":"foot",'
        '"shape":"box","position_m":[0,0.15,0],"size_m":[0.6,0.3,0.6],'
        '"yaw_rad":0,"radius_m":null,"length_m":null,"axis_m":null,"origin":"new_design"}')
    literal[field] = value

    with pytest.raises(ValidationError, match='raw_primitive_box'):
        Primitive.model_validate_json(json.dumps(literal))


@pytest.mark.parametrize('damage', [
    'coherent_wrong_role', 'box_radius', 'box_length', 'box_axis',
    'cylinder_radius', 'cylinder_length', 'cylinder_axis', 'cylinder_size',
    'nonfinite_yaw', 'nonfinite_position', 'nonfinite_size', 'nonfinite_radius',
    'nonfinite_length', 'nonfinite_axis',
])
@pytest.mark.parametrize('boundary', ['report_json', 'report_instance', 'design'])
def test_complete_source_bound_report_revalidates_render_geometry(damage: str, boundary: str) -> None:
    data = corridor()
    box = next(p for p in data.geometry if p.role == 'foot')
    cylinder = next(p for p in data.geometry if p.role == 'pulley')
    match damage:
        case 'coherent_wrong_role':
            original = box
            changed = original.model_copy(update={'shape': 'cylinder', 'radius_m': 150.,
                'length_m': 360., 'axis_m': (0., 0., 1.), 'size_m': (300., 300., 360.)})
        case 'box_radius' | 'box_length' | 'box_axis':
            original = box
            updates = {'box_radius': {'radius_m': .3}, 'box_length': {'length_m': 1.4},
                'box_axis': {'axis_m': (0., 0., 1.)}}[damage]
            changed = original.model_copy(update=updates)
        case 'cylinder_radius' | 'cylinder_length' | 'cylinder_axis' | 'cylinder_size':
            original = cylinder
            updates = {'cylinder_radius': {'radius_m': 200.}, 'cylinder_length': {'length_m': 500.},
                'cylinder_axis': {'axis_m': (0., 1., 0.)}, 'cylinder_size': {'size_m': (400., 400., 500.)}}[damage]
            changed = original.model_copy(update=updates)
        case 'nonfinite_yaw' | 'nonfinite_position' | 'nonfinite_size' | 'nonfinite_radius' | 'nonfinite_length' | 'nonfinite_axis':
            original = cylinder
            updates = {'nonfinite_yaw': {'yaw_rad': float('nan')},
                'nonfinite_position': {'position_m': (0., float('inf'), 0.)},
                'nonfinite_size': {'size_m': (.6, float('inf'), 1.4)},
                'nonfinite_radius': {'radius_m': float('inf')},
                'nonfinite_length': {'length_m': float('nan')},
                'nonfinite_axis': {'axis_m': (0., 0., float('inf'))}}[damage]
            changed = original.model_copy(update=updates)
    geometry = tuple(changed if p.id == original.id else p for p in data.geometry)
    report = data.model_copy(update={'geometry': geometry})
    expected = 'finite'
    if damage == 'coherent_wrong_role':
        expected = 'raw_primitive_role_shape'
    elif damage.startswith('box_'):
        expected = 'raw_primitive_box'
    elif damage == 'cylinder_axis':
        expected = 'raw_primitive_cylinder'
    elif damage.startswith('cylinder_'):
        expected = 'raw_primitive_bounds'

    with pytest.raises(ValidationError, match=expected):
        match boundary:
            case 'report_json':
                RawCorridor.model_validate_json(json.dumps(report.model_dump(mode='json'), allow_nan=True))
            case 'report_instance':
                RawCorridor.model_validate(report)
            case 'design':
                validate_design(world(), data.runs, geometry)


def test_whole_report_roundtrip_preserves_source_dimensions_and_unchanged_physical_geometry() -> None:
    data = corridor()

    report = RawCorridor.model_validate_json(data.model_dump_json())
    clearance = validate_design(world(), report.runs, report.geometry)

    assert report == data
    assert clearance.actual_collision_count == 0
    for p in report.geometry:
        if p.shape == 'cylinder':
            assert p.radius_m is not None and p.length_m is not None
            assert p.size_m == (2 * p.radius_m, 2 * p.radius_m, p.length_m)
            assert p.axis_m == (0., 0., 1.)
        else:
            assert p.radius_m is p.length_m is p.axis_m is None
