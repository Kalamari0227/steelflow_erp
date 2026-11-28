import json
import os
from dataclasses import replace
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

ROOT = Path(__file__).resolve().parents[3]
BASELINE_SHA = '3528d27d9c75ff50b9968b37f141d7d88ffc5963a7b7fdedeb5c03efdc0c65f6'


@lru_cache(maxsize=1)
def proposal():
    from tools.factory_world.miniature_charge_bypass import build_charge_bypass
    return build_charge_bypass(ROOT)


@lru_cache(maxsize=1)
def source_context():
    from tools.factory_world.miniature_charge_bypass import context
    return context(ROOT)


def test_normal_builder_measures_complete_supported_terminal_and_both_corner_mechanisms() -> None:
    from tools.factory_world.miniature_charge_bypass import validate_charge_bypass
    data = proposal()

    assert data.baseline_sha256 == BASELINE_SHA
    assert data.baseline.status == 'REJECTED'
    assert len(data.source_connection_ids) == 13 and len(data.occurrences) == 26
    assert {m.id for m in data.mechanisms} == {'corner0', 'corner1', 'terminal'}
    assert data.sample.size_m == (.02, .02, .02)
    assert data.sample.mass_kg is data.wll_kg is data.throughput_kg_s is None
    assert data.path_admitted is data.physical_admitted is False and data.world_publications == 0
    assert data.proof.static_collisions == data.proof.sample_collisions == 0
    assert data.proof.support_failures == data.proof.phase_gaps == 0
    assert len(data.apertures) == 1 and data.apertures[0].structural_status == 'PENDING'
    terminal = next(m for m in data.mechanisms if m.id == 'terminal')
    assert terminal.source_start_m == (54., 12., -100.)
    assert terminal.source_end_m[0] == 53.95 and terminal.source_end_m[2] == 10.11
    assert data.gate_scenarios[0].id == 'closed' and data.gate_scenarios[1].id == 'open'
    assert data.gate_scenarios[0].stop_m[1] > data.gate_scenarios[1].stop_m[1]
    assert data.gate_scenarios[1].source_time_s == 1.5 and data.gate_scenarios[1].hold_source_pose
    assert data.gate_scenarios[1].source_contact_node_id == 'feed_chute'
    assert sha256((ROOT / 'shared/miniature-route-topology.json').read_bytes()).hexdigest() == BASELINE_SHA
    assert validate_charge_bypass(data.model_dump_json(), ROOT) == data
    assert len(data.historical_sources) == 5
    assert all(sha256(Path(s.resolved_path).read_bytes()).hexdigest() == s.sha256 for s in data.historical_sources)
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    (evidence / 'charge-bypass.json').write_text(data.model_dump_json())


@pytest.mark.parametrize('damage', ['missing_deck', 'column_in_ladle', 'opaque_funnel', 'bad_aperture',
    'bad_sample', 'phase_gap', 'phase_order', 'gate_time', 'wrong_reference'])
def test_normal_validator_rejects_actual_geometry_and_source_contract_corruption(damage: str) -> None:
    from tools.factory_world.miniature_charge_bypass import validate_charge_bypass
    from app.operations.world_types import WorldContractError
    from pydantic import ValidationError
    data = proposal()
    document = json.loads(data.model_dump_json())
    match damage:
        case 'missing_deck':
            document['geometry'] = [p for p in document['geometry'] if p['role'] != 'deck']
        case 'column_in_ladle':
            post = next(p for p in document['geometry'] if p['role'] == 'post' and p['assembly_id'] == 'terminal')
            post['position_m'] = [60., post['position_m'][1], -80.]
        case 'opaque_funnel':
            part = next(p for p in document['geometry'] if p['role'] == 'funnel_wall')
            part['size_m'] = [.2, part['size_m'][1], .2]
            part['position_m'][0] = 53.95
            part['position_m'][2] = 10.11
        case 'bad_aperture':
            document['apertures'][0]['clear_bounds_m']['min'][0] = 60.
        case 'bad_sample':
            document['sample']['size_m'] = [.2, .2, .2]
        case 'phase_gap':
            phase = document['mechanisms'][2]['phases'][1]
            phase['frames'][0]['sample_position_m'][0] += .1
        case 'phase_order':
            phases = document['mechanisms'][2]['phases']
            phases[1], phases[2] = phases[2], phases[1]
        case 'gate_time':
            document['gate_scenarios'][1]['source_time_s'] = 0.
        case 'wrong_reference':
            document['occurrences'][0]['source_connection_id'] = 'connection:sts-hr:001'

    with pytest.raises((WorldContractError, ValidationError)):
        validate_charge_bypass(document, ROOT)


@pytest.mark.parametrize('supports,accepted', [
    ((((-.012, -.003, -.012), (.012, 0., .012)),), True),
    ((((-.012, -.003, -.012), (-.002, 0., .012)), ((.002, -.003, -.012), (.012, 0., .012))), True),
    ((((.008, -.003, -.003), (.010, 0., -.001)), ((-.003, -.003, .008), (-.001, 0., .010))), False),
    ((((-.012, -.003, -.012), (-.010, 0., .012)), ((.010, -.003, -.012), (.012, 0., .012))), False),
])
def test_retained_granule_needs_positive_support_patches_whose_convex_hull_contains_com(supports, accepted) -> None:
    from app.operations.world_types import WorldContractError
    from tools.factory_world.charge_bypass_geometry import contact_area
    from tools.factory_world.miniature_roller_links import Bounds
    sample = Bounds(min=(-.01, 0., -.01), max=(.01, .02, .01))
    pads = tuple(Bounds(min=lo, max=hi) for lo, hi in supports)
    if accepted:
        assert contact_area(sample, pads, True) > 0.
    else:
        with pytest.raises(WorldContractError):
            contact_area(sample, pads, True)


def test_binary_edge_slivers_cannot_anchor_hardware_and_finite_contact_is_measured() -> None:
    from math import nextafter
    from tools.factory_world.charge_bypass_validation import face_contact
    from tools.factory_world.miniature_roller_links import Bounds
    a = Bounds(min=(-200., 0., -520.), max=(-199., 1., -519.))
    edge = Bounds(min=(nextafter(-199., -200.), 1., -520.), max=(-198., 2., -519.))
    pad = Bounds(min=(-199.5, 1., -519.5), max=(-198.5, 2., -518.5))
    assert face_contact(a, edge) == 0.
    assert face_contact(a, pad) == .25


@pytest.mark.parametrize('field,value', [('schema_version', True), ('world_publications', False),
    ('path_admitted', 0), ('physical_admitted', 0)])
def test_literal_wire_types_reject_boolean_numeric_coercion_in_whole_report(field, value) -> None:
    from app.operations.world_types import WorldContractError
    from pydantic import ValidationError
    from tools.factory_world.charge_bypass_models import ChargeBypass
    document = json.loads(proposal().model_dump_json())
    document[field] = value
    with pytest.raises((WorldContractError, ValidationError)):
        ChargeBypass.model_validate_json(json.dumps(document))


@pytest.mark.parametrize('field', ['open_only', 'hold_source_pose', 'source_triangle_ids', 'yaw_rad'])
def test_nested_phase_gate_and_transform_wire_types_are_strict(field: str) -> None:
    from app.operations.world_types import WorldContractError
    from pydantic import ValidationError
    from tools.factory_world.charge_bypass_models import ChargeBypass
    document = json.loads(proposal().model_dump_json())
    if field == 'open_only':
        document['mechanisms'][0]['phases'][0][field] = 0
    elif field == 'yaw_rad':
        document['geometry'][0][field] = False
    else:
        document['gate_scenarios'][0][field] = 1 if field == 'hold_source_pose' else [True]
    with pytest.raises((WorldContractError, ValidationError)):
        ChargeBypass.model_validate_json(json.dumps(document))


@pytest.mark.parametrize('damage', ['no_gallery_floor', 'no_lift_cables', 'one_sided_lift_cables', 'raised_ladle', 'rerouted_ladle', 'thin_solid'])
def test_physical_inspector_rejects_source_profile_and_load_path_counterexamples(damage: str) -> None:
    from app.operations.world_types import Footprint, Pose, WorldContractError
    from tools.factory_world.charge_bypass_validation import inspect_design
    data, ctx = proposal(), source_context()
    parts = data.geometry
    match damage:
        case 'no_gallery_floor':
            parts = tuple(p for p in parts if p.id != 'bypass:terminal:gallery:deck')
        case 'no_lift_cables':
            parts = tuple(p for p in parts if p.role != 'cable')
        case 'one_sided_lift_cables':
            parts = tuple(p for p in parts if p.role != 'cable' or p.id.endswith(':0.22'))
        case 'raised_ladle' | 'rerouted_ladle':
            segments = []
            for segment in ctx.world.segments:
                if segment.mode == 'ladle' and any(p[2] == -80. for p in segment.points):
                    offset = (0., 3., 0.) if damage == 'raised_ladle' else (0., 0., -8.)
                    segment = segment.model_copy(update={'points': tuple(tuple(v + d for v, d in zip(p, offset)) for p in segment.points)})
                segments.append(segment)
            ctx = replace(ctx, world=ctx.world.model_copy(update={'segments': tuple(segments)}))
        case 'thin_solid':
            obstacle = Footprint(id='adversarial-thin-obstacle', owner_id='adversarial-thin-obstacle',
                pose=Pose(position=(59.65, 15.65, -80.), yaw_rad=0.), size_m=(8e-8, 8e-8, 8e-8))
            ctx = replace(ctx, world=ctx.world.model_copy(update={'footprints': (*ctx.world.footprints, obstacle)}))
    mechanisms = tuple(m.model_copy(update={'part_ids': tuple(p.id for p in parts if p.assembly_id == m.id)}) for m in data.mechanisms)
    if damage in ('no_lift_cables', 'one_sided_lift_cables'):
        live = {p.id for p in parts}
        mechanisms = tuple(m.model_copy(update={'phases': tuple(p.model_copy(update={'frames': tuple(
            f.model_copy(update={'parts': tuple(part for part in f.parts if part.id in live)}) for f in p.frames)})
            for p in m.phases)}) for m in mechanisms)
    with pytest.raises(WorldContractError):
        inspect_design(ctx, parts, mechanisms, data.apertures, data.gate_scenarios, data.sample)


def test_finite_native_closed_blocker_and_held_open_landing_use_intact_indexed_mesh() -> None:
    from tools.factory_world.charge_bypass_geometry import mesh_hits
    from tools.factory_world.miniature_roller_links import Bounds
    ctx = source_context()
    gate = next(m for m in ctx.source.meshes if m.name == 'metering_slide')
    chute = next(m for m in ctx.source.meshes if m.name == 'feed_chute')
    column = Bounds(min=(53.94, 1.49, 10.10), max=(53.96, 3.8, 10.12))
    assert 185 in mesh_hits(column, gate)
    shift = ctx.source.translations_m[36][2] - ctx.source.translations_m[0][2]
    assert not mesh_hits(column, gate, (54., 0., 10. + shift))
    assert 184 in mesh_hits(column, chute)
    assert ctx.landing_y + .01 == pytest.approx(1.5099999509563722, abs=1e-14)
    assert 0. < ctx.landing_residual < 1e-8


def test_actual_ladle_profile_has_measured_gallery_and_opening_clearance() -> None:
    from tools.factory_world.charge_bypass_validation import profile_boxes
    from tools.factory_world.charge_bypass_geometry import box_bounds
    ctx, data = source_context(), proposal()
    ladle = [b for identity, b in profile_boxes(ctx) if 'ladle:2:' in identity and identity.endswith(':load')]
    assert len(ladle) == 2 and all(b.max[1] == 13. for b in ladle)
    crossing = [box_bounds(p) for p in data.geometry if ':gallery:girder:' in p.id]
    assert min(b.min[1] for b in crossing) - max(b.max[1] for b in ladle) == 2.5
    assert data.proof.aperture_min_clearance_m == pytest.approx(1.1, abs=1e-12)
    assert data.proof.maximum_support_span_m == 16.
    assert data.proof.support_contact_min_area_m2 > 1e-10


@pytest.mark.parametrize('damage', ['foreign_stage', 'wrong_owner', 'wrong_asset_hash', 'source_deleted',
    'wrong_triangle', 'wrong_arrival', 'wrong_shape', 'box_cylinder_radius', 'nonfinite', 'admission'])
def test_normal_whole_descriptor_refuses_source_and_render_substitution(damage: str) -> None:
    from app.operations.world_types import WorldContractError
    from pydantic import ValidationError
    from tools.factory_world.miniature_charge_bypass import validate_charge_bypass
    document = json.loads(proposal().model_dump_json())
    match damage:
        case 'foreign_stage':
            document['occurrences'][0]['from_stage_id'] = 'hr:process:000'
        case 'wrong_owner':
            document['source_equipment']['owner_id'] = 'CHARGE-B'
        case 'wrong_asset_hash':
            document['source_equipment']['source_glb_sha256'] = '0' * 64
        case 'source_deleted':
            document['sources'] = document['sources'][1:]
        case 'wrong_triangle':
            document['gate_scenarios'][1]['source_triangle_ids'] = [99999]
        case 'wrong_arrival':
            document['mechanisms'][2]['source_start_m'][1] = 14.
        case 'wrong_shape':
            document['geometry'][0]['shape'] = 'cylinder'
        case 'box_cylinder_radius':
            document['geometry'][0]['radius_m'] = 200.
        case 'nonfinite':
            document['mechanisms'][0]['phases'][0]['frames'][0]['parts'][0]['size_m'][0] = float('inf')
        case 'admission':
            document['physical_admitted'] = True
    with pytest.raises((WorldContractError, ValidationError)):
        validate_charge_bypass(json.dumps(document), ROOT)


def test_builder_and_public_validator_rehash_original_binary_before_acceptance() -> None:
    from app.operations.world_types import WorldContractError
    from tools.factory_world.miniature_charge_bypass import BASELINE_PATH, build_charge_bypass, validate_charge_bypass
    from tools.factory_world.miniature_charge_intake import GLB
    authentic = proposal().model_dump_json()
    with TemporaryDirectory(dir=os.environ['TMPDIR']) as temporary:
        root = Path(temporary)
        baseline = root / BASELINE_PATH
        baseline.parent.mkdir(parents=True)
        baseline.write_bytes((ROOT / BASELINE_PATH).read_bytes())
        corrupted = root / GLB
        corrupted.parent.mkdir(parents=True)
        original = bytearray((ROOT / GLB).read_bytes())
        original[-1] ^= 1
        corrupted.write_bytes(original)
        for call in (lambda: build_charge_bypass(root), lambda: validate_charge_bypass(authentic, root)):
            with pytest.raises(WorldContractError, match='charge_source_hash'):
                call()
