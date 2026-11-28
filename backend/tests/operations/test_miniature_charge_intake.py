import json
import os
import shutil
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest
from pydantic import ValidationError

from app.operations.world_types import WorldContractError
from tools.factory_world.miniature_layout import draft_miniature

ROOT = Path(__file__).resolve().parents[3]


@lru_cache(maxsize=1)
def world():
    return draft_miniature(ROOT).finish()


@lru_cache(maxsize=1)
def intake():
    from tools.factory_world.miniature_charge_intake import build_charge_intake
    return build_charge_intake(world(), ROOT)


def test_intact_charge_rim_local_gate_and_blocked_final_gap_do_not_admit_ore() -> None:
    data = intake()

    assert data.receptor_m == pytest.approx((53.449999988, 3.799999952, 10.000000119), abs=1e-8)
    assert data.equipment.position_m == (54., 0., 10.)
    assert data.equipment.scale == (1., 1., 1.)
    assert data.equipment.source_glb_sha256 == 'bd8dcd6862d5d6efd8862eb38875e47760686a4173fc4f90996c32d153f620ad'
    assert data.nominal_draft_work_m != data.receptor_m
    assert len(data.source_connection_ids) == 13
    assert set(data.source_connection_ids) == {
        f'connection:{product}:001' for product in ('slab', 'bloom', 'billet', 'hr', 'plate',
            'wire', 'cr', 'gi', 'ga', 'hgi', 'eg', 'go', 'ngo')}
    assert [s.source_time_s for s in data.states] == [0., 1.5]
    assert data.states[0].gate_occlusion_area_m2 == pytest.approx(.01)
    assert data.states[1].gate_occlusion_area_m2 == 0.
    assert data.states[1].landing_coverage_m2 == pytest.approx(.01)
    assert [t.source_node_id for t in data.states[1].triangles] == ['feed_chute']
    assert data.states[1].triangles[0].min_y_m == pytest.approx(1.5, abs=1e-6)
    assert data.final_gap.arrival_m == (54., 12., -100.)
    assert data.final_gap.horizontal_m == pytest.approx(110.00137511067376)
    assert data.final_gap.drop_m == pytest.approx(8.200000047683716)
    assert data.final_gap.render_line is False and data.final_gap.status == 'BLOCKED'
    assert {'ladle_clearance', 'footprint', 'hall_wall'} <= {b.kind for b in data.final_gap.blockers}
    ladle = next(b for b in data.final_gap.blockers if b.kind == 'ladle_clearance')
    assert ladle.position_m[2] == pytest.approx(-80.)
    assert ladle.position_m[1] == pytest.approx(10.5090909, abs=1e-5)
    assert ladle.required_top_m == 13.
    assert any(b.reference_id == 'fp:raw-belt:3' for b in data.final_gap.blockers)
    assert data.path_admitted is data.physical_admitted is False
    assert data.world_publications == 0 and data.status == 'PENDING'
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    (evidence / 'charge-intake.json').write_text(data.model_dump_json(indent=2))


@pytest.mark.parametrize('damage', ['owner', 'slot', 'arrival', 'units'])
def test_wrong_world_registration_slot_and_arrival_are_rejected(damage: str) -> None:
    from tools.factory_world.miniature_charge_intake import build_charge_intake
    source = world()
    match damage:
        case 'owner':
            bad = source.model_copy(update={'owners': tuple(o.model_copy(update={
                'pose': o.pose.model_copy(update={'position': (55., 0., 10.)})}) if o.id == 'CHARGE-A' else o
                for o in source.owners)})
        case 'slot':
            bad = source.model_copy(update={'ports': tuple(p.model_copy(update={'socket_id': 'entry'})
                if p.id == 'v2:p:CHARGE-A:work' else p for p in source.ports)})
        case 'arrival':
            bad = source.model_copy(update={'nodes': tuple(n.model_copy(update={
                'position': (54., 12., -99.)}) if n.id == 'v2:n:raw-belt:3:belt' else n for n in source.nodes)})
        case 'units':
            bad = source.model_copy(update={'units': 'mm'})

    with pytest.raises(WorldContractError, match='charge_'):
        build_charge_intake(bad, ROOT)


def test_explicit_wrong_arrival_and_source_bytes_fail_closed() -> None:
    from tools.factory_world.miniature_charge_intake import build_charge_intake, verified_sources
    with pytest.raises(WorldContractError, match='charge_arrival'):
        build_charge_intake(world(), ROOT, arrival_m=(54., 12., -99.))
    with TemporaryDirectory() as directory:
        root = Path(directory)
        for source in verified_sources(ROOT):
            path = root / source.path
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / source.path, path)
        path = root / 'public/assets/steelworks/steelmaking/CHARGE-A-lod0.glb'
        path.write_bytes(path.read_bytes() + b' ')
        with pytest.raises(WorldContractError, match='charge_source_hash'):
            build_charge_intake(world(), root)


def test_registration_is_deterministic_and_does_not_change_raw_geometry_or_world() -> None:
    from tools.factory_world.miniature_charge_intake import ChargeIntake, build_charge_intake
    from tools.factory_world.miniature_raw_corridor import build_raw_corridor
    original = world().model_dump_json()
    frozen = sha256((ROOT / 'shared/factory-world-v2.json').read_bytes()).hexdigest()

    data = build_charge_intake(world(), ROOT)
    raw = build_raw_corridor(world(), ROOT)

    assert raw.charge_intake == data == ChargeIntake.model_validate_json(data.model_dump_json())
    assert build_charge_intake(world(), ROOT).model_dump_json() == data.model_dump_json()
    assert world().model_dump_json() == original
    assert sha256((ROOT / 'shared/factory-world-v2.json').read_bytes()).hexdigest() == frozen
    assert len(raw.geometry) == 2297


@pytest.mark.parametrize('relative', [
    'assets/source/steelmaking/CHARGE-A.blend',
    'public/assets/steelworks/steelmaking/manifest.json',
    'assets/source/steelmaking/upstream.py',
])
def test_original_native_manifest_and_authoring_bytes_cannot_drift(relative: str) -> None:
    from tools.factory_world.miniature_charge_intake import verified_sources
    with TemporaryDirectory() as directory:
        root = Path(directory)
        for source in verified_sources(ROOT):
            target = root / source.path
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / source.path, target)
        target = root / relative
        target.write_bytes(target.read_bytes() + b' ')

        with pytest.raises(WorldContractError, match='charge_source_hash'):
            verified_sources(root)


@pytest.mark.parametrize('damage', ['source_id', 'owner', 'slot', 'arrival', 'receptor', 'gate_time', 'asset'])
def test_serialized_terminal_cannot_relabel_source_owner_pad_or_arrival(damage: str) -> None:
    from tools.factory_world.miniature_charge_intake import ChargeIntake
    report = json.loads(intake().model_dump_json())
    match damage:
        case 'source_id':
            report['source_connection_ids'][0] = 'connection:sts-hr:001'
        case 'owner':
            report['equipment']['position_m'] = [55., 0., 10.]
        case 'slot':
            report['nominal_pads'][2]['source_node_id'] = 'entry_contact'
        case 'arrival':
            report['final_gap']['arrival_m'] = [54., 12., -99.]
        case 'receptor':
            report['receptor_m'] = [54., 2., 10.]
        case 'gate_time':
            report['states'][1]['source_time_s'] = 0.
        case 'asset':
            report['equipment']['source_glb_sha256'] = '0' * 64

    with pytest.raises(ValidationError):
        ChargeIntake.model_validate_json(json.dumps(report))


@pytest.mark.parametrize('damage', ['owner_work_socket', 'arrival_port', 'last_edge'])
def test_registration_uses_actual_world_slots_and_directed_arrival(damage: str) -> None:
    from tools.factory_world.miniature_charge_intake import build_charge_intake
    source = world()
    match damage:
        case 'owner_work_socket':
            owners = tuple(o.model_copy(update={'sockets': tuple(s.model_copy(update={
                'pose': s.pose.model_copy(update={'position': (0., 3., 0.)})}) if s.id == 'work' else s
                for s in o.sockets)}) if o.id == 'CHARGE-A' else o for o in source.owners)
            bad = source.model_copy(update={'owners': owners})
        case 'arrival_port':
            bad = source.model_copy(update={'ports': tuple(p.model_copy(update={'owner_id': 'CHARGE-A'})
                if p.id == 'v2:p:raw-belt:3:belt' else p for p in source.ports)})
        case 'last_edge':
            bad = source.model_copy(update={'segments': tuple(s.model_copy(update={'mode': 'road'})
                if s.id == 'miniature:conveyor:2:out' else s for s in source.segments)})

    with pytest.raises(WorldContractError, match='charge_'):
        build_charge_intake(bad, ROOT)


def test_ladle_blocker_is_measured_from_profile_instead_of_fixed_thirteen_metres() -> None:
    from tools.factory_world.miniature_charge_intake import build_charge_intake
    source = world()
    spatial = source.spatial
    assert spatial is not None
    profiles = tuple(p.model_copy(update={'load_offset_m': (0., 4.5, 0.)}) if p.id == 'ladle-car' else p
        for p in spatial.profiles)
    changed = source.model_copy(update={'spatial': spatial.model_copy(update={'profiles': profiles})})

    result = build_charge_intake(changed, ROOT)

    assert {b.required_top_m for b in result.final_gap.blockers if b.kind == 'ladle_clearance'} == {14.}


def test_optional_charge_field_preserves_previous_raw_report_contract() -> None:
    from tools.factory_world.miniature_raw_corridor import RawCorridor, build_raw_corridor
    raw = build_raw_corridor(world(), ROOT)
    previous = json.loads(raw.model_dump_json())
    previous.pop('charge_intake')

    parsed = RawCorridor.model_validate_json(json.dumps(previous))

    assert parsed.charge_intake is None
    assert parsed.geometry == raw.geometry and parsed.runs == raw.runs
