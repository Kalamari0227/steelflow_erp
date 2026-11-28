import json
import os
from dataclasses import replace
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

ROOT = Path(__file__).resolve().parents[3]


@lru_cache(maxsize=1)
def proposal():
    from tools.factory_world.miniature_ore_loader import build_ore_loader
    return build_ore_loader(ROOT)


@lru_cache(maxsize=1)
def source_context():
    from tools.factory_world.miniature_ore_loader import loader_context
    return loader_context(ROOT)


def test_normal_loader_retains_same_finite_source_grain_then_hands_to_real_directed_deck() -> None:
    from tools.factory_world.miniature_ore_loader import validate_ore_loader
    data = proposal()

    assert validate_ore_loader(data.model_dump_json(), ROOT) == data
    assert data.sample.size_m == (.02, .02, .02) and data.sample.mass_kg is None
    assert data.source.selected_pile_id == 'ore-source:pile:2'
    assert data.source.original_work_m == (-305., .94, -100.)
    assert data.source.registration_translation_m == (387.5, 0., -290.)
    assert data.source.pickup_material_m == (80.5, 3.98, -402.)
    assert data.phases[0].frames[0].sample_position_m == (80.5, 3.99, -402.)
    assert data.proof.initial_material_contact_m2 == pytest.approx(.006 * .020, abs=1e-14)
    assert data.proof.initial_tool_contact_m2 == 0. and data.proof.retained_tool_contact_m2 > 0.
    assert data.source.preparation.approval == 'PENDING' and data.source.preparation.removed_volume_m3 > 0.
    original = data.source.piles[2]
    facet = tuple(original.vertices_m[i] for i in original.triangles[5])
    assert facet[0] == pytest.approx((82.5, 0., -407.1961523294449), abs=1e-12)
    assert facet[1] == (80.5, 0., -408.) and facet[2] == (80.5, 4., -402.)
    assert data.proof.fork_body_clearance_m == pytest.approx(.002, abs=1e-13)
    assert data.proof.fork_ridge_clearance_m == pytest.approx(.001, abs=1e-13)
    assert data.phases[-1].frames[-1].sample_position_m == (76.5, 12.01, -520.)
    assert data.receiver.edge_id == 'miniature:conveyor:0:out' and data.receiver.downstream_distance_m == 4.
    assert data.receiver.handoff_m == (80.5, 12.01, -520.)
    assert data.proof.geometry_status == 'VERIFIED_CONDITIONAL'
    assert data.proof.collisions == data.proof.support_failures == data.proof.phase_gaps == 0
    assert len(data.source_connection_ids) == 13 and len(data.occurrences) == 26
    assert data.wll_kg is data.throughput_kg_s is None and data.world_publications == 0
    assert data.path_admitted is data.physical_admitted is False
    assert data.ratings.planned_tracked_metal_kg == 20000 and data.ratings.original_stock_capacity_kg == 25000
    assert data.ratings.generic_port_capacity_kg == 500000 and data.ratings.conveyor_socket_rating_kg == 40000
    assert sha256((ROOT / 'shared/miniature-route-topology.json').read_bytes()).hexdigest() == data.baseline_sha256
    assert sha256((ROOT / 'shared/miniature-charge-bypass.json').read_bytes()).hexdigest() == data.charge_bypass_sha256
    (Path(os.environ['TMPDIR']).parent / 'evidence' / 'ore-loader.json').write_text(data.model_dump_json())


@pytest.mark.parametrize('damage', ['missing_fork', 'wrong_pile', 'wrong_registration_y', 'nominal_socket_pickup',
    'wrong_belt_direction', 'no_downstream_travel', 'phase_jump', 'forged_ownership', 'one_sided_cables',
    'post_in_roller', 'original_source_omitted', 'box_as_cylinder', 'nonfinite', 'false_rating', 'foreign_reference'])
def test_public_loader_boundary_refuses_geometry_source_and_ownership_corruption(damage: str) -> None:
    from app.operations.world_types import WorldContractError
    from pydantic import ValidationError
    from tools.factory_world.miniature_ore_loader import validate_ore_loader
    document = json.loads(proposal().model_dump_json())
    match damage:
        case 'missing_fork':
            document['geometry'] = [p for p in document['geometry'] if p['role'] != 'fork_tine']
        case 'wrong_pile':
            document['source']['selected_pile_id'] = 'ore-source:pile:4'
        case 'wrong_registration_y':
            document['source']['registration_translation_m'][1] = 1.06
        case 'nominal_socket_pickup':
            document['source']['pickup_material_m'] = [82.5, 2., -390.]
        case 'wrong_belt_direction':
            document['receiver']['direction_m'] = [1., 0., 0.]
        case 'no_downstream_travel':
            document['phases'][-1]['frames'][-1]['sample_position_m'][0] = 80.5
        case 'phase_jump':
            document['phases'][1]['frames'][0]['sample_position_m'][1] += 1.
        case 'forged_ownership':
            document['phases'][1]['ownership_after'] = 'belt'
        case 'one_sided_cables':
            document['geometry'] = [p for p in document['geometry'] if p['role'] != 'cable' or p['position_m'][2] > -402.]
        case 'post_in_roller':
            post = next(p for p in document['geometry'] if p['role'] == 'post')
            post['position_m'][2] = -420.
        case 'original_source_omitted':
            document['source']['piles'] = document['source']['piles'][:3]
        case 'box_as_cylinder':
            document['geometry'][0]['shape'] = 'cylinder'
            document['geometry'][0]['radius_m'] = 200.
        case 'nonfinite':
            document['geometry'][0]['size_m'][0] = float('inf')
        case 'false_rating':
            document['wll_kg'] = 40000
        case 'foreign_reference':
            document['occurrences'][0]['source_connection_id'] = 'connection:sts-hr:001'
    with pytest.raises((WorldContractError, ValidationError)):
        validate_ore_loader(json.dumps(document), ROOT)


@pytest.mark.parametrize('damage', ['preloaded_forks', 'one_sided_cables', 'half_seated_cables',
    'missing_rails', 'opaque_hoist_lane', 'post_in_roller', 'floating_ridge', 'foot_on_original_marker'])
def test_actual_physical_solver_refuses_consistent_rosters_with_bad_hardware_or_material(damage: str) -> None:
    from app.operations.world_types import WorldContractError
    from tools.factory_world.miniature_roller_links import bounds
    from tools.factory_world.ore_loader_validation import inspect_loader
    data, ctx = proposal(), source_context()
    geometry, phases = data.geometry, data.phases
    match damage:
        case 'preloaded_forks':
            closed = {p.id: p for p in phases[0].frames[1].parts}
            changed = {p.id for p in geometry if p.role in ('fork_tine', 'fork_hanger')}
            geometry = tuple(p.model_copy(update={'position_m': closed[p.id].position_m}) if p.id in changed else p for p in geometry)
            first = phases[0].frames[0]
            first = first.model_copy(update={'parts': tuple(closed[p.id] if p.id in changed else p for p in first.parts)})
            phases = (phases[0].model_copy(update={'frames': (first, phases[0].frames[1])}), *phases[1:])
        case 'one_sided_cables':
            geometry = tuple(p for p in geometry if p.role != 'cable' or p.id.endswith(':0.06'))
            live = {p.id for p in geometry}
            phases = tuple(p.model_copy(update={'frames': tuple(f.model_copy(update={
                'parts': tuple(part for part in f.parts if part.id in live)}) for f in p.frames)}) for p in phases)
        case 'half_seated_cables':
            identity = next(p.id for p in geometry if p.role == 'anchor_beam' and p.id.endswith(':0.0'))
            geometry = tuple(p.model_copy(update={'size_m': (p.size_m[0], p.size_m[1], .12)}) if p.id == identity else p for p in geometry)
            phases = tuple(p.model_copy(update={'frames': tuple(f.model_copy(update={'parts': tuple(
                part.model_copy(update={'size_m': (part.size_m[0], part.size_m[1], .12)}) if part.id == identity else part
                for part in f.parts)}) for f in p.frames)}) for p in phases)
        case 'missing_rails':
            geometry = tuple(p for p in geometry if p.role != 'rail')
        case 'opaque_hoist_lane':
            identity = next(p.id for p in geometry if p.role == 'girder')
            geometry = tuple(p.model_copy(update={'size_m': (1., p.size_m[1], p.size_m[2])}) if p.id == identity else p for p in geometry)
        case 'post_in_roller':
            stem = next(p.id.removesuffix(':post') for p in geometry if p.role == 'post')
            geometry = tuple(p.model_copy(update={'position_m': (p.position_m[0], p.position_m[1], -420.)})
                if p.id.startswith(stem) else p for p in geometry)
        case 'foot_on_original_marker':
            stem = next(p.id.removesuffix(':foot') for p in geometry if p.role == 'foot')
            geometry = tuple(p.model_copy(update={'position_m': (77.5, p.position_m[1], p.position_m[2])})
                if p.id.startswith(stem) else p for p in geometry)
        case 'floating_ridge':
            body, ridge = ctx.stockpile.prepared_meshes
            vertices = tuple((p[0], p[1] + .001, p[2]) for p in ridge.vertices_m)
            ridge = ridge.model_copy(update={'vertices_m': vertices, 'bounds_m': bounds(vertices)})
            ctx = replace(ctx, stockpile=ctx.stockpile.model_copy(update={'prepared_meshes': (body, ridge)}))
    with pytest.raises(WorldContractError):
        inspect_loader(ctx, geometry, phases)


def test_source_hash_is_rechecked_by_both_normal_builder_and_validator() -> None:
    from app.operations.world_types import WorldContractError
    from tools.factory_world.miniature_ore_loader import build_ore_loader, validate_ore_loader
    authentic = proposal().model_dump_json()
    with TemporaryDirectory(dir=os.environ['TMPDIR']) as temporary:
        root = Path(temporary)
        (root / 'shared').mkdir()
        for name in ('miniature-route-topology.json', 'miniature-charge-bypass.json'):
            (root / 'shared' / name).write_bytes((ROOT / 'shared' / name).read_bytes())
        (root / 'shared/factory-layout.json').write_bytes(b'{}')
        for call in (lambda: build_ore_loader(root), lambda: validate_ore_loader(authentic, root)):
            with pytest.raises(WorldContractError, match='ore_source_hash'):
                call()


@pytest.mark.parametrize('filename', ['miniature-route-topology.json', 'miniature-charge-bypass.json'])
def test_normal_cli_cannot_overwrite_either_original_descriptor(filename: str) -> None:
    from app.operations.world_types import WorldContractError
    from tools.build_miniature_ore_loader import guarded_output
    path = ROOT / 'shared' / filename
    before = path.read_bytes()
    with pytest.raises(WorldContractError, match='ore_immutable_output'):
        guarded_output(path)
    assert path.read_bytes() == before


@pytest.mark.parametrize('damage', ['false_bounds', 'invalid_index'])
def test_wire_mesh_rejects_bounds_or_indices_that_render_different_source_geometry(damage: str) -> None:
    from pydantic import ValidationError
    from tools.factory_world.ore_loader_models import OreLoader
    document = json.loads(proposal().model_dump_json())
    mesh = document['source']['prepared_meshes'][0]
    match damage:
        case 'false_bounds':
            mesh['bounds_m']['min'][1] = -1.
        case 'invalid_index':
            mesh['triangles'][0][0] = len(mesh['vertices_m'])
    with pytest.raises(ValidationError):
        OreLoader.model_validate_json(json.dumps(document))
