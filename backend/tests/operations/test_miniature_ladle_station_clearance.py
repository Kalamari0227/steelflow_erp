"""Behavioral regression coverage for the owned exact-source terminal qualifier.

The requested single dedicated test file contains the source mutations.
# noqa: SIZE_OK
"""
import copy
import json
import os
import shutil
import struct
from dataclasses import replace
from functools import lru_cache
from hashlib import sha256
from math import cos, sin
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal, assert_never

import pytest
from pydantic import JsonValue

from app.operations.world_contract import FactoryWorld
from app.operations.world_types import EntityId, Footprint, Point, Pose, WorldContractError
from tools.factory_world.miniature_caster_geometry import Glb, array, json_object, object_value, point
from tools.factory_world.miniature_ladle_corridor import (
    CAST, LF, LadleCorridor, Primitive, Scene, build_ladle_corridor, decode_scene,
)
from tools.factory_world.miniature_ladle_station_clearance import (
    END, LF_SCRIPT, MANIFEST, ORIGINAL_CAST, ORIGINAL_LF, PINS, START, AuthoredOffsets,
    StationClearance, TerminalMotion, assess_terminal, authored_cast_frame, authored_offsets,
    bed_separation, offset_point, original_asset, qualify_ladle_station_clearance, register_cast, register_lf, source_inputs,
)
from tools.factory_world.miniature_layout import draft_miniature
from tools.factory_world.miniature_roller_links import NativeAsset, NativeMesh, bounds

ROOT = Path(__file__).resolve().parents[3]


@lru_cache(maxsize=1)
def world() -> FactoryWorld:
    return draft_miniature(ROOT).finish()


@lru_cache(maxsize=1)
def corridor() -> LadleCorridor:
    return build_ladle_corridor(world(), ROOT)


@lru_cache(maxsize=1)
def scenes() -> tuple[Scene, Scene]:
    return (decode_scene((ROOT / LF / 'extracted.glb').read_bytes(), 'lf-a-ladle-car-source-v2'),
        decode_scene((ROOT / CAST / 'CAST_APPROACH_RETURN.glb').read_bytes(), 'miniature-ladle-transfer'))


@lru_cache(maxsize=1)
def originals() -> tuple[NativeAsset, NativeAsset, AuthoredOffsets]:
    manifest = json_object((ROOT / MANIFEST).read_bytes())
    assets = tuple(next(object_value(a) for a in array(manifest['assets'])
        if object_value(a)['placement_ids'] == ['equipment:' + owner])
        for owner in ('LF-A', 'CAST-SLAB'))
    glb = Glb.read((ROOT / ORIGINAL_LF).read_bytes())
    lift = next(object_value(n) for n in array(glb.document['nodes']) if object_value(n)['name'] == 'electrode_lift')
    return (original_asset((ROOT / ORIGINAL_LF).read_bytes(), assets[0]),
        original_asset((ROOT / ORIGINAL_CAST).read_bytes(), assets[1]),
        authored_offsets((ROOT / LF_SCRIPT).read_bytes(), point(lift['translation'])[1]))


@lru_cache(maxsize=1)
def qualification() -> StationClearance:
    return qualify_ladle_station_clearance(world(), ROOT)


def motion(index: int) -> TerminalMotion:
    owner = 'LF-A' if index == 0 else 'CAST-SLAB'
    return TerminalMotion(owner_id=owner, world_from_native=Pose(
        position=(230.5, 0., 10.) if index == 0 else (530., 0., 10.), yaw_rad=0.),
        start_vessel_m=START, end_vessel_m=END,
        footprint=next(f for f in world().footprints if f.owner_id == owner))


def shifted(mesh: NativeMesh, delta: Point) -> NativeMesh:
    vertices = tuple(offset_point(v, delta) for v in mesh.vertices)
    return replace(mesh, vertices=vertices, bounds=bounds(vertices))


def test_exact_sources_prove_both_continuous_terminal_sweeps_without_world_or_hardware_admission() -> None:
    before = world().model_dump_json()
    shared = (ROOT / 'shared/factory-world-v2.json').read_bytes()

    result = qualification()

    assert result.geometric_status == 'local_geometric_car_travel_proven'
    assert result.remaining_findings == ()
    assert len(result.proven_forward_edge_ids) == 5
    assert result.world_sha256 == sha256(before.encode()).hexdigest()
    assert [t.continuous_distance_m for t in result.terminals] == [267.5, 267.5]
    assert [t.broadphase_pair_count for t in result.terminals] == [4466, 13630]
    assert [t.aabb_separated_pair_count for t in result.terminals] == [4462, 13626]
    assert [len(t.positive_aabb_candidates) for t in result.terminals] == [4, 4]
    for terminal in result.terminals:
        assert terminal.minimum_flange_bed_clearance_m == pytest.approx(.00999990850687027, abs=1e-12)
        assert terminal.start_vessel_pose == Pose(position=START, yaw_rad=0.)
        assert terminal.end_vessel_pose == Pose(position=END, yaw_rad=0.)
        assert terminal.start_car_pose.position[1] == .029999999329447746
        assert terminal.minimum_wheel_support_margin_m > 0.
        assert len(terminal.wheel_contacts) == 8
        assert abs(terminal.seat_contact.gap_m) < 1e-6
        assert len(terminal.seat_contact.supported_native_vertices_world_m) == 4
        assert terminal.gauge_m == pytest.approx(4.8, abs=1e-7)
        assert terminal.footprint_pin.whole_footprint_cleared is False
        assert terminal.footprint_pin.world_sha256 == result.world_sha256
        assert terminal.footprint_pin.attributed_intersection_bounds_m.max[0] < 519.
        assert 'contained_load' in terminal.moving_mesh_ids
    assert result.terminals[0].moving_mesh_ids == result.terminals[1].moving_mesh_ids
    assert result.loaded_assembly.moving_mesh_ids == result.terminals[0].moving_mesh_ids
    assert result.loaded_assembly.maximum_corresponding_vertex_residual_m < 3e-6
    assert result.loaded_assembly.fixture_mass_kg == 100000
    assert result.loaded_assembly.custody_admitted is False
    assert result.path_admitted is result.physical_admitted is False
    assert result.world_publications == 0
    assert world().model_dump_json() == before
    assert (ROOT / 'shared/factory-world-v2.json').read_bytes() == shared
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    _ = (evidence / 'ladle-station-clearance.json').write_text(result.model_dump_json(indent=2))


def test_registered_frames_use_authored_changes_and_independent_stationary_vertical_datums() -> None:
    lf, caster = qualification().registrations

    assert lf.retained_mesh_count == 58 and lf.corresponding_vertex_mesh_count == 54
    assert lf.horizontal_double_area_m2 == pytest.approx(.814756718766505, abs=1e-12)
    deltas = {a.source_id: a.authored_delta_m for a in lf.anchors}
    assert deltas['graphite_electrode_0'][1] == pytest.approx(5.56, abs=2e-7)
    assert deltas['lf_service_deck'] == (0., 0., 2.)
    assert deltas['lf_service_ladder_landing'] == (0., 0., 2.)
    assert deltas['control_cabinet'] == (0., 0., -1.)
    assert lf.maximum_vertex_residual_m < 3e-6
    assert lf.independent_vertical_datum_residual_m < 1e-7
    assert caster.corresponding_vertex_mesh_count == caster.retained_mesh_count == 195
    assert caster.original_to_variant == Pose(position=(12., 0., 0.), yaw_rad=0.)
    assert caster.maximum_vertex_residual_m < 3e-6
    assert lf.world_from_original.position == (230.5, 0., 10.)
    assert caster.world_from_original.position == (542., 0., 10.)
    assert caster.world_from_variant.position == (530., 0., 10.)


@pytest.mark.parametrize('damage', ('yaw', 'mirror_x', 'mirror_z', 'scale_xz', 'scale_y', 'roll', 'pitch', 'position_y'))
def test_lf_registration_rejects_incorrect_orientation_scale_handedness_and_elevation(damage: Literal[
        'yaw', 'mirror_x', 'mirror_z', 'scale_xz', 'scale_y', 'roll', 'pitch', 'position_y']) -> None:
    original, _caster, offsets = originals()
    scene = scenes()[0]
    meshes: list[NativeMesh] = []
    for mesh in scene.meshes:
        vertices: list[Point] = []
        for x, y, z in mesh.vertices:
            match damage:
                case 'yaw':
                    x, z = z, -x
                case 'mirror_x':
                    x = -x
                case 'mirror_z':
                    z = -z
                case 'scale_xz':
                    x, z = x * 1.001, z * 1.001
                case 'scale_y':
                    y *= 1.001
                case 'roll':
                    y, z = y * cos(.001) - z * sin(.001), y * sin(.001) + z * cos(.001)
                case 'pitch':
                    x, y = x * cos(.001) - y * sin(.001), x * sin(.001) + y * cos(.001)
                case 'position_y':
                    y += .00001
                case _:
                    assert_never(damage)
            vertices.append((x, y, z))
        meshes.append(replace(mesh, vertices=tuple(vertices), bounds=bounds(tuple(vertices))))

    with pytest.raises(WorldContractError) as caught:
        _ = register_lf(original, replace(scene, meshes=tuple(meshes)), offsets)
    assert caught.value.code in ('station_lf_handedness', 'station_lf_orientation_scale', 'station_lf_registration_residual')


@pytest.mark.parametrize(('name', 'delta'), (
    ('graphite_electrode_0', (.00001, 0., 0.)), ('graphite_electrode_2', (0., .00001, 0.)),
    ('lf_service_deck', (0., .00001, 0.)), ('lf_service_ladder_landing', (.00001, 0., 0.)),
    ('control_cabinet', (0., 0., .00001)),
))
def test_one_moved_electrode_or_stationary_datum_cannot_be_fitted_away(name: str, delta: Point) -> None:
    original, _caster, offsets = originals()
    scene = scenes()[0]
    changed = replace(scene, meshes=tuple(shifted(m, delta) if m.name == name else m for m in scene.meshes))

    with pytest.raises(WorldContractError) as caught:
        _ = register_lf(original, changed, offsets)
    assert caught.value.code in ('station_lf_orientation_scale', 'station_lf_registration_residual')


def test_relabelled_electrode_triangle_reverses_handedness_and_fails() -> None:
    original, _caster, offsets = originals()
    scene = scenes()[0]
    names = {'graphite_electrode_1': 'graphite_electrode_2', 'graphite_electrode_2': 'graphite_electrode_1'}
    changed = replace(scene, meshes=tuple(replace(m, name=names.get(m.name, m.name)) for m in scene.meshes))

    with pytest.raises(WorldContractError) as caught:
        _ = register_lf(original, changed, offsets)
    assert caught.value.code == 'station_lf_handedness'


def repack(glb: Glb, document: dict[str, JsonValue]) -> bytes:
    raw = json.dumps(document, separators=(',', ':')).encode()
    raw += b' ' * (-len(raw) % 4)
    binary = glb.binary + b'\0' * (-len(glb.binary) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 28 + len(raw) + len(binary))
        + struct.pack('<II', len(raw), 0x4e4f534a) + raw
        + struct.pack('<II', len(binary), 0x004e4942) + binary)


@pytest.mark.parametrize(('field', 'value'), (
    ('translation', [0., .001, 0.]), ('rotation', [0., 1., 0., 0.]), ('scale', [-1., 1., 1.]),
))
def test_original_gltf_root_transform_must_match_its_bound_native_manifest(field: str, value: list[float]) -> None:
    manifest = json_object((ROOT / MANIFEST).read_bytes())
    asset = next(object_value(a) for a in array(manifest['assets'])
        if object_value(a)['placement_ids'] == ['equipment:LF-A'])
    glb = Glb.read((ROOT / ORIGINAL_LF).read_bytes())
    document = copy.deepcopy(glb.document)
    node = next(object_value(n) for n in array(document['nodes']) if object_value(n)['name'] == 'root')
    node[field] = list[JsonValue](value)

    with pytest.raises(WorldContractError) as caught:
        _ = original_asset(repack(glb, document), asset)
    assert caught.value.code == 'roller_source_transform'


@pytest.mark.parametrize('index', (0, 1), ids=('LF', 'CAST'))
@pytest.mark.parametrize('damage', ('equal', 'reverse', 'wrong_end', 'yaw', 'wrong_height'))
def test_outward_motion_requires_exact_distinct_terminal_poses_and_forward_orientation(index: int,
        damage: Literal['equal', 'reverse', 'wrong_end', 'yaw', 'wrong_height']) -> None:
    selected = motion(index)
    match damage:
        case 'equal':
            selected = selected.model_copy(update={'end_vessel_m': START})
        case 'reverse':
            selected = selected.model_copy(update={'start_vessel_m': END, 'end_vessel_m': START})
        case 'wrong_end':
            selected = selected.model_copy(update={'world_from_native': motion(1 - index).world_from_native})
        case 'yaw':
            selected = selected.model_copy(update={'world_from_native': selected.world_from_native.model_copy(update={'yaw_rad': .001})})
        case 'wrong_height':
            selected = selected.model_copy(update={'start_vessel_m': (START[0], START[1] + .00001, START[2])})
        case _:
            assert_never(damage)

    with pytest.raises(WorldContractError) as caught:
        _ = assess_terminal(scenes()[index], selected, corridor())
    assert caught.value.code == 'station_motion_frame'


@pytest.mark.parametrize('index', (0, 1), ids=('LF', 'CAST'))
@pytest.mark.parametrize('damage', ('flange_down', 'flange_side', 'bed_flat', 'bed_protrusion'))
def test_real_flange_triangles_and_all_native_bed_sides_reject_future_intrusions(index: int,
        damage: Literal['flange_down', 'flange_side', 'bed_flat', 'bed_protrusion']) -> None:
    scene = scenes()[index]
    flange = next(m for m in scene.meshes if m.name == 'bogie_rotation_flange0_2.4000000000000004')
    bed = next(m for m in scene.meshes if m.name == ('lf_rail_bed' if index == 0 else 'cast_approach_rail_bed'))
    match damage:
        case 'flange_down':
            flange = shifted(flange, (0., -.0101, 0.))
        case 'flange_side':
            flange = shifted(flange, (0., -.00008, .005))
        case 'bed_flat':
            vertices = tuple((x, 0. if -.02 < y < 0. else y, z) for x, y, z in bed.vertices)
            bed = replace(bed, vertices=vertices, bounds=bounds(vertices))
        case 'bed_protrusion':
            vertices = ((bed.vertices[0][0] + .001, *bed.vertices[0][1:]), *bed.vertices[1:])
            bed = replace(bed, vertices=vertices, bounds=bounds(vertices))
        case _:
            assert_never(damage)

    with pytest.raises(WorldContractError) as caught:
        _ = bed_separation(flange, bed)
    assert caught.value.code in ('station_native_swept_collision', 'station_bed_clearance', 'station_bed_extrusion')


@pytest.mark.parametrize(('owner', 'y', 'z', 'size'), (
    ('LF-A', 1.5, 10., (.00008, .1, .1)), ('CAST-SLAB', 1.5, 10., (.00008, .1, .1)),
    ('LF-A', .001, 12.30, (.00008, .0002, .005)), ('CAST-SLAB', .001, 12.30, (.00008, .0002, .005)),
    ('LF-A', -.60, 10., (.00008, .01, .01)), ('LF-A', 6.5, 10., (.00008, .01, .01)),
))
def test_thin_body_flange_foundation_and_clearance_obstacles_cannot_spoof_station_ownership(
        owner: str, y: float, z: float, size: Point) -> None:
    panel = Footprint(id=EntityId('fp:spoof-panel'), owner_id=EntityId(owner),
        pose=Pose(position=(385., y, z), yaw_rad=0.), size_m=size)
    changed = world().model_copy(update={'footprints': (*world().footprints, panel)})

    result = qualify_ladle_station_clearance(changed, ROOT)

    assert result.geometric_status == 'blocked'
    assert any(f.reference_id == panel.id and f.status == 'BLOCKED' for f in result.remaining_findings)
    middle = next(e.id for e in corridor().edges if e.direction == 'loaded' and e.points_m[0][0] < 385. < e.points_m[1][0])
    assert middle not in result.proven_forward_edge_ids
    assert result.world_sha256 != qualification().world_sha256


@pytest.mark.parametrize('damage', ('move', 'resize', 'rename_owner'))
def test_original_station_envelope_pin_cannot_authorize_a_changed_solid(damage: Literal['move', 'resize', 'rename_owner']) -> None:
    selected = next(f for f in world().footprints if f.id == 'fp:LF-A')
    match damage:
        case 'move':
            changed = selected.model_copy(update={'pose': Pose(position=(385., 2., 10.), yaw_rad=0.)})
        case 'resize':
            changed = selected.model_copy(update={'size_m': (500., 24., 24.)})
        case 'rename_owner':
            changed = selected.model_copy(update={'owner_id': 'CAST-SLAB'})
        case _:
            assert_never(damage)
    candidate = world().model_copy(update={'footprints': tuple(changed if f.id == selected.id else f for f in world().footprints)})

    with pytest.raises(WorldContractError) as caught:
        _ = qualify_ladle_station_clearance(candidate, ROOT)
    assert caught.value.code == 'station_footprint_identity'


def test_reduced_or_renamed_profile_cannot_shrink_the_original_loaded_clearance() -> None:
    spatial = world().spatial
    assert spatial is not None
    changed = spatial.model_copy(update={'profiles': tuple(p.model_copy(update={'clearance_m': .02})
        if p.id == 'ladle-car' else p for p in spatial.profiles)})

    with pytest.raises(WorldContractError) as caught:
        _ = qualify_ladle_station_clearance(world().model_copy(update={'spatial': changed}), ROOT)
    assert caught.value.code == 'station_profile_identity'


@pytest.mark.parametrize('damage', ('hall', 'opening', 'opening_node'))
def test_full_portal_consistency_requires_the_original_hall_and_roller_openings(damage: Literal[
        'hall', 'opening', 'opening_node']) -> None:
    candidate = world()
    spatial = candidate.spatial
    assert spatial is not None
    match damage:
        case 'hall':
            hall = next(h for h in spatial.halls if h.id == 'hall-carbon-upstream')
            candidate = candidate.model_copy(update={'footprints': tuple(f.model_copy(update={'size_m': (f.size_m[0], 99., f.size_m[2])})
                if f.id == hall.footprint_id else f for f in candidate.footprints)})
        case 'opening':
            candidate = candidate.model_copy(update={'spatial': spatial.model_copy(update={'openings': tuple(
                o.model_copy(update={'width_m': o.width_m + .001}) if o.hall_id == 'hall-carbon-upstream'
                else o for o in spatial.openings)})})
        case 'opening_node':
            opening = next(o for o in spatial.openings if o.hall_id == 'hall-carbon-upstream')
            candidate = candidate.model_copy(update={'nodes': tuple(n.model_copy(update={
                'position': (n.position[0], n.position[1], n.position[2] + .001)}) if n.id == opening.node_id
                else n for n in candidate.nodes)})
        case _:
            assert_never(damage)

    with pytest.raises(WorldContractError) as caught:
        _ = qualify_ladle_station_clearance(candidate, ROOT)
    assert caught.value.code == ('station_hall_identity' if damage == 'hall' else 'station_opening_identity')


@pytest.mark.parametrize(('mesh', 'code'), (('vessel_floor', 'station_seat_contact'),
    ('bogie_rotation_wheel0_2.4000000000000004', 'station_wheel_contact')))
def test_native_wheel_and_seat_mesh_points_cannot_be_replaced_by_root_height(mesh: str, code: str) -> None:
    scene = scenes()[0]
    changed = replace(scene, meshes=tuple(shifted(m, (0., .00001, 0.)) if m.name == mesh else m for m in scene.meshes))

    with pytest.raises(WorldContractError) as caught:
        _ = assess_terminal(changed, motion(0), corridor())
    assert caught.value.code == code


@pytest.mark.parametrize('index', (0, 1), ids=('LF', 'CAST'))
def test_actual_stationary_mesh_obstacle_blocks_continuous_sweep(index: int) -> None:
    scene = scenes()[index]
    fixed = next(m for m in scene.meshes if 'control_cabinet' in m.name)
    target_x = 100. if index == 0 else -100.
    c = tuple((fixed.bounds.min[i] + fixed.bounds.max[i]) / 2 for i in range(3))
    panel = shifted(fixed, (target_x - c[0], 1.5 - c[1], -c[2]))
    changed = replace(scene, meshes=tuple(panel if m.name == fixed.name else m for m in scene.meshes))

    with pytest.raises(WorldContractError) as caught:
        _ = assess_terminal(changed, motion(index), corridor())
    assert caught.value.code == 'station_native_swept_collision'
    assert fixed.name in caught.value.reference


def test_new_static_geometry_cannot_penetrate_released_native_tooling_above_the_car() -> None:
    obstruction = Primitive(id='new-tooling-intrusion', role='ground_bearing',
        position_m=(231.06, 9.41, 10.), size_m=(.01, .01, .01))
    changed = corridor().model_copy(update={'geometry': (*corridor().geometry, obstruction)})

    with pytest.raises(WorldContractError) as caught:
        _ = assess_terminal(scenes()[0], motion(0), changed)
    assert caught.value.code == 'station_static_design_collision'


def test_changed_cast_receiver_vertex_cannot_reuse_prior_registration() -> None:
    _lf, original, _offsets = originals()
    scene = scenes()[1]
    changed = replace(scene, meshes=tuple(shifted(m, (0., .00001, 0.))
        if m.name == 'receiver:CAST-SLAB:tundish' else m for m in scene.meshes))

    with pytest.raises(WorldContractError) as caught:
        _ = register_cast(original, changed)
    assert caught.value.code == 'station_cast_registration_residual'


def test_changed_authored_cast_world_frame_is_rejected() -> None:
    raw = b'WORLD_FROM_R4: tuple = (530., .01, 10.)\nCAR_INITIAL_X: float = -20.\nRAIL_RANGE: tuple = (-32., 4.)\n'

    with pytest.raises(WorldContractError) as caught:
        _ = authored_cast_frame(raw)
    assert caught.value.code == 'station_authoring'


@pytest.mark.parametrize('damage', ('bytes', 'nested_symlink', 'symlink_root', 'relative_root'))
def test_unknown_source_bytes_and_ambiguous_roots_fail_closed(damage: str) -> None:
    if damage in ('relative_root', 'symlink_root'):
        selected_root = Path('.') if damage == 'relative_root' else ROOT / 'backend/.venv'
        if damage == 'symlink_root':
            assert selected_root.is_symlink()
        with pytest.raises(WorldContractError) as caught:
            _ = source_inputs(selected_root)
        assert caught.value.code == 'station_source_root'
        return
    with TemporaryDirectory(dir=os.environ['TMPDIR']) as directory:
        task_root = Path(directory).resolve()
        for relative in PINS:
            path = task_root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            _ = shutil.copyfile(ROOT / relative, path)
        selected = task_root / ORIGINAL_LF
        if damage == 'bytes':
            _ = selected.write_bytes(selected.read_bytes() + b'changed')
        original_is_symlink = Path.is_symlink
        def source_is_symlink(path: Path) -> bool:
            return path == selected or original_is_symlink(path)
        with pytest.MonkeyPatch.context() as patch:
            if damage == 'nested_symlink':
                patch.setattr(Path, 'is_symlink', source_is_symlink)
            with pytest.raises(WorldContractError) as caught:
                _ = source_inputs(task_root)
    assert caught.value.code == ('station_source_path' if damage == 'nested_symlink' else 'station_source_hash')
