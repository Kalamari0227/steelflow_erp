import json
import copy
import struct
from dataclasses import asdict
from hashlib import sha256
from pathlib import Path

import pytest
from pydantic import JsonValue, ValidationError

from app.operations.world_contract import parse_world
from app.operations.world_types import WorldContractError
from tools.factory_world import miniature_caster_registration as registration
from tools.factory_world.miniature_caster_registration import (
    candidate_bytes, corrected_candidate, inputs, load_candidate, load_registration, measure_asset, unique, validate_candidate)
from tools.factory_world.miniature_caster_geometry import Glb, Mesh, array, json_object, object_value, receiver_lip
from test_miniature_handling import ROOT, evidence

HISTORY = ROOT.parent / 'miniature-wave2'


def test_caster_actual_work_surface_and_original_draft_disagree() -> None:
    source = load_registration(ROOT, HISTORY)
    old = load_candidate(ROOT, HISTORY)
    with pytest.raises(WorldContractError) as caught:
        validate_candidate(old, source)
    assert caught.value.code == 'caster_work_datum'
    assert caught.value.reference == 'v2:p:CAST-SLAB:work'
    fixed = corrected_candidate(old, source)
    assert fixed.footprints == old.footprints and fixed.segments == old.segments
    report = validate_candidate(fixed, source)
    assert report['status'] == 'SINGLE_PLACEMENT_REGISTERED'
    assert report['path_admitted'] is False and report['world_publications'] == 0
    assert source.solid_socket_world_m == pytest.approx((544.4000000953674,1.3299999523162842,10))
    assert source.liquid_entry_world_m == pytest.approx((538.4500000476837,6.03,10))
    assert source.receiver_lip_world_m == pytest.approx((538.45,6.650000095367432,10), abs=1e-6)
    assert source.r4_vessel_seat_world_m == pytest.approx((530,2.130000114440918,10))
    assert source.r4_track_reference_world_m == (530.,4.,10.)
    assert source.r4_track_reference_world_m != source.r4_vessel_seat_world_m
    assert source.receiver_lip_world_m != source.liquid_entry_world_m != source.solid_socket_world_m
    assert source.original_approach_connected is False
    assert source.source_face_triangles == (6, 7)
    assert source.original_approach_issue.footprint_id == 'fp:CAST-SLAB'
    assert source.original_approach_issue.interference_witness_m == (530.,4.,10.)
    assert next(o for o in old.owners if o.id == 'CAST-SLAB').sockets[0].pose.position == (0.,2.,0.)
    (evidence() / 'caster-source-registration.json').write_text(json.dumps(asdict(source), indent=2))
    (evidence() / 'caster-registration.json').write_text(json.dumps(report, indent=2))
    target = evidence() / 'unadmitted-caster-candidate.json'
    target.write_bytes(candidate_bytes(fixed))
    assert sha256(target.read_bytes()).hexdigest() == report['candidate_sha256']
    assert parse_world(target.read_bytes()) == fixed


def test_caster_updating_only_socket_or_node_does_not_register() -> None:
    source = load_registration(ROOT, HISTORY)
    old = load_candidate(ROOT, HISTORY)
    fixed = corrected_candidate(old, source)
    for partial in (old.model_copy(update={'owners': fixed.owners}), old.model_copy(update={'nodes': fixed.nodes})):
        with pytest.raises(WorldContractError):
            validate_candidate(partial, source)


@pytest.mark.parametrize('case,code', (
    ('role_swap','caster_socket_role'), ('marker_swap','caster_source_transform'),
    ('duplicate_locator','caster_glb_hierarchy'), ('wrong_parent','caster_glb_hierarchy'),
    ('absent_mesh','caster_glb_structure'), ('moved_mesh','caster_plate_surface'),
    ('nonfinite_vertex','caster_glb_accessor'), ('short_stride','caster_glb_accessor'),
    ('line_primitive','caster_glb_mesh'), ('only_top','caster_plate_surface'),
    ('scale1000','caster_source_transform'), ('wrong_variant','caster_source_identity'),
    ('sparse','caster_glb_accessor'), ('downward_socket','caster_socket_role'),
    ('skinned','caster_source_transform'),
    ('instanced','caster_source_transform'), ('boolean_rotation','caster_source_transform'),
))
def test_caster_requires_actual_bound_geometry(case: str, code: str) -> None:
    raw, _ = inputs(ROOT, HISTORY)
    asset = unique(array(json_object(raw['asset_manifest']).get('assets')), 'variant', 'variant:caster:CAST-SLAB')
    original = Glb.read(raw['glb'])
    document = copy.deepcopy(original.document)
    data = bytearray(original.binary)
    nodes = array(document['nodes'])
    work = object_value(nodes[217])
    primitive = object_value(array(object_value(array(document['meshes'])[194])['primitives'])[0])
    accessor = object_value(array(document['accessors'])[445])
    view = object_value(array(document['bufferViews'])[int(accessor['bufferView'])])
    offset = int(view.get('byteOffset',0)) + int(accessor.get('byteOffset',0))
    match case:
        case 'role_swap':
            unique(array(asset['sockets']), 'id', 'work')['forms'] = ['LIQUID_STEEL']
        case 'marker_swap':
            entry = object_value(nodes[150])
            work['translation'], entry['translation'] = entry['translation'], work['translation']
        case 'duplicate_locator':
            nodes.append(copy.deepcopy(work))
            array(object_value(nodes[218])['children']).append(len(nodes)-1)
        case 'wrong_parent':
            array(object_value(nodes[218])['children']).remove(217)
            object_value(nodes[150])['children'] = [217]
        case 'absent_mesh':
            del work['mesh']
        case 'moved_mesh' | 'nonfinite_vertex':
            for i in range(int(accessor['count'])):
                position = offset + i*int(view.get('byteStride',12))
                x = struct.unpack_from('<f',data,position)[0]
                struct.pack_into('<f',data,position,x+1 if case == 'moved_mesh' else float('nan'))
        case 'short_stride':
            view['byteStride'] = 8
        case 'line_primitive':
            primitive['mode'] = 1
        case 'only_top':
            indices = object_value(array(document['accessors'])[186])
            size = {5121:1,5123:2,5125:4}[int(indices['componentType'])]
            indices['byteOffset'] = int(indices.get('byteOffset',0)) + 6*3*size
            indices['count'] = 6
        case 'scale1000':
            object_value(nodes[218])['scale'] = [1000,1000,1000]
        case 'wrong_variant':
            asset = unique(array(json_object(raw['asset_manifest'])['assets']), 'variant', 'variant:caster:CAST-BLOOM')
        case 'sparse':
            accessor['sparse'] = {'count':1}
        case 'downward_socket':
            unique(array(asset['sockets']), 'id', 'work')['normal'] = [0,-1,0]
        case 'skinned':
            work['skin'] = 0
        case 'instanced':
            work['extensions'] = {'EXT_mesh_gpu_instancing':{'attributes':{'TRANSLATION':445}}}
        case 'boolean_rotation':
            work['rotation'] = [False,False,False,True]
    with pytest.raises(WorldContractError) as caught:
        measure_asset(asset,Glb(document,bytes(data)))
    assert caught.value.code == code, (caught.value.code,caught.value.reference)


def test_caster_disconnected_receiver_rim_is_not_actual_tundish() -> None:
    raw, _ = inputs(ROOT,HISTORY)
    mesh = Glb.read(raw['glb']).mesh('tundish')
    top = max(v[1] for v in mesh.vertices)
    isolated = Mesh(mesh.vertices, tuple(triangle for triangle in mesh.triangles
        if min(mesh.vertices[i][1] for i in triangle) >= top-.00001), mesh.translation)
    with pytest.raises(WorldContractError) as caught:
        receiver_lip(isolated)
    assert caught.value.code == 'caster_receiver_lip'


def test_caster_rejects_truncated_glb_and_changed_owner_pose() -> None:
    raw, _ = inputs(ROOT,HISTORY)
    with pytest.raises(WorldContractError) as caught:
        Glb.read(raw['glb'][:-1])
    assert caught.value.code == 'caster_glb_binary'
    source = load_registration(ROOT,HISTORY)
    old = load_candidate(ROOT,HISTORY)
    wrong = old.model_copy(update={'owners':tuple(owner.model_copy(update={'pose':owner.pose.model_copy(
        update={'position':(543.,0.,10.)})}) if owner.id == 'CAST-SLAB' else owner for owner in old.owners)})
    with pytest.raises(WorldContractError) as caught:
        validate_candidate(wrong,source)
    assert caught.value.code == 'caster_owner_pose'


def test_caster_work_node_cannot_be_another_port_alias() -> None:
    source = load_registration(ROOT,HISTORY)
    old = load_candidate(ROOT,HISTORY)
    shared = old.ports[0].model_copy(update={'node_id':'v2:n:CAST-SLAB:work'})
    wrong = old.model_copy(update={'ports':(shared,*old.ports[1:])})
    with pytest.raises(WorldContractError) as caught:
        corrected_candidate(wrong,source)
    assert caught.value.code == 'caster_work_alias'


def test_caster_liquid_mode_cannot_be_added_to_solid_work_port() -> None:
    source = load_registration(ROOT,HISTORY)
    old = load_candidate(ROOT,HISTORY)
    wrong = old.model_copy(update={'ports':tuple(port.model_copy(update={'modes':('roller','ladle')})
        if port.id == 'v2:p:CAST-SLAB:work' else port for port in old.ports)})
    with pytest.raises(WorldContractError) as caught:
        corrected_candidate(wrong,source)
    assert caught.value.code == 'caster_work_identity'


@pytest.mark.parametrize('kind,original_sha', (
    ('ports', 'd9b5a85837d43d3754c5e465b93163826fc4efaac35654245cd424990ecdf7bb'),
    ('slots', '83a4b77001d06c81edd13720c21db14d8d9c5ca528c1ad5cf4f27f4a6e66b903'),
))
def test_caster_rejects_original_same_socket_alias_on_another_node(kind: str, original_sha: str) -> None:
    source = load_registration(ROOT, HISTORY)
    data = json.loads(candidate_bytes(load_candidate(ROOT, HISTORY)))
    work = next(port for port in data['ports'] if port['id'] == 'v2:p:CAST-SLAB:work')
    node = next(node for node in data['nodes'] if node['id'] == work['node_id'])
    alias_id = 'v2:audit:caster:other-' + kind
    alias_node = {**node, 'id': alias_id + '-node'}
    data['nodes'].append(alias_node)
    alias = {**work, 'id': alias_id, 'node_id': alias_node['id']}
    if kind == 'slots':
        del alias['modes']
    data[kind].append(alias)
    raw = json.dumps(data).encode()
    (evidence() / ('caster-original-alias-' + kind + '.json')).write_bytes(raw)
    world = parse_world(raw)
    assert sha256(candidate_bytes(world)).hexdigest() == original_sha
    with pytest.raises(WorldContractError) as caught:
        corrected_candidate(world, source)
    assert caught.value.code == 'caster_work_alias'


@pytest.mark.parametrize('triangle,original_indices', ((6, (10, 22, 19)), (7, (10, 19, 7))))
def test_caster_rejects_each_original_top_triangle_reversal(triangle: int, original_indices: tuple[int, ...]) -> None:
    raw, _ = inputs(ROOT, HISTORY)
    asset = unique(array(json_object(raw['asset_manifest'])['assets']), 'variant', 'variant:caster:CAST-SLAB')
    glb = Glb.read(raw['glb'])
    node = next(object_value(row) for row in array(glb.document['nodes']) if object_value(row).get('name') == 'work_contact')
    primitive = object_value(array(object_value(array(glb.document['meshes'])[int(node['mesh'])])['primitives'])[0])
    accessor = object_value(array(glb.document['accessors'])[int(primitive['indices'])])
    view = object_value(array(glb.document['bufferViews'])[int(accessor['bufferView'])])
    fmt = '<' + {5121: 'B', 5123: 'H', 5125: 'I'}[int(accessor['componentType'])] * 3
    offset = int(view.get('byteOffset', 0)) + int(accessor.get('byteOffset', 0)) + triangle * struct.calcsize(fmt)
    binary = bytearray(glb.binary)
    indices = struct.unpack_from(fmt, binary, offset)
    assert indices == original_indices
    struct.pack_into(fmt, binary, offset, indices[0], indices[2], indices[1])
    label = 'caster-original-reversal-' + str(triangle)
    (evidence() / (label + '-document.json')).write_text(json.dumps(glb.document))
    (evidence() / (label + '.bin')).write_bytes(binary)
    with pytest.raises(WorldContractError) as caught:
        measure_asset(asset, Glb(glb.document, bytes(binary)))
    assert caught.value.code == 'caster_plate_surface'


@pytest.mark.parametrize('target,code', (
    ('work_normal', 'caster_socket_role'), ('entry_normal', 'caster_socket_role'),
    ('root_rotation', 'caster_source_transform'),
    ('work_contact_rotation', 'caster_source_transform'), ('entry_contact_rotation', 'caster_source_transform'),
    ('work_rotation', 'caster_socket_role'), ('entry_rotation', 'caster_socket_role'),
))
def test_caster_manifest_vectors_reject_boolean_numbers(target: str, code: str) -> None:
    raw, _ = inputs(ROOT, HISTORY)
    asset = unique(array(json_object(raw['asset_manifest'])['assets']), 'variant', 'variant:caster:CAST-SLAB')
    name, field = target.rsplit('_', 1)
    if name in ('work', 'entry'):
        row = unique(array(asset['sockets']), 'id', name)
    else:
        lod = next(object_value(row) for row in array(asset['lods']) if object_value(row).get('level') == 0)
        row = unique(array(lod['nodes']), 'id', name)
    if field == 'normal':
        row['normal'] = [False, True, False]
    else:
        object_value(row['transform'])['rotation_xyzw'] = [False, False, False, True]
    (evidence() / ('caster-boolean-' + target + '.json')).write_text(json.dumps(asset))
    with pytest.raises(WorldContractError) as caught:
        measure_asset(asset, Glb.read(raw['glb']))
    assert caught.value.code == code


@pytest.mark.parametrize('normal', ([0, 1], [0, float('nan'), 0], [0, float('inf'), 0], [0, '1', 0]))
def test_caster_manifest_normal_requires_finite_numeric_triplet(normal: list[JsonValue]) -> None:
    raw, _ = inputs(ROOT, HISTORY)
    asset = unique(array(json_object(raw['asset_manifest'])['assets']), 'variant', 'variant:caster:CAST-SLAB')
    unique(array(asset['sockets']), 'id', 'work')['normal'] = normal
    with pytest.raises(WorldContractError) as caught:
        measure_asset(asset, Glb.read(raw['glb']))
    assert caught.value.code == 'caster_socket_role'


def test_caster_registration_rejects_unrelated_broken_world_contact() -> None:
    source = load_registration(ROOT, HISTORY)
    fixed = corrected_candidate(load_candidate(ROOT, HISTORY), source)
    other = next(port for port in fixed.ports if port.owner_id != 'CAST-SLAB')
    broken = fixed.model_copy(update={'nodes': tuple(node.model_copy(update={'position': (9999., 9999., 9999.)})
        if node.id == other.node_id else node for node in fixed.nodes)})
    raw = candidate_bytes(broken)
    (evidence() / 'caster-invalid-world-contact.json').write_bytes(raw)
    with pytest.raises(ValidationError):
        parse_world(raw)
    with pytest.raises(ValidationError):
        validate_candidate(broken, source)


def test_caster_registration_parses_exact_serialized_output(monkeypatch: pytest.MonkeyPatch) -> None:
    source = load_registration(ROOT, HISTORY)
    fixed = corrected_candidate(load_candidate(ROOT, HISTORY), source)
    raw = candidate_bytes(fixed)
    duplicate = b'{"units":"m",' + raw[1:]
    (evidence() / 'caster-invalid-output-duplicate.json').write_bytes(duplicate)
    with pytest.raises(WorldContractError) as caught:
        parse_world(duplicate)
    assert caught.value.code == 'duplicate'
    monkeypatch.setattr(registration, 'candidate_bytes', lambda world: duplicate)
    with pytest.raises(WorldContractError) as caught:
        validate_candidate(fixed, source)
    assert caught.value.code == 'duplicate'
