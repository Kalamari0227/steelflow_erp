import copy
import json
import os
import shutil
from tempfile import TemporaryDirectory
from functools import lru_cache
from hashlib import sha256
from math import pi
from pathlib import Path

import pytest

from app.operations.world_geometry import transform_point
from app.operations.world_types import Footprint, Pose, WorldContractError
from tools.factory_world.miniature_caster_geometry import Glb
from tools.factory_world.miniature_layout import draft_miniature

ROOT = Path(__file__).resolve().parents[3]


@lru_cache(maxsize=1)
def world():
    return draft_miniature(ROOT).finish()


@lru_cache(maxsize=1)
def roller_data():
    from tools.factory_world.miniature_roller_links import build_roller_links
    return build_roller_links(world(), ROOT)


def test_cast_cut_actual_ports_geometry_continuity_and_unchanged_world() -> None:
    from tools.factory_world.miniature_roller_links import PINS, build_roller_links
    before = world().model_dump_json()
    old_path = ROOT / 'shared/factory-world-v2.json'
    old_hash = sha256(old_path.read_bytes()).hexdigest()
    result = roller_data()
    assert build_roller_links(world(), ROOT).model_dump_json() == result.model_dump_json()
    assert world().model_dump_json() == before
    assert sha256(old_path.read_bytes()).hexdigest() == old_hash == 'd2b9ab5afdb064f4f22da193c806ded0af43a2110f815d2ac4b9213b6411562b'
    expected = ((544.4,1.33,10),(546.7,1.33,10),(604,1.33,10),(607.2,1.33,10))
    for port, value in zip(result.ports, expected):
        assert port.position_m == pytest.approx(value, abs=1e-6)
        assert port.declared_max_load_kg == 60000
        assert port.form == 'SLAB'
        assert port.source_node_id == port.source_socket_id + '_contact'
    assert not {n.id for n in result.nodes} & {n.id for n in world().nodes}
    assert not {p.id for p in result.ports} & {p.id for p in world().ports}
    assert [e.kind for e in result.edges] == ['native','bridge','native']
    for edge,left,right in zip(result.edges,result.nodes,result.nodes[1:]):
        assert edge.from_node_id == left.id and edge.to_node_id == right.id
        assert edge.points_m == (left.position_m,right.position_m)
    assert len(result.links[0].source_connection_ids) == 10
    assert len(result.endpoint_overrides) == 2
    proof = result.beds[0].proof
    assert proof.bridge_socket_gap_m == pytest.approx(57.3,abs=1e-6)
    assert proof.native_center_gap_m == pytest.approx(56.95,abs=1e-6)
    assert proof.roller_count == 94
    assert proof.maximum_new_roller_pitch_m <= .65
    assert proof.maximum_support_span_m <= 3
    assert proof.minimum_contacts_under_reference_material >= 2
    assert proof.minimum_com_bracket_margin_m >= 0
    assert proof.contact_height_residual_m < 1e-5
    assert proof.removed_middle_roller_detected
    assert result.beds[0].material_size_m == (2.4,.2,1.35)
    assert result.beds[0].material_com_offset_m == (0.,.1,0.)
    assert result.beds[0].swept_envelope_m.min == pytest.approx((543.2,1.33,9.325),abs=1e-6)
    assert result.beds[0].swept_envelope_m.max == pytest.approx((608.4,1.53,10.675),abs=1e-6)
    assert len([g for g in result.geometry if g.role == 'rail']) == 2
    assert len([g for g in result.geometry if g.role == 'leg']) == 2*proof.leg_pair_count
    assert all(g.size_m[1] > 0 for g in result.geometry)
    assert all(e.scale == (1,1,1) for e in result.equipment)
    assert result.path_admitted is result.physical_admitted is False
    assert result.world_publications == 0 and result.load_admission == 'PENDING'
    assert {s.path:s.sha256 for s in result.sources} == PINS
    evidence = Path(os.environ['TMPDIR']).parent / 'evidence'
    (evidence / 'roller-links.json').write_text(result.model_dump_json(indent=2))
    (evidence / 'roller-proof.json').write_text(json.dumps({
        'source_hashes_before': PINS,
        'source_hashes_after': {p:sha256((ROOT/p).read_bytes()).hexdigest() for p in PINS},
        'old_world_sha256_before': old_hash,'old_world_sha256_after':sha256(old_path.read_bytes()).hexdigest(),
        'input_world_sha256_before':sha256(before.encode()).hexdigest(),
        'input_world_sha256_after':sha256(world().model_dump_json().encode()).hexdigest(),
        'proof':proof.model_dump(mode='json'),'limitations':result.limitations},indent=2))


@pytest.mark.parametrize('damage', ['remove_roller','displace_roller','raise_roller','narrow_roller','remove_legs',
    'remove_shaft','remove_bearing','remove_rail','remove_foot'])
def test_geometry_negative_controls_fail_on_actual_missing_support(damage: str) -> None:
    from tools.factory_world.miniature_roller_links import support_proof
    data = roller_data()
    geometry = list(data.geometry)
    rollers = [p for p in geometry if p.role == 'roller']
    middle = rollers[len(rollers)//2]
    if damage == 'remove_roller':
        geometry.remove(middle)
    elif damage == 'remove_legs':
        geometry = [p for p in geometry if p.role != 'leg']
    elif damage in ('remove_shaft','remove_bearing','remove_rail','remove_foot'):
        role = damage.removeprefix('remove_')
        geometry.remove(next(p for p in geometry if p.role == role))
    else:
        change = {'displace_roller':{'position_m':(middle.position_m[0]+.4,*middle.position_m[1:])},
            'raise_roller':{'position_m':(middle.position_m[0],middle.position_m[1]+.1,middle.position_m[2])},
            'narrow_roller':{'length_m':.8,'size_m':(.32,.32,.8)}}[damage]
        geometry[geometry.index(middle)] = middle.model_copy(update=change)
    bed = data.beds[0]
    owner = next(o for o in world().owners if o.id == 'CAST-SLAB')
    with pytest.raises(WorldContractError) as caught:
        support_proof(tuple(geometry),bed.native_supports,owner.pose,data.ports[0].position_m,data.ports[-1].position_m,bed.material_size_m)
    assert caught.value.code in ('roller_support_gap','roller_contact_geometry','roller_frame_support')


def test_world_obstruction_is_rejected_at_material_or_bed() -> None:
    from tools.factory_world.miniature_roller_links import build_roller_links
    for point,size in (((575.,1.43,10.),(.4,.3,.4)),((575.,.1,11.),(.4,.3,.4)),
        ((575.,1.43,10.),(.00000008,.3,.4))):
        obstruction = Footprint(id='fp:t7-probe',owner_id='t7-probe',pose=Pose(position=point,yaw_rad=0),size_m=size)
        bad = world().model_copy(update={'footprints':(*world().footprints,obstruction)})
        with pytest.raises(WorldContractError) as caught:
            build_roller_links(bad,ROOT)
        assert caught.value.code == 'roller_world_obstruction'


@pytest.mark.parametrize('damage', ['units','height','yaw','mode','duplicate_port'])
def test_wrong_world_frame_or_port_cannot_create_preview(damage: str) -> None:
    from tools.factory_world.miniature_roller_links import build_roller_links
    original = world()
    cutter = next(o for o in original.owners if o.id == 'CUT-SLAB')
    if damage == 'units':
        bad = original.model_copy(update={'units':'mm'})
    elif damage == 'duplicate_port':
        port = original.ports[0].model_copy(update={'id':'v2:t7:roller:port:CAST-SLAB:work'})
        bad = original.model_copy(update={'ports':(*original.ports,port)})
    else:
        update = {'height':{'pose':cutter.pose.model_copy(update={'position':(607.,.1,10.)})},
            'yaw':{'pose':cutter.pose.model_copy(update={'yaw_rad':.1})},'mode':{'modes':('road',)}}[damage]
        bad = original.model_copy(update={'owners':tuple(o.model_copy(update=update) if o.id == cutter.id else o for o in original.owners)})
    with pytest.raises(WorldContractError):
        build_roller_links(bad,ROOT)


@pytest.mark.parametrize('damage', ['form','units','rating','role','node','scale','rotation','moved_mesh'])
def test_source_forms_units_ratings_and_cpu_mesh_are_verified(damage: str) -> None:
    from tools.factory_world.miniature_roller_links import MANIFEST, measure_asset
    asset = copy.deepcopy(next(a for a in json.loads((ROOT/MANIFEST).read_bytes())['assets'] if a['id'] == 'steelflow:shear:CUT-SLAB'))
    glb = Glb.read((ROOT/'public/assets/steelworks/steelmaking/CUT-SLAB-lod0.glb').read_bytes())
    document = copy.deepcopy(glb.document)
    socket = next(s for s in asset['sockets'] if s['id'] == 'entry')
    if damage == 'form':
        socket['forms'] = ['STRIP']
    elif damage == 'units':
        asset['coordinate_system']['length'] = 'mm'
    elif damage == 'rating':
        socket['max_load_kg'] = 500000
    elif damage == 'role':
        socket['role'] = 'work'
    elif damage == 'node':
        socket['node_id'] = 'work_contact'
    elif damage == 'scale':
        next(n for n in document['nodes'] if n['name'] == 'root')['scale'] = [1000,1000,1000]
    elif damage == 'rotation':
        next(n for n in document['nodes'] if n['name'] == 'entry_contact')['rotation'] = [0,0,.1,.994987437]
    elif damage == 'moved_mesh':
        next(n for n in document['nodes'] if n['name'] == 'entry_contact')['translation'][1] += .1
    with pytest.raises(WorldContractError):
        measure_asset(asset,Glb(document,glb.binary),'CUT-SLAB','shear',('entry','work'),'SLAB')


def test_actual_source_bytes_are_pinned() -> None:
    from tools.factory_world.miniature_roller_links import PINS, verified_sources
    with TemporaryDirectory() as directory:
        temporary = Path(directory)
        for relative in PINS:
            target = temporary/relative
            target.parent.mkdir(parents=True,exist_ok=True)
            shutil.copyfile(ROOT/relative,target)
        assert set(verified_sources(temporary)) == set(PINS)
        target = temporary/'public/assets/steelworks/steelmaking/CUT-SLAB-lod0.glb'
        target.write_bytes(target.read_bytes()+b' ')
        with pytest.raises(WorldContractError,match='roller_source_hash'):
            verified_sources(temporary)


def test_rigid_world_transform_preserves_real_dimensions_and_support() -> None:
    from tools.factory_world.miniature_roller_links import build_roller_links
    original = world()
    delta = Pose(position=(100.,3.,-200.),yaw_rad=pi/3)
    def pose(p: Pose) -> Pose:
        return Pose(position=transform_point(p.position,delta),yaw_rad=p.yaw_rad+delta.yaw_rad)
    rotated = original.model_copy(update={'owners':tuple(o.model_copy(update={'pose':pose(o.pose)}) for o in original.owners),
        'footprints':tuple(f.model_copy(update={'pose':pose(f.pose)}) for f in original.footprints)})
    data = build_roller_links(rotated,ROOT)
    assert data.beds[0].length_m == pytest.approx(roller_data().beds[0].length_m)
    assert data.beds[0].proof.roller_count == roller_data().beds[0].proof.roller_count
    assert data.ports[0].position_m == pytest.approx(transform_point(roller_data().ports[0].position_m,delta))


def test_reference_piece_com_is_bracketed_along_the_whole_directed_work_path() -> None:
    data = roller_data()
    stations = sorted([s.center_m[0] for s in data.beds[0].native_supports]
        + [p.position_m[0] for p in data.geometry if p.role == 'roller'])
    first,last = data.ports[0].position_m[0],data.ports[-1].position_m[0]
    half = data.beds[0].material_size_m[0]/2
    least = len(stations)
    minimum_margin = float('inf')
    for index in range(10001):
        com = first+(last-first)*index/10000
        contacts = [x for x in stations if abs(x-com) <= half]
        assert len(contacts) >= 2
        assert min(contacts) <= com <= max(contacts)
        least = min(least,len(contacts))
        minimum_margin = min(minimum_margin,com-min(contacts),max(contacts)-com)
    assert least == data.beds[0].proof.minimum_contacts_under_reference_material
    assert minimum_margin+1e-8 >= data.beds[0].proof.minimum_com_bracket_margin_m


def test_shorter_reference_material_is_not_falsely_continuous_over_native_gap() -> None:
    from tools.factory_world.miniature_roller_links import support_proof
    data = roller_data()
    frame = next(o.pose for o in world().owners if o.id == 'CAST-SLAB')
    with pytest.raises(WorldContractError,match='roller_com_unsupported'):
        support_proof(data.geometry,data.beds[0].native_supports,frame,data.ports[0].position_m,
            data.ports[-1].position_m,(1.,.2,1.35))


def test_independent_one_sided_native_support_margin_probe_is_not_overstated() -> None:
    data = roller_data()
    com = 544.8001
    contacts = sorted(s.center_m[0] for s in data.beds[0].native_supports if abs(s.center_m[0]-com) <= 1.2)
    assert contacts == pytest.approx((544.7000000476837,545.7999999523163))
    probe_margin = min(com-contacts[0],contacts[-1]-com)
    assert probe_margin == pytest.approx(.1000999523163)
    assert data.beds[0].proof.minimum_com_bracket_margin_m <= probe_margin
    assert data.beds[0].proof.minimum_com_bracket_margin_m == pytest.approx(.09999997615814227)
