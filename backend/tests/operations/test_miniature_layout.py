import json
import os
from functools import lru_cache
from pathlib import Path
from hashlib import sha256
from math import cos, sin, pi
from typing import Final, Literal, assert_never

import pytest
from pydantic import ValidationError

from app.operations.world_layout_requirements import LayoutRequirements
from app.operations.world_spatial_geometry import validate_factory_layout
from app.operations.world_types import Point, Pose, WorldContractError
from tools.factory_world.assembly import assemble
from tools.factory_world.builder import Builder
from tools.factory_world.miniature_bindings import (
    add_equipment_policy_coverage, equipment_allocations, validate_equipment_policy_coverage)
from app.operations.world_contract import parse_world
from tools.factory_world.miniature_receiver_models import (
    MappedState, NativeReport, PinnedDocument, ReceiverAlignment, ReceiverDocuments)

ROOT = Path(__file__).resolve().parents[3]
HISTORY_ROOT: Final = Path(os.environ.get('STEELFLOW_T7_HISTORY_ROOT', str(ROOT)))
if not HISTORY_ROOT.is_absolute():
    raise WorldContractError('receiver_history_root', str(HISTORY_ROOT))


def receiver_inputs() -> tuple[ReceiverDocuments, tuple[ReceiverAlignment, ...]]:
    def pinned(path: str, digest: str) -> PinnedDocument:
        base = HISTORY_ROOT if path.startswith('.artifacts/') else ROOT
        return PinnedDocument(raw=(base / path).read_bytes(), expected_sha256=digest)
    docs = ReceiverDocuments(
        draft=pinned('.artifacts/runs/69a0430a-6e56-4ce4-b867-6f16a037f696/evidence/unadmitted-miniature-candidate.json', '9adb987376a3b109370d4cd853e966e2917b133e4392ae8b058872ec6be05fd2'),
        registry=pinned('shared/coverage-registry.json', 'dfa74e9047745b4cdef2e51ca98a728e7cd0af27bf9c6a074b2662ab2755cbef'),
        report=pinned('.artifacts/runs/d3e3a1ad-b275-428a-8b27-78007a978db7/evidence/ladle-transfer-source/source-geometry.json', '91ee4eb794653d15deb59f886dfaea50a707450a942fea9dbef4dede566cddec'),
        manifest=pinned('.artifacts/runs/c1e2f34b-c387-450d-ba4f-e10a2bef6a45/evidence/change-manifest.json', '4e05f55d132db687da6861e63c19c5b70a21ac2ef6327cc493497a122f159e27'),
        approval=pinned('.artifacts/runs/ce560c4e-38b6-46e5-9fc5-2f37d50c0855/evidence/AdversarialVerify.json', 'd86d7daa5f761b96326eebc21da43ff4517e9926d15f16610257df5c439fa814'),
        legacy=pinned('.artifacts/runs/c0e14cd1-e8f3-4801-b88d-bacc2919e76f/evidence/hardware-contact-matrix.json', '0bd71345ef4ffb2cc80f8bd08ba5dffe77a6584b2fb053f72f0310c6a1056ce6'))
    report = NativeReport.model_validate_json(docs.report.raw)
    return docs, tuple(ReceiverAlignment(owner_id=key, receiver_id=key, asset_sha256=row.receiver_sha256,
        owner_from_receiver_root=Pose(position=(0, 0, 0), yaw_rad=0)) for key,row in sorted(report.receivers.items()))


def test_exact_equipment_policy_join() -> None:
    source = json.loads((ROOT / 'shared/asset-requirements.json').read_bytes())
    world = parse_world((ROOT / 'shared/factory-world-v2.json').read_bytes())
    builder = Builder(ports=list(world.ports))
    add_equipment_policy_coverage(builder, ROOT)
    allocations = equipment_allocations(ROOT)
    expected = {(identity, placement) for binding in source['existing_bindings']
                for placement in binding['placement_ids']
                for identity in (binding['policy_group_id'], *(
                    (binding['extension_policy_id'],) if 'extension_policy_id' in binding else ()))}
    assert {(row.policy_id, row.placement_id) for row in allocations} == expected
    assert world.spatial is not None
    fixture = world.model_copy(update={'spatial': world.spatial.model_copy(update={
        'coverage': tuple(builder.coverage)})})
    validate_equipment_policy_coverage(parse_world(fixture.model_dump_json()), ROOT)
    damaged = json.loads(fixture.model_dump_json())
    row = next(r for r in damaged['spatial']['coverage']
               if r['source_id'] == 'policy:equipment:finishing:CS-GI-05:v1')
    row['owner_id'] = 'CS-GA-05'
    with pytest.raises(WorldContractError, match='asset_binding_identity'):
        validate_equipment_policy_coverage(parse_world(json.dumps(damaged)), ROOT)
    damaged = json.loads(fixture.model_dump_json())
    damaged['spatial']['coverage'] = [r for r in damaged['spatial']['coverage']
        if r['source_id'] != 'policy:equipment:finishing:CS-GI-05:v1']
    with pytest.raises(WorldContractError, match='asset_binding_identity'):
        validate_equipment_policy_coverage(parse_world(json.dumps(damaged)), ROOT)


@lru_cache(maxsize=1)
def candidate() -> bytes:
    return assemble(ROOT, profile='miniature-world-v1').model_dump_json().encode()


def test_complete_reachable_shared_layout() -> None:
    raw = candidate()
    from tools.factory_world.miniature_admission import admit_miniature
    proof = validate_factory_layout(raw, LayoutRequirements.read(ROOT))
    allocation = admit_miniature(raw, ROOT)
    assert proof.world.spatial is not None
    assert len(proof.world.spatial.parking) == 100
    assert allocation['policy_ids'] == sorted(p.id for p in LayoutRequirements.read(ROOT).assets.policies)
    assert allocation['requirement_ids'] == sorted(
        r.id for r in LayoutRequirements.read(ROOT).registry.approved_scope_requirements)
    assert len(allocation['products']) == 20


def test_reject_obstruction_deadend_or_unit_mix() -> None:
    raw = candidate()
    from tools.factory_world.miniature_admission import admit_miniature
    requirements = LayoutRequirements.read(ROOT)
    damaged = json.loads(raw)
    damaged['units'] = 'mm'
    with pytest.raises(ValidationError) as invalid_units:
        validate_factory_layout(json.dumps(damaged), requirements)
    assert invalid_units.value.errors()[0]['loc'] == ('units',)
    assert invalid_units.value.errors()[0]['type'] == 'literal_error'
    damaged = json.loads(raw)
    damaged['spatial']['routes'] = [r for r in damaged['spatial']['routes']
        if r['id'] != 'empty:parking:bay:truck:01']
    with pytest.raises(WorldContractError, match='parking_route'):
        validate_factory_layout(json.dumps(damaged), requirements)
    damaged = json.loads(raw)
    binding = next(r for r in damaged['spatial']['coverage']
                   if r['source_id'] == 'policy:equipment:finishing:CS-GI-05:v1')
    binding['owner_id'] = 'CS-GA-05'
    with pytest.raises(WorldContractError, match='asset_binding_identity'):
        admit_miniature(json.dumps(damaged), ROOT)


@lru_cache(maxsize=1)
def draft() -> bytes:
    from tools.factory_world.miniature_layout import draft_miniature
    return draft_miniature(ROOT).finish().model_dump_json().encode()


def test_draft_service_bays_and_source_owners() -> None:
    from tools.factory_world.miniature_layout import validate_service_bays
    world = parse_world(draft())
    validate_service_bays(world)
    registry = json.loads((ROOT / 'shared/coverage-registry.json').read_bytes())
    assert {row['native_id'] for row in registry['observed_inventory']['equipment']} <= {o.id for o in world.owners}
    old = parse_world((ROOT / 'shared/factory-world-v2.json').read_bytes())
    assert old.spatial is not None and world.spatial is not None
    functions = {r.owner_id for r in old.spatial.coverage
                 if r.kind == 'source_function' and r.source_id.startswith('src:')}
    assert functions <= {o.id for o in world.owners}
    assert not world.spatial.crane_reaches


def test_draft_rejects_units_obstruction_and_missing_return() -> None:
    from app.operations.world_layout_physics import validate_sweeps
    from tools.factory_world.miniature_layout import validate_service_bays
    damaged = json.loads(draft())
    damaged['units'] = 'scene'
    with pytest.raises(ValidationError) as error:
        parse_world(json.dumps(damaged))
    assert error.value.errors()[0]['loc'] == ('units',)
    assert error.value.errors()[0]['type'] == 'literal_error'
    damaged = json.loads(draft())
    damaged['spatial']['routes'] = [r for r in damaged['spatial']['routes']
        if r['id'] != 'empty:parking:bay:truck:01']
    with pytest.raises(WorldContractError) as missing:
        validate_service_bays(parse_world(json.dumps(damaged)))
    assert (missing.value.code, missing.value.reference) == ('parking_route', 'parking:bay:truck:01')
    damaged = json.loads(draft())
    edge = damaged['segments'][0]
    point = [(a + b) / 2 for a, b in zip(edge['points'][0], edge['points'][-1])]
    damaged['owners'].append({'id': 'probe-obstruction', 'kind': 'equipment',
        'pose': {'position': point, 'yaw_rad': 0},
        'sockets': [{'id': 'work', 'pose': {'position': [0, 0, 0], 'yaw_rad': 0}}], 'modes': ['roller']})
    damaged['footprints'].append({'id': 'fp:probe-obstruction', 'owner_id': 'probe-obstruction',
        'pose': {'position': point, 'yaw_rad': 0}, 'size_m': [3, 10, 3]})
    with pytest.raises(WorldContractError) as obstruction:
        validate_sweeps(parse_world(json.dumps(damaged)))
    assert (obstruction.value.code, obstruction.value.reference) == (
        'swept_obstruction', edge['id'] + ':fp:probe-obstruction')


def test_receiver_source_handoff_is_deterministic_and_pending() -> None:
    from tools.factory_world.miniature_contacts import receiver_diagnostics
    documents, alignments = receiver_inputs()
    first = receiver_diagnostics(documents, alignments)
    assert first.model_dump_json() == receiver_diagnostics(documents, alignments).model_dump_json()
    assert len(first.receivers) == 3
    assert sum(len(row.connections) for row in first.receivers) == 13
    assert first.world_publications == 0 and first.path_admitted is False
    assert first.legacy_reach_count == 230 and first.draft_reach_count == 0
    slab = next(row for row in first.receivers if row.receiver_id == 'CAST-SLAB')
    assert slab.world_from_source.position == pytest.approx((530, 0, 10))
    assert slab.world_lip_m == pytest.approx((538.45, 6.65, 10), abs=1e-6)
    assert slab.roller_work_m == (542, 2, 10)
    assert slab.physical_issue.code == 'swept_obstruction'
    assert slab.physical_issue.reference.endswith(':fp:CAST-SLAB')
    assert all(row.pending_reasons for row in first.receivers)
    assert len(first.legacy_source_paths) == 8 and len(first.current_contact_source_paths) == 9
    assert first.legacy_raw_world_sha256 != documents.draft.expected_sha256
    for row in first.receivers:
        assert row.physical_issue.footprint_id == 'fp:' + row.receiver_id
        assert row.physical_issue.interference_witness_m == row.world_track_datum_m
        assert not row.approach_start_connected
        assert all(c.source_owner_id == 'LF-A' and c.receiver_owner_id == row.receiver_id and
            c.source_output_form == c.receiver_input_form == 'LIQUID_STEEL' for c in row.connections)


ReceiverDamage = Literal['caster','asset','tamper','old_report','report_shape','direction','form',
    'role','units','draft_units','scale','raw_type','approach','legacy_pass','legacy_world','unapproved_report']


@pytest.mark.parametrize('damage', ['caster','asset','tamper','old_report','report_shape','direction','form',
    'role','units','draft_units','scale','raw_type','approach','legacy_pass','legacy_world','unapproved_report'])
def test_receiver_source_handoff_rejects_wrong_inputs(damage: ReceiverDamage) -> None:
    from tools.factory_world.miniature_contacts import receiver_diagnostics
    documents, alignments = receiver_inputs()
    key = alignments[0].owner_id
    def replaced(name: str, value: bytes) -> ReceiverDocuments:
        return documents.model_copy(update={name:PinnedDocument(raw=value,expected_sha256=sha256(value).hexdigest())})
    schema_field = None
    match damage:
        case 'caster':
            alignments = (alignments[0].model_copy(update={'receiver_id':'CAST-SLAB'}),*alignments[1:]); expected=('receiver_identity',key)
        case 'asset':
            alignments = (alignments[0].model_copy(update={'asset_sha256':alignments[1].asset_sha256}),*alignments[1:]); expected=('receiver_source_hash',key)
        case 'tamper':
            documents = documents.model_copy(update={'report':documents.report.model_copy(update={'raw':documents.report.raw+b' '})}); expected=('receiver_input_hash','report')
        case 'old_report':
            documents = replaced('report',(HISTORY_ROOT/'.artifacts/runs/53a132b8-8e5f-4591-945c-52f728cfd5ac/evidence/ladle-transfer-source/source-geometry.json').read_bytes()); expected=('receiver_source_closure','R4 source/input hashes')
        case 'unapproved_report':
            raw=json.loads(documents.report.raw);raw['receivers']['CAST-SLAB']['receiver_aperture']['lip_y']+=.01
            documents=replaced('report',json.dumps(raw).encode());expected=('receiver_source_approval','R4 manifest/report')
        case 'report_shape':
            raw=json.loads(documents.report.raw);raw['receivers']=[];documents=replaced('report',json.dumps(raw).encode());schema_field='receivers'
        case 'direction' | 'form':
            raw=json.loads(documents.registry.raw)
            connection=next(c for c in raw['observed_inventory']['compiled_connections']if c['from_equipment_id']=='LF-A')
            if damage=='direction':
                connection['from_equipment_id'],connection['to_equipment_id']=connection['to_equipment_id'],connection['from_equipment_id']
            else:
                step=next(s for s in raw['observed_inventory']['compiled_steps']if s['product_id']==connection['product_id']and s['ordinal']==connection['ordinal']);step['input_form']=step['output_form']
            expected=('receiver_connection_direction'if damage=='direction'else'receiver_connection_form',connection['id']);documents=replaced('registry',json.dumps(raw).encode())
        case 'role' | 'units' | 'scale':
            field,value={'role':('role','work'),'units':('units','mm'),'scale':('physical_scale',1000)}[damage]
            with pytest.raises(ValidationError) as rejected:
                ReceiverAlignment.model_validate({**alignments[0].model_dump(),field:value})
            assert rejected.value.errors()[0]['loc']==(field,)
            return
        case 'draft_units':
            raw=json.loads(documents.draft.raw);raw['units']='mm';documents=replaced('draft',json.dumps(raw).encode());schema_field='units'
        case 'raw_type':
            with pytest.raises(ValidationError) as rejected:
                PinnedDocument.model_validate({'raw':'not bytes','expected_sha256':documents.report.expected_sha256})
            assert rejected.value.errors()[0]['loc']==('raw',)
            return
        case 'approach':
            alignments=(alignments[0].model_copy(update={'source_approach_points':((-100,4,0),(1,4,0))}),*alignments[1:]);expected=('receiver_approach_disconnected',key)
        case 'legacy_pass':
            raw=json.loads(documents.legacy.raw);raw['rows'][0]['status']='PASS';documents=replaced('legacy',json.dumps(raw).encode());schema_field='rows'
        case 'legacy_world':
            documents=replaced('draft',(ROOT/'shared/factory-world-v2.json').read_bytes());expected=('receiver_draft_profile','new draft')
        case unreachable:
            assert_never(unreachable)
    if schema_field is not None:
        with pytest.raises(ValidationError) as rejected:
            receiver_diagnostics(documents,alignments)
        assert rejected.value.errors()[0]['loc'][0]==schema_field
    else:
        with pytest.raises(WorldContractError) as rejected:
            receiver_diagnostics(documents,alignments)
        assert (rejected.value.code,rejected.value.reference)==expected


def test_receiver_source_handoff_yaw_inverse_gate_motion_and_turn_conflict() -> None:
    from app.operations.world_geometry import transform_point
    from tools.factory_world.miniature_contacts import receiver_diagnostics
    documents, alignments=receiver_inputs();raw=json.loads(documents.draft.raw)
    owner=next(o for o in raw['owners']if o['id']=='CAST-SLAB');owner['pose']['yaw_rad']=pi/2
    next(f for f in raw['footprints']if f['owner_id']=='CAST-SLAB')['pose']['yaw_rad']=pi/2
    nodes={n['id']:n for n in raw['nodes']};sockets={s['id']:s for s in owner['sockets']}
    for port in (*raw['ports'],*raw['slots']):
        if port['owner_id']=='CAST-SLAB':
            x,y,z=sockets[port['socket_id']]['pose']['position'];nodes[port['node_id']]['position']=[542+z,y,10-x]
    for segment in raw['segments']:
        segment['points'][0]=nodes[segment['from_node_id']]['position'];segment['points'][-1]=nodes[segment['to_node_id']]['position']
    premise=parse_world(json.dumps(raw));assert next(o for o in premise.owners if o.id=='CAST-SLAB').pose.yaw_rad==pi/2
    data=json.dumps(raw).encode();documents=documents.model_copy(update={'draft':PinnedDocument(raw=data,expected_sha256=sha256(data).hexdigest())})
    alignments=tuple(a.model_copy(update={'owner_from_receiver_root':Pose(position=(1,0,2),yaw_rad=pi/6)})if a.owner_id=='CAST-SLAB'else a for a in alignments)
    result=receiver_diagnostics(documents,alignments);slab=next(r for r in result.receivers if r.receiver_id=='CAST-SLAB')
    assert transform_point((12,0,0),slab.world_from_source)==pytest.approx((544,0,9))
    assert slab.world_lip_m==pytest.approx((544-3.55*cos(2*pi/3),6.65,9+3.55*sin(2*pi/3)),abs=1e-6)
    assert transform_point(slab.world_lip_m,slab.source_from_world)==pytest.approx((8.45,6.65,0),abs=1e-6)
    before=next(s for s in slab.mapped_states if s.frame==51);after=next(s for s in slab.mapped_states if s.frame==71)
    def gate_center(state: MappedState) -> Point:
        corners=next(s.world_corners_m for s in state.surfaces if s.name=='outlet_gate')
        return tuple(sum(p[i]for p in corners)/len(corners)for i in range(3))
    assert tuple(b-a for a,b in zip(gate_center(before),gate_center(after)))==pytest.approx((.8*cos(2*pi/3),0,-.8*sin(2*pi/3)),abs=1e-6)
    documents,alignments=receiver_inputs();alignments=(alignments[0].model_copy(update={'source_approach_points':((-10,4,0),(0,4,10),(0,4,0))}),*alignments[1:])
    with pytest.raises(WorldContractError) as turn:
        receiver_diagnostics(documents,alignments)
    assert (turn.value.code,turn.value.reference)==('turn_tangent','1')
