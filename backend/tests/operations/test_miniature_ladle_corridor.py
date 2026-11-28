"""Behavioral checks for the single owned ladle connector.

User ownership requires one dedicated test file. # noqa: SIZE_OK
"""
import os
import json
import shutil
import struct
from collections.abc import Callable
from dataclasses import replace
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal, assert_never

import pytest

from app.operations.world_contract import FactoryWorld, parse_world
from app.operations.world_types import EntityId, Footprint, Pose, WorldContractError
from tools.factory_world.miniature_caster_geometry import Glb, array, object_value
from tools.factory_world.miniature_layout import draft_miniature
from tools.factory_world.miniature_ladle_corridor import (
    CAST, LF, PINS, LadleCorridor, Scene, build_ladle_corridor, check_clearance,
    create_geometry, decode_scene, inspect_apertures, inspect_geometry, measure_sources, verified_sources,
)
from tools.factory_world.miniature_ladle_station_clearance import StationClearance, qualify_ladle_station_clearance

ROOT = Path(__file__).resolve().parents[3]


@lru_cache(maxsize=1)
def world() -> FactoryWorld:
    return draft_miniature(ROOT).finish()


@lru_cache(maxsize=1)
def scenes() -> tuple[Scene, Scene]:
    return (decode_scene((ROOT / LF / 'extracted.glb').read_bytes(), 'lf-a-ladle-car-source-v2'),
        decode_scene((ROOT / CAST / 'CAST_APPROACH_RETURN.glb').read_bytes(), 'miniature-ladle-transfer'))


@lru_cache(maxsize=1)
def corridor() -> LadleCorridor:
    return build_ladle_corridor(world(), ROOT)


@lru_cache(maxsize=1)
def station_proof() -> StationClearance:
    return qualify_ladle_station_clearance(world(), ROOT)


def test_real_native_dual_rails_match_distinct_planes_bed_seams_and_same_loaded_car() -> None:
    before = world().model_dump_json()
    original = (ROOT / 'shared/factory-world-v2.json').read_bytes()

    data = corridor()

    source = data.source_measurement
    assert source.same_car_mesh_count == 58
    assert source.maximum_same_car_bound_residual_m <= .000002
    assert source.seat_y_m == 2.130000114440918
    assert source.gauge_m == pytest.approx(4.8, abs=1e-7)
    assert [r.top_m for r in source.rails] == [419431 / 8388608, 419429 / 8388608]
    assert data.proof.rail_span_m == 247.
    assert data.proof.bed_span_m == 246.
    assert source.bed_start_x_m == 252.
    assert len(source.wheels) == 8 and len(data.proof.wheel_seam_events) == 48
    assert data.proof.maximum_tie_pitch_m <= 1.5
    assert data.proof.flange_relief_depth_m == pytest.approx(.01, abs=1e-8)
    assert data.proof.cross_section_tested_triangles > 1000
    rails = [p for p in data.geometry if p.role == 'rail']
    for rail, native in zip(rails, source.rails, strict=True):
        assert rail.position_m[0] - rail.size_m[0] / 2 == 251.
        assert rail.position_m[0] + rail.size_m[0] / 2 == 498.
        assert rail.position_m[1] + rail.size_m[1] / 2 == native.top_m
        assert rail.size_m[2] == native.width_m
    assert world().model_dump_json() == before
    assert (ROOT / 'shared/factory-world-v2.json').read_bytes() == original
    assert data.path_admitted is data.physical_admitted is False
    assert data.world_publications == 0
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    _ = (evidence / 'ladle-corridor.json').write_text(data.model_dump_json())
    _ = (evidence / 'ladle-world-before.sha256').write_text(sha256(before.encode()).hexdigest())


@pytest.mark.parametrize(('damage', 'code'), [
    ('gauge', 'ladle_gauge'), ('seam_height', 'ladle_seam_plane'),
    ('rail_gap', 'ladle_rail_gap'), ('missing_rail', 'ladle_rail_roster'),
    ('missing_tie', 'ladle_support'), ('floating_tie', 'ladle_support'),
    ('missing_bearing', 'ladle_ground_bearing'), ('bearing_gap', 'ladle_ground_bearing'),
    ('flattened_relief', 'ladle_bed_relief'), ('outlier', 'ladle_rail_roster'),
    ('axes', 'ladle_geometry_axes'),
])
def test_delivered_geometry_rejects_gauge_seam_support_relief_and_outliers(damage: Literal[
    'gauge', 'seam_height', 'rail_gap', 'missing_rail', 'missing_tie', 'floating_tie',
    'missing_bearing', 'bearing_gap', 'flattened_relief', 'outlier', 'axes'], code: str) -> None:
    data = corridor()
    geometry = list(data.geometry)
    roles = {'gauge': 'rail', 'seam_height': 'rail', 'rail_gap': 'rail', 'missing_rail': 'rail',
        'missing_tie': 'tie', 'floating_tie': 'tie', 'missing_bearing': 'ground_bearing',
        'bearing_gap': 'ground_bearing', 'flattened_relief': 'relieved_bed', 'outlier': 'rail', 'axes': 'rail'}
    parts = [p for p in geometry if p.role == roles[damage]]
    selected = parts[len(parts) // 2]
    index = geometry.index(selected)
    match damage:
        case 'missing_rail' | 'missing_tie' | 'missing_bearing':
            geometry.remove(selected)
        case 'outlier':
            geometry.append(selected.model_copy(update={'id': 'outlier', 'position_m': (1000., 0., 10.)}))
        case 'gauge':
            geometry[index] = selected.model_copy(update={'position_m': (*selected.position_m[:2], selected.position_m[2] + .01)})
        case 'seam_height' | 'floating_tie' | 'bearing_gap':
            x, y, z = selected.position_m
            geometry[index] = selected.model_copy(update={'position_m': (x, y + .000001, z)})
        case 'rail_gap':
            geometry[index] = selected.model_copy(update={'size_m': (selected.size_m[0] - .00008, *selected.size_m[1:])})
        case 'flattened_relief':
            selected = parts[1]
            geometry[geometry.index(selected)] = selected.model_copy(update={'size_m': (selected.size_m[0], .3, selected.size_m[2])})
        case 'axes':
            geometry[index] = selected.model_copy(update={'yaw_rad': .001})
        case _:
            assert_never(damage)

    with pytest.raises(WorldContractError) as caught:
        _ = inspect_geometry(data.source_measurement, tuple(geometry), scenes()[0])
    assert caught.value.code == code


def test_blocked_hall_crossings_are_not_reclassified_as_a_full_geometric_corridor() -> None:
    data = corridor()

    walls = [f for f in data.baseline_clearance if f.kind == 'hall_wall']
    assert [f.bounds_m.min[0] for f in walls] == [307., 467.]
    assert all(f.status == 'BLOCKED' for f in walls)
    forward = [e for e in data.edges if e.direction == 'loaded']
    reverse = [e for e in data.edges if e.direction == 'empty_return']
    assert sum(e.length_m for e in forward) == 267.5
    assert len(forward) == len(reverse) == 5
    for a, b in zip(forward, reverse, strict=True):
        assert a.points_m == tuple(reversed(b.points_m))
        assert a.geometric_status == b.geometric_status
    assert all(e.geometric_status == 'registered_rail_geometry' for e in forward)
    assert not any(f.kind == 'hall_wall' for f in data.clearance)
    assert [a.wall_face_x_m for a in data.apertures] == [307., 467.]
    assert all(a.source_clearance_m == 2. for a in data.apertures)
    assert all(a.clear_bounds_m.max[2] - a.clear_bounds_m.min[2] == pytest.approx(10.002) for a in data.apertures)
    assert all(a.existing_openings[0].position_m[2] == -20. and a.existing_openings[0].width_m == 20.
        and a.existing_openings[0].height_m == 8. for a in data.apertures)
    assert forward[2].geometric_status == 'registered_rail_geometry'
    assert forward[2].points_m[0][0] == pytest.approx(315.0410001, abs=2e-6)
    assert forward[2].points_m[1][0] == pytest.approx(458.9590004, abs=2e-6)
    assert {n.id for n in data.native_legs} == {
        'lf-a-ladle-car-source-v2:home-extracted', 'CAST_APPROACH_RETURN:arrival-pickup',
        'CAST_APPROACH_RETURN:pickup-stand'}
    transfer = data.native_legs[-1]
    assert len(transfer.points_m) == 4
    assert transfer.points_m[0] == (522., 2.130000114440918, 10.)
    assert transfer.points_m[-1] == (538.4499998092651, 7.300000190734863, 10.)
    assert transfer.points_m[1][0] == transfer.points_m[0][0]
    assert transfer.points_m[2][1] == transfer.points_m[1][1]
    assert {p.role for p in data.ports} == {'extracted', 'arrival'}
    assert all(p.socket_id != 'work' and p.form == 'LIQUID_STEEL' for p in data.ports)
    assert len(data.source_connection_ids) == 10
    assert all(s.endswith(':005') for s in data.source_connection_ids)
    assert not any('bloom' in s or 'billet' in s for s in data.source_connection_ids)


@pytest.mark.parametrize('thickness', [.3, .00000008])
def test_real_site_obstruction_is_reported_even_between_clear_endpoint_poses(thickness: float) -> None:
    data = corridor()
    obstacle = Footprint(id=EntityId('fp:ladle-mid-panel'), owner_id=EntityId('ladle-mid-panel'),
        pose=Pose(position=(380., 3., 10.), yaw_rad=.2), size_m=(thickness, 1., 1.))
    damaged = world().model_copy(update={'footprints': (*world().footprints, obstacle)})

    findings = check_clearance(damaged, data.source_measurement, data.geometry)

    assert any(f.reference_id == obstacle.id and f.status == 'BLOCKED' for f in findings)


@pytest.mark.parametrize(('damage', 'code'), [
    ('lf_pose', 'ladle_world_registration'), ('caster_pose', 'ladle_world_registration'),
    ('liquid_solid_port', 'ladle_liquid_solid_port'), ('original_world', 'ladle_world_registration'),
])
def test_wrong_placement_original_world_and_solid_work_port_cannot_bind_liquid_corridor(damage: Literal[
    'lf_pose', 'caster_pose', 'liquid_solid_port', 'original_world'], code: str) -> None:
    good = world()
    bad = good
    match damage:
        case 'lf_pose' | 'caster_pose':
            owner_id = 'LF-A' if damage == 'lf_pose' else 'CAST-SLAB'
            bad = good.model_copy(update={'owners': tuple(o.model_copy(update={'pose': Pose(
                position=o.pose.position, yaw_rad=.001)}) if o.id == owner_id else o for o in good.owners)})
        case 'liquid_solid_port':
            bad = good.model_copy(update={'ports': tuple(p.model_copy(update={'modes': ('ladle',)})
                if p.owner_id == 'CAST-SLAB' and p.socket_id == 'work' else p for p in good.ports)})
        case 'original_world':
            bad = parse_world((ROOT / 'shared/factory-world-v2.json').read_text())
        case _:
            assert_never(damage)

    with pytest.raises(WorldContractError) as caught:
        _ = build_ladle_corridor(bad, ROOT)
    assert caught.value.code == code


def test_original_hash_change_is_rejected_before_source_decode() -> None:
    with TemporaryDirectory(dir=os.environ['TMPDIR']) as directory:
        root = Path(directory)
        for relative in PINS:
            destination = root / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            _ = shutil.copyfile(ROOT / relative, destination)
        target = root / CAST / 'CAST_APPROACH_RETURN.glb'
        _ = target.write_bytes(target.read_bytes() + b' ')

        with pytest.raises(WorldContractError) as caught:
            _ = verified_sources(root)
        assert caught.value.code == 'ladle_source_hash'


@pytest.mark.parametrize('damage', ['yaw', 'scale', 'origin'])
def test_incompatible_source_transform_is_rejected_even_before_geometry_measurement(damage: Literal['yaw', 'scale', 'origin']) -> None:
    raw = (ROOT / LF / 'extracted.glb').read_bytes()
    glb = Glb.read(raw)
    root = next(object_value(n) for n in array(glb.document.get('nodes')) if object_value(n).get('name') == 'root')
    match damage:
        case 'yaw':
            root['rotation'] = [0., .01, 0., .99995]
        case 'scale':
            root['scale'] = [2., 2., 2.]
        case 'origin':
            root['translation'] = [1., 0., 0.]
        case _:
            assert_never(damage)
    document = json.dumps(glb.document).encode()
    document += b' ' * (-len(document) % 4)
    binary = glb.binary + b'\0' * (-len(glb.binary) % 4)
    changed = struct.pack('<III', 0x46546C67, 2, 28 + len(document) + len(binary))
    changed += struct.pack('<II', len(document), 0x4E4F534A) + document
    changed += struct.pack('<II', len(binary), 0x004E4942) + binary

    with pytest.raises(WorldContractError) as caught:
        _ = decode_scene(changed, 'lf-a-ladle-car-source-v2')
    assert caught.value.code == 'ladle_source_transform'


def test_variable_length_geometry_uses_actual_native_end_faces_without_scaling_car() -> None:
    source = corridor().source_measurement
    rails = tuple(r.model_copy(update={'cast_bounds_m': r.cast_bounds_m.model_copy(update={
        'min': (r.cast_bounds_m.min[0] + 37.25, *r.cast_bounds_m.min[1:]),
        'max': (r.cast_bounds_m.max[0] + 37.25, *r.cast_bounds_m.max[1:])})}) for r in source.rails)
    extended = source.model_copy(update={'rails': rails, 'bed_end_x_m': source.bed_end_x_m + 37.25,
        'cast_arrival_m': (source.cast_arrival_m[0] + 37.25, *source.cast_arrival_m[1:])})

    geometry = create_geometry(extended)
    proof = inspect_geometry(extended, geometry, scenes()[0])

    assert proof.rail_span_m == 284.25
    assert proof.bed_span_m == 283.25
    assert proof.maximum_tie_pitch_m <= 1.5
    assert [p.size_m[2] for p in geometry if p.role == 'rail'] == [r.width_m for r in source.rails]


@pytest.mark.parametrize('damage', ['body', 'liquid'])
def test_same_car_binding_rejects_interior_shape_substitution_and_wrong_material(damage: Literal['body', 'liquid']) -> None:
    lf, caster = scenes()
    bad = caster
    match damage:
        case 'body':
            meshes = list(caster.meshes)
            original = next(m for m in meshes if m.name == 'car_seat')
            vertices = list(original.vertices)
            x, y, z = vertices[len(vertices) // 2]
            vertices[len(vertices) // 2] = (x + .001, y, z)
            meshes[meshes.index(original)] = replace(original, vertices=tuple(vertices))
            bad = replace(caster, meshes=tuple(meshes))
        case 'liquid':
            bad = replace(caster, load={**caster.load, 'material_form': 'SLAB'})
        case _:
            assert_never(damage)

    with pytest.raises(WorldContractError) as caught:
        _ = measure_sources(lf, bad, (ROOT / LF / 'source-geometry.json').read_bytes())
    assert caught.value.code == {'body': 'ladle_same_car', 'liquid': 'ladle_liquid_identity'}[damage]


def test_actual_foreign_road_sweep_blocks_loaded_travel_and_nearby_foundation() -> None:
    good = world()
    assert good.spatial is not None
    segment = next(s for s in good.segments if s.mode == 'road')
    policy = next(p for p in good.spatial.segment_policies if p.segment_id == segment.id)
    crossing = segment.model_copy(update={'id': 'ladle-road-test', 'points': ((380., 0., 4.), (380., 0., 16.))})
    spatial = good.spatial.model_copy(update={'segment_policies': (*good.spatial.segment_policies,
        policy.model_copy(update={'id': 'policy:ladle-road-test', 'segment_id': crossing.id}))})
    bad = good.model_copy(update={'segments': (*good.segments, crossing), 'spatial': spatial})

    data = build_ladle_corridor(bad, ROOT)

    assert any(f.kind == 'profile_crossing' and 'ladle-road-test' in f.reference_id and f.status == 'BLOCKED'
        for f in data.clearance)
    assert next(e for e in data.edges if e.id.endswith(':loaded:2')).geometric_status == 'blocked'


def test_source_flange_relief_cannot_be_replaced_with_solid_bed_even_with_matching_gauge() -> None:
    source = corridor().source_measurement
    changed = source.model_copy(update={'bed_section_yz_m': tuple((lo, hi, bottom, 0.)
        for lo, hi, bottom, _ in source.bed_section_yz_m)})
    geometry = create_geometry(changed)

    with pytest.raises(WorldContractError) as caught:
        _ = inspect_geometry(changed, geometry, scenes()[0])
    assert caught.value.code == 'ladle_native_bed'


def test_actual_car_mesh_intrusion_is_rejected_by_continuous_track_section() -> None:
    data = corridor()
    lf = scenes()[0]
    meshes = list(lf.meshes)
    original = next(m for m in meshes if m.name == 'main_underframe')
    vertices = tuple((x, y - 1.3, z) for x, y, z in original.vertices)
    meshes[meshes.index(original)] = replace(original, vertices=vertices)
    bad = replace(lf, meshes=tuple(meshes))

    with pytest.raises(WorldContractError) as caught:
        _ = inspect_geometry(data.source_measurement, data.geometry, bad)
    assert caught.value.code == 'ladle_track_swept_collision'


def test_buried_obstruction_blocks_edge_even_below_moving_body() -> None:
    good = world()
    obstacle = Footprint(id=EntityId('fp:buried-ladle-obstruction'), owner_id=EntityId('buried-ladle-obstruction'),
        pose=Pose(position=(385., -.6, 10.), yaw_rad=0.), size_m=(.1, .1, .1))
    bad = good.model_copy(update={'footprints': (*good.footprints, obstacle)})

    data = build_ladle_corridor(bad, ROOT)

    middle = next(e for e in data.edges if e.id.endswith(':loaded:2'))
    assert middle.geometric_status == 'blocked' and obstacle.id in middle.obstruction_ids


@pytest.mark.parametrize('owner_id', ['LF-A', 'CAST-SLAB'])
def test_foreign_80um_panel_cannot_inherit_pending_from_station_owner(owner_id: str) -> None:
    good = world()
    panel = Footprint(id=EntityId('fp:station-owner-alias-panel'), owner_id=EntityId(owner_id),
        pose=Pose(position=(385., 2., 10.), yaw_rad=0.), size_m=(.00008, 1., 1.))
    bad = good.model_copy(update={'footprints': (*good.footprints, panel)})

    data = build_ladle_corridor(bad, ROOT)

    finding = next(f for f in data.clearance if f.reference_id == panel.id)
    assert finding.status == 'BLOCKED'
    middle = [e for e in data.edges if e.id.endswith((':loaded:2', ':empty_return:2'))]
    assert len(middle) == 2
    assert all(e.geometric_status == 'blocked' and panel.id in e.obstruction_ids for e in middle)


@pytest.mark.parametrize('owner_id', ['LF-A', 'CAST-SLAB'])
def test_moved_original_station_footprint_cannot_keep_native_attribution(owner_id: str) -> None:
    good = world()
    original = next(f for f in good.footprints if f.id == 'fp:' + owner_id)
    moved = original.model_copy(update={'pose': Pose(position=(385., 2., 10.), yaw_rad=0.)})
    bad = good.model_copy(update={'footprints': tuple(moved if f.id == moved.id else f for f in good.footprints)})

    data = build_ladle_corridor(bad, ROOT)

    finding = next(f for f in data.clearance if f.reference_id == moved.id)
    assert finding.status == 'BLOCKED'
    assert all(e.geometric_status == 'blocked' and moved.id in e.obstruction_ids
        for e in data.edges if e.id.endswith((':loaded:2', ':empty_return:2')))


@pytest.mark.parametrize('clearance_m', [.02, .000001])
def test_spoofed_named_ladle_profile_cannot_shrink_original_two_metre_clearance(clearance_m: float) -> None:
    good = world()
    assert good.spatial is not None
    spatial = good.spatial.model_copy(update={'profiles': tuple(p.model_copy(update={'clearance_m': clearance_m})
        if p.id == 'ladle-car' else p for p in good.spatial.profiles)})
    bad = good.model_copy(update={'spatial': spatial})

    with pytest.raises(WorldContractError) as caught:
        _ = build_ladle_corridor(bad, ROOT)
    assert caught.value.code == 'ladle_aperture_profile'


def test_registered_native_terminals_prove_continuous_geometry_but_keep_operational_clearance_pending() -> None:
    data = build_ladle_corridor(world(), ROOT, station_clearance=station_proof())

    assert data.geometric_status == 'continuous_geometric_path_proven'
    assert sum(e.length_m for e in data.edges if e.direction == 'loaded') == 267.5
    assert all(e.geometric_status == 'registered_rail_geometry' for e in data.edges)
    assert not any(f.reference_id in ('fp:LF-A', 'fp:CAST-SLAB') for f in data.clearance)
    assert data.source_measurement.lf_registration == 'source_registered_draft_design'
    assert 'LF_registration_approval' not in data.pending_gates
    assert 'operational_clearance_pending' in data.pending_gates
    assert 'fixture_100000kg_exceeds_LF_60000kg' in data.pending_gates
    assert data.path_admitted is data.physical_admitted is False
    assert data.world_publications == 0
    assert any(f.kind == 'hall_wall' and f.status == 'BLOCKED' for f in data.baseline_clearance)
    qualification = data.station_qualification
    assert qualification is not None and qualification.geometric_path_connected
    assert qualification.operational_clearance_witness.measured_distance_m == pytest.approx(1.9278790320933117, abs=1e-8)
    assert qualification.operational_clearance_witness.source_policy_minimum_m == 2.
    assert qualification.reverse_custody_admitted is False
    assert qualification.lf_station_state == 'released_extracted_frame73'
    assert qualification.cast_station_state == 'initial_supported_frame1'
    assert LadleCorridor.model_validate_json(data.model_dump_json()) == data
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    _ = (evidence / 'ladle-corridor-qualified.json').write_text(data.model_dump_json())


def test_supplied_station_evidence_is_always_rechecked_by_internal_source_qualifier() -> None:
    forged = station_proof().model_copy(update={'limitations': ('FORGED_CALLBACK_AUTHORITY',)})
    with pytest.raises(WorldContractError) as caught:
        _ = build_ladle_corridor(world(), ROOT, station_clearance=forged)
    assert caught.value.code == 'ladle_station_evidence'


@pytest.mark.parametrize('spoof_filename', [False, True], ids=['foreign_file', 'canonical_filename'])
def test_foreign_callback_cannot_echo_forged_station_proof_as_its_own_authority(spoof_filename: bool) -> None:
    forged = station_proof().model_copy(update={'registrations': ()})

    def foreign_qualifier(_world: FactoryWorld, _root: Path) -> StationClearance:
        return forged

    if spoof_filename:
        foreign_qualifier.__code__ = foreign_qualifier.__code__.replace(
            co_filename=str(ROOT / 'tools/factory_world/miniature_ladle_station_clearance.py'))
    public_entry: Callable[..., LadleCorridor] = build_ladle_corridor
    with pytest.raises(TypeError, match='unexpected keyword argument.*station_qualifier'):
        _ = public_entry(world(), ROOT, station_clearance=forged, station_qualifier=foreign_qualifier)


@pytest.mark.parametrize('damage', ['world', 'geometry', 'source_ids', 'terminal_range', 'anchor', 'admission'])
def test_station_ingestion_rejects_counterfeit_or_incompatible_proof(damage: Literal[
    'world', 'geometry', 'source_ids', 'terminal_range', 'anchor', 'admission']) -> None:
    proof = station_proof()
    bad = proof
    match damage:
        case 'world':
            bad = proof.model_copy(update={'world_sha256': '0' * 64})
        case 'geometry':
            bad = proof.model_copy(update={'corridor_geometry_sha256': '0' * 64})
        case 'source_ids':
            bad = proof.model_copy(update={'source_connection_ids': (*proof.source_connection_ids, 'connection:bloom:005')})
        case 'terminal_range':
            terminal = proof.terminals[0]
            bad = proof.model_copy(update={'terminals': (terminal.model_copy(update={
                'end_vessel_pose': Pose(position=(509., 2.130000114440918, 10.), yaw_rad=0.)}), *proof.terminals[1:])})
        case 'anchor':
            registration = proof.registrations[0]
            bad = proof.model_copy(update={'registrations': (registration.model_copy(update={
                'maximum_vertex_residual_m': .1}), *proof.registrations[1:])})
        case 'admission':
            bad = proof.model_copy(update={'path_admitted': True})
        case _:
            assert_never(damage)

    with pytest.raises(WorldContractError) as caught:
        _ = build_ladle_corridor(world(), ROOT, station_clearance=bad)
    assert caught.value.code == 'ladle_station_evidence'


@pytest.mark.parametrize('panel_y_m', [2., -.6], ids=['body', 'buried_bearing'])
def test_proven_terminal_replacement_keeps_foreign_station_owner_panel_blocked(panel_y_m: float) -> None:
    good = world()
    panel = Footprint(id=EntityId('fp:qualified-station-foreign-panel'), owner_id=EntityId('LF-A'),
        pose=Pose(position=(385., panel_y_m, 10.), yaw_rad=0.), size_m=(.00008, .1, 1.))
    bad = good.model_copy(update={'footprints': (*good.footprints, panel)})
    station = qualify_ladle_station_clearance(bad, ROOT)

    data = build_ladle_corridor(bad, ROOT, station_clearance=station)

    assert data.geometric_status == 'station_qualified_geometry_blocked_site'
    assert data.station_qualification is not None and not data.station_qualification.geometric_path_connected
    assert not any(f.reference_id in ('fp:LF-A', 'fp:CAST-SLAB') for f in data.clearance)
    assert any(f.reference_id == panel.id and f.status == 'BLOCKED' for f in data.clearance)
    assert all(e.geometric_status == 'blocked' and panel.id in e.obstruction_ids
        for e in data.edges if e.id.endswith((':loaded:2', ':empty_return:2')))
    assert 't7:ladle:LF-A:CAST-SLAB:loaded:2' not in data.station_qualification.proven_forward_edge_ids


@pytest.mark.parametrize('damage', ['moved', 'undersized', 'wrong_mode', 'original_opening', 'missing_wall', 'solid_panel'])
def test_aperture_registration_and_real_split_solids_refuse_false_wall_clearance(damage: Literal[
    'moved', 'undersized', 'wrong_mode', 'original_opening', 'missing_wall', 'solid_panel']) -> None:
    data = corridor()
    apertures = list(data.apertures)
    geometry = list(data.geometry)
    a = apertures[0]
    match damage:
        case 'moved':
            apertures[0] = a.model_copy(update={'wall_face_x_m': 308.})
        case 'undersized':
            apertures[0] = a.model_copy(update={'clear_bounds_m': a.clear_bounds_m.model_copy(update={
                'max': (*a.clear_bounds_m.max[:2], 12.99)})})
        case 'wrong_mode':
            apertures[0] = a.model_copy(update={'mode': 'roller'})
        case 'original_opening':
            apertures[0] = a.model_copy(update={'existing_openings': ()})
        case 'missing_wall':
            geometry.remove(next(p for p in geometry if p.role == 'wall'))
        case 'solid_panel':
            original = next(p for p in geometry if p.role == 'wall')
            geometry[geometry.index(original)] = original.model_copy(update={
                'position_m': (306.85, 3., 10.), 'size_m': (.3, 1., 1.)})
        case _:
            assert_never(damage)

    with pytest.raises(WorldContractError) as caught:
        inspect_apertures(world(), data.source_measurement, data.source_connection_ids, tuple(apertures), tuple(geometry))
    assert caught.value.code in ('ladle_aperture_registration', 'ladle_aperture_roster', 'ladle_aperture_solid')
