from functools import lru_cache
from hashlib import sha256
from pathlib import Path
import json
import os
import shutil
import struct
from tempfile import TemporaryDirectory

import pytest

from app.operations.world_types import Footprint, Pose, WorldContractError
from tools.factory_world.miniature_layout import draft_miniature

ROOT = Path(__file__).resolve().parents[3]


@lru_cache(maxsize=1)
def world():
    return draft_miniature(ROOT).finish()


@lru_cache(maxsize=1)
def stations():
    from tools.factory_world.miniature_road_stations import build_road_stations
    return build_road_stations(world(), ROOT)


def test_vehicle_service_circuits_use_actual_directed_roads_without_world_mutation():
    from tools.factory_world.miniature_road_stations import build_road_stations
    original = world().model_dump_json()
    old_hash = sha256((ROOT / 'shared/factory-world-v2.json').read_bytes()).hexdigest()
    data = stations()
    assert build_road_stations(world(), ROOT).model_dump_json() == data.model_dump_json()
    assert world().model_dump_json() == original
    assert sha256((ROOT / 'shared/factory-world-v2.json').read_bytes()).hexdigest() == old_hash
    evidence_root = os.environ.get('ASSET_LOADER_EVIDENCE_ROOT')
    if evidence_root is not None:
        output = Path(evidence_root).parent / 'road-stations.json'
        output.write_text(data.model_dump_json(indent=2) + '\n')
    by_scope = {s.source_id: s for s in data.stations}
    assert set(by_scope) == {
        'scope:receiving:arrival', 'scope:receiving:weigh', 'scope:receiving:inspection',
        'scope:road:dispatch', 'scope:road:wait', 'scope:road:secure',
        'scope:road:weigh', 'scope:road:gate-out',
    }
    ports = {p.id: p for p in data.ports}
    for station in data.stations:
        port = ports[station.port_id]
        assert port.id not in {p.id for p in world().ports}
        assert port.socket_id == 'vehicle-stop'
        assert port.owner_id == station.owner_id
        assert port.node_id == 'v2:n:' + station.owner_id + ':dock'
        assert port.position_m == (station.position_m[0], 2, station.position_m[2])
        assert station.profile_ids == ('truck',)
        assert station.custody == 'vehicle_retained'
        assert station.source_execution_kind == ('transport' if station.role == 'gate-out' else 'logistics')
    service = {(link.from_source_id, link.to_source_id): link for link in data.links
               if link.kind == 'vehicle_service'}
    for left, right in (
        ('scope:receiving:arrival', 'scope:receiving:weigh'),
        ('scope:receiving:weigh', 'scope:receiving:inspection'),
        ('scope:road:dispatch', 'scope:road:wait'),
        ('scope:road:secure', 'scope:road:weigh'),
        ('scope:road:weigh', 'scope:road:gate-out'),
    ):
        link = service[left, right]
        assert link.node_ids[0] == ports[by_scope[left].port_id].node_id
        assert link.node_ids[-1] == ports[by_scope[right].port_id].node_id
        edges = {e.id: e for e in world().segments}
        for sid, a, b in zip(link.edge_ids, link.node_ids, link.node_ids[1:]):
            assert edges[sid].from_node_id == a and edges[sid].to_node_id == b
            assert edges[sid].mode == 'road'
        assert link.profile_ids == ('truck',)
        assert len(link.tyre_paths_m) == 6
        for left, right in link.tyre_paths_m:
            assert left[1] == pytest.approx(0, abs=1e-5) and right[1] == pytest.approx(0, abs=1e-5)
            assert right[0]-left[0] == link.length_m
    assert ('scope:road:wait', 'scope:road:secure') not in service


def test_truck_tyres_flush_scale_and_queue_are_measured_with_separate_ratings():
    data = stations()
    native = data.source_vehicle
    assert native.asset_id == 'steelflow:transport:truck-flatbed'
    assert len(native.tyre_contacts_m) == 6
    assert sorted({round(p[0], 4) for p in native.tyre_contacts_m}) == [-6.5, -4.7, 6.7]
    assert sorted({round(p[2], 4) for p in native.tyre_contacts_m}) == [-1.12, 1.12]
    assert max(abs(p[1]) for p in native.tyre_contacts_m) < 1e-5
    assert native.native_body_size_m[2] == pytest.approx(3.04002)
    assert [(r.socket_id, r.node_id, r.forms, r.value_kg) for r in native.ratings] == [
        ('support', 'deck_load_contact', ('COIL', 'PACKAGED'), 40000),
        ('load', 'deck_load_contact', ('COIL', 'PACKAGED'), 40000),
    ]
    primitives = {g.id: g for g in data.geometry}
    for station in data.stations:
        assert station.road_width_m == 10
        assert station.required_stopping_length_m == 20
        assert station.usable_stopping_length_m == 24
        assert station.clear_width_m == pytest.approx(5.04002)
        assert station.ground_m == 0
        assert station.scale_reading_kg is None and station.scale_wll_kg is None
        assert station.calibration == 'PENDING'
        assert station.footprint_m.min[2] >= station.position_m[2] - 5
        assert station.footprint_m.max[2] <= station.position_m[2] + 5
        if station.role == 'weigh':
            deck = next(primitives[g] for g in station.geometry_ids if primitives[g].role == 'scale_deck')
            assert deck.position_m[1] + deck.size_m[1] / 2 == pytest.approx(0)
            assert deck.size_m[0] >= 20 and deck.size_m[2] >= 5.04002
            surfaces = [primitives[g] for g in station.geometry_ids if primitives[g].role == 'road_surface'
                        and ':surface:' in primitives[g].id]
            assert len(surfaces) == 2
            for surface in surfaces:
                assert abs(surface.position_m[2]-deck.position_m[2]) == pytest.approx((surface.size_m[2]+deck.size_m[2])/2)
        if station.role in ('arrival', 'wait'):
            assert station.queue_positions == 2
            assert station.queue_length_m == 56
    assert not data.path_admitted and not data.physical_admitted
    assert data.world_publications == 0


def test_cargo_boundaries_and_empty_return_stay_conditional():
    data = stations()
    overridden = {row.source_id for row in data.endpoint_overrides}
    for source in ('scope:receiving:unload', 'scope:receiving:store', 'scope:road:load',
                   'scope:road:customer-unload', 'scope:road:customer-accept'):
        assert source not in overridden
        assert source in {row.source_id for row in data.pending_handoffs}
    for override in data.endpoint_overrides:
        assert override.mode == 'road' and override.socket_id == 'vehicle-stop'
        assert override.branch_kind == ('receipt' if override.source_id.startswith('scope:receiving:') else 'dispatch')
    returning = next(link for link in data.links if link.kind == 'empty_return_candidate')
    assert returning.from_port_id == 'v2:p:road-dispatch:customer-accept:dock'
    assert returning.to_source_id == 'scope:road:wait'
    assert returning.custody == 'empty_vehicle_pending'
    assert returning.pending_checks == ('customer_unload_and_acceptance', 'empty_vehicle_assertion', 'stopped_reverse_maneuver')
    assert returning.edge_ids == tuple(f'road:shared:{i}:back' for i in range(328, 322, -1))
    approaches = [link for link in data.links if link.kind == 'dock_approach_only']
    assert {link.to_port_id for link in approaches} == {
        'v2:p:receiving:unload:dock', 'v2:p:road-dispatch:load:dock',
    }
    assert all(link.custody == 'handoff_pending' for link in approaches)
    store = next(h for h in data.pending_handoffs if h.source_id == 'scope:receiving:store')
    assert store.owner_id is None and store.transport_port_id is None
    assert any(h.owner_id == 'WAREHOUSE' for h in data.pending_handoffs)


@pytest.mark.parametrize('fault', ['swapped_facility', 'footprint_owner', 'dock_owner', 'wrong_node', 'work_as_dock', 'dock_mode', 'units'])
def test_bad_facility_alignment_or_generic_work_cannot_become_vehicle_stop(fault):
    from tools.factory_world.miniature_road_stations import build_road_stations
    current = world()
    target = next(p for p in current.ports if p.id == 'v2:p:receiving:weighbridge:dock')
    if fault == 'swapped_facility':
        owner = next(o for o in current.owners if o.id == target.owner_id)
        replacement = owner.model_copy(update={'pose': owner.pose.model_copy(update={'position': (340, 0, -1080)})})
        bad = current.model_copy(update={'owners': tuple(replacement if o.id == owner.id else o for o in current.owners)})
    elif fault == 'units':
        bad = current.model_copy(update={'units': 'mm'})
    elif fault == 'footprint_owner':
        bad = current.model_copy(update={'footprints': tuple(
            f.model_copy(update={'owner_id': 'receiving:unload'}) if f.id == 'fp:'+target.owner_id else f
            for f in current.footprints)})
    else:
        update = {
            'dock_owner': {'owner_id': 'receiving:unload'},
            'wrong_node': {'node_id': 'v2:n:receiving:unload:dock'},
            'work_as_dock': {'socket_id': 'work'},
            'dock_mode': {'modes': ('roller',)},
        }[fault]
        bad = current.model_copy(update={'ports': tuple(p.model_copy(update=update) if p.id == target.id else p for p in current.ports)})
    with pytest.raises(WorldContractError):
        build_road_stations(bad, ROOT)


@pytest.mark.parametrize('fault', ['mode', 'reverse', 'polyline', 'profile', 'width', 'height', 'missing'])
def test_real_lane_edge_direction_and_profile_are_required(fault):
    from tools.factory_world.miniature_road_stations import build_road_stations
    current = world()
    edge = next(s for s in current.segments if s.id == 'road:shared:75:out')
    if fault in ('profile', 'width', 'height'):
        update = {'profile': {'profile_ids': ('forklift',)}, 'width': {'width_m': 4}, 'height': {'height_m': 2}}[fault]
        spatial = current.spatial.model_copy(update={'segment_policies': tuple(
            p.model_copy(update=update) if p.segment_id == edge.id else p for p in current.spatial.segment_policies)})
        bad = current.model_copy(update={'spatial': spatial})
    else:
        update = {'mode': {'mode': 'rail'},
                  'reverse': {'from_node_id': edge.to_node_id, 'to_node_id': edge.from_node_id, 'points': tuple(reversed(edge.points))},
                  'polyline': {'points': (edge.points[0], (85, 2, -1000), edge.points[-1])},
                  'missing': {}}[fault]
        bad = current.model_copy(update={'segments': tuple(s.model_copy(update=update) if s.id == edge.id else s
            for s in current.segments if fault != 'missing' or s.id != edge.id)})
    with pytest.raises(WorldContractError):
        build_road_stations(bad, ROOT)


@pytest.mark.parametrize('point,size,yaw', [((85, 1, -1040), (1, 2, 1), 0),
    ((170, 1, -1040), (1, 2, 1), .4), ((-35, 1, -1040), (.01, 2, .01), 0)])
def test_collision_on_path_station_and_queue_fails_closed(point, size, yaw):
    from tools.factory_world.miniature_road_stations import build_road_stations
    obstacle = Footprint(id='fp:road-probe', owner_id='road-probe', pose=Pose(position=point, yaw_rad=yaw), size_m=size)
    bad = world().model_copy(update={'footprints': (*world().footprints, obstacle)})
    with pytest.raises(WorldContractError, match='road_station_obstruction'):
        build_road_stations(bad, ROOT)


@pytest.mark.parametrize('fault', ['missing_deck', 'raised_deck', 'short_deck', 'post_collision', 'missing_queue'])
def test_damage_to_actual_station_solids_fails_geometric_proof(fault):
    from tools.factory_world.miniature_road_stations import validate_station_geometry
    data = stations()
    station = next(s for s in data.stations if s.role == ('wait' if fault == 'missing_queue' else 'weigh'))
    geometry = [g for g in data.geometry if g.station_id == station.id]
    if fault.startswith('missing_'):
        role = 'scale_deck' if fault == 'missing_deck' else 'queue_marking'
        geometry.remove(next(g for g in geometry if g.role == role))
    else:
        target = next(g for g in geometry if g.role == ('checkpoint_post' if fault == 'post_collision' else 'scale_deck'))
        x, y, z = target.position_m
        update = {'raised_deck': {'position_m': (x, y+.2, z)},
                  'short_deck': {'size_m': (8, target.size_m[1], target.size_m[2])},
                  'post_collision': {'position_m': (x, y, station.position_m[2])}}[fault]
        geometry[geometry.index(target)] = target.model_copy(update=update)
    with pytest.raises(WorldContractError):
        validate_station_geometry(station, tuple(geometry), data.source_vehicle)


def test_original_source_bytes_are_pinned_and_modified_current_design_is_rejected():
    from tools.factory_world.miniature_road_stations import PINS, ORIGINAL_PINS, HISTORY, source_bytes
    _, sources = source_bytes(ROOT)
    for source in sources:
        assert sha256(Path(source.resolved_path).read_bytes()).hexdigest() == source.sha256
    with TemporaryDirectory(dir=os.environ.get('TMPDIR')) as directory:
        root = Path(directory)
        for relative in PINS:
            target = root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / relative, target)
        for relative in ORIGINAL_PINS:
            target = root / HISTORY / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            original = next(s for s in sources if s.path == HISTORY+'/'+relative)
            shutil.copyfile(original.resolved_path, target)
        (root / 'assets/source/transport/road.py').write_bytes(b'changed-source')
        with pytest.raises(WorldContractError, match='road_station_source_hash'):
            source_bytes(root)


@pytest.mark.parametrize('fault', ['units', 'rating', 'form', 'raised_tyre', 'scaled_tyre', 'renamed_tyre'])
def test_native_source_geometry_and_scoped_ratings_are_not_inherited_by_name(fault):
    from tools.factory_world.miniature_road_stations import MANIFEST, GLB, measure_truck, source_bytes
    from tools.factory_world.miniature_caster_geometry import Glb
    raw, _ = source_bytes(ROOT)
    manifest = json.loads(raw[MANIFEST])
    asset = next(a for a in manifest['assets'] if a['id'] == 'steelflow:transport:truck-flatbed')
    glb_raw = raw[GLB]
    if fault in ('units', 'rating', 'form'):
        if fault == 'units':
            asset['coordinate_system']['length'] = 'mm'
        else:
            asset['sockets'][0]['max_load_kg' if fault == 'rating' else 'forms'] = 500000 if fault == 'rating' else ['SLAB']
    else:
        glb = Glb.read(glb_raw)
        node = next(n for n in glb.document['nodes'] if n.get('name') == 'wheel_rotation_tyre')
        node.update({'raised_tyre': {'translation': [0, .2, 0]}, 'scaled_tyre': {'scale': [2,2,2]},
                     'renamed_tyre': {'name': 'not_a_contact'}}[fault])
        encoded = json.dumps(glb.document).encode()
        encoded += b' ' * (-len(encoded) % 4)
        binary = glb.binary + b'\0' * (-len(glb.binary) % 4)
        glb_raw = struct.pack('<III', 0x46546c67, 2, 28+len(encoded)+len(binary))
        glb_raw += struct.pack('<II',len(encoded),0x4e4f534a)+encoded+struct.pack('<II',len(binary),0x004e4942)+binary
    with pytest.raises(WorldContractError):
        measure_truck(json.dumps(manifest).encode(), glb_raw)


@pytest.mark.parametrize('fault', ['shifted_scale', 'offset_scale_x', 'missing_scale', 'lowered_road', 'missing_road',
    'displaced_road', 'short_road', 'narrow_road', 'road_lateral_hole', 'tilted_scale'])
def test_actual_top_faces_support_all_six_tyres_and_aperture_without_holes(fault):
    from tools.factory_world.miniature_road_stations import validate_station_geometry
    data = stations()
    scale_case = fault in ('shifted_scale', 'offset_scale_x', 'missing_scale', 'road_lateral_hole', 'tilted_scale')
    station = next(s for s in data.stations if s.role == ('weigh' if scale_case else 'wait'))
    geometry = [g for g in data.geometry if g.station_id == station.id]
    role = 'scale_deck' if fault in ('shifted_scale','offset_scale_x','missing_scale','tilted_scale') else 'road_surface'
    target = next(g for g in geometry if g.role == role)
    x, y, z = target.position_m
    length, height, width = target.size_m
    if fault in ('missing_road','missing_scale'):
        geometry.remove(target)
    else:
        update = {
            'shifted_scale': {'position_m': (x,y,z+2.2)},
            'offset_scale_x': {'position_m': (x+1,y,z), 'size_m': (20,height,width)},
            'lowered_road': {'position_m': (x,y-1,z)},
            'displaced_road': {'position_m': (x+1,y,z), 'size_m': (length-2,height,width)},
            'short_road': {'size_m': (2,height,width)},
            'narrow_road': {'size_m': (length,height,1)},
            'road_lateral_hole': {'size_m': (length,height,width/2)},
            'tilted_scale': {'yaw_rad': .1},
        }[fault]
        geometry[geometry.index(target)] = target.model_copy(update=update)
    station = station.model_copy(update={'geometry_ids': tuple(g.id for g in geometry)})
    rejected = None
    try:
        validate_station_geometry(station, tuple(geometry), data.source_vehicle)
    except WorldContractError as error:
        rejected = error.code
    evidence = os.environ.get('ASSET_LOADER_EVIDENCE_ROOT')
    if evidence is not None:
        output = Path(evidence).parent / ('road-surface-negative-'+fault+'.json')
        output.write_text(json.dumps({'station': station.model_dump(mode='json'),
            'geometry': [g.model_dump(mode='json') for g in geometry],
            'source_vehicle': data.source_vehicle.model_dump(mode='json'),
            'accepted': rejected is None, 'rejection_code': rejected}, indent=2)+'\n')
        shutil.copyfile(ROOT / 'tools/factory_world/miniature_road_stations.py',
            Path(evidence).parent / 'road-validator-source.py')
    assert rejected is not None, f'unsupported tyre/aperture geometry accepted: {fault}'


@pytest.mark.parametrize('hole_axis,hole_offset,hole_width', [(2, 1.17, .02), (0, 0., .02), (0, -12., .0001)])
def test_full_tread_and_continuous_approach_detect_holes_missed_by_static_centres(hole_axis, hole_offset, hole_width):
    from tools.factory_world.miniature_road_stations import validate_station_geometry
    data = stations()
    station = next(s for s in data.stations if s.role == 'dispatch')
    geometry = [g for g in data.geometry if g.station_id == station.id]
    road = next(g for g in geometry if g.role == 'road_surface')
    lower = road.position_m[hole_axis]-road.size_m[hole_axis]/2
    upper = road.position_m[hole_axis]+road.size_m[hole_axis]/2
    center = station.position_m[hole_axis]+hole_offset
    pieces = []
    for index,(a,b) in enumerate(((lower,center-hole_width/2),(center+hole_width/2,upper))):
        position, size = list(road.position_m), list(road.size_m)
        position[hole_axis], size[hole_axis] = (a+b)/2, b-a
        pieces.append(road.model_copy(update={'id':road.id+f':part:{index}',
            'position_m':tuple(position),'size_m':tuple(size)}))
    geometry[geometry.index(road):geometry.index(road)+1] = pieces
    station = station.model_copy(update={'geometry_ids':tuple(g.id for g in geometry)})
    for contact in data.source_vehicle.tyre_contacts_m:
        coordinate = station.position_m[hole_axis]+contact[hole_axis]
        assert coordinate < center-hole_width/2 or coordinate > center+hole_width/2
    with pytest.raises(WorldContractError, match='road_station_surface_gap'):
        validate_station_geometry(station,tuple(geometry),data.source_vehicle)


def test_source_six_full_tyre_projections_cross_exact_lane_deck_seams():
    from tools.factory_world.miniature_road_stations import validate_station_geometry
    data = stations()
    for tyre in data.source_vehicle.tyre_footprints:
        assert tyre.max_m[0]-tyre.min_m[0] == pytest.approx(1.4,abs=1e-5)
        assert tyre.max_m[2]-tyre.min_m[2] == pytest.approx(.24,abs=1e-5)
        assert all(abs(p[1]) < 1e-5 for p in tyre.ground_contact_points_m)
    for station in data.stations:
        geometry = tuple(g for g in data.geometry if g.station_id == station.id)
        proof = validate_station_geometry(station,geometry,data.source_vehicle)
        assert proof == station.surface_proof
        assert proof.test_pose_m == station.position_m
        assert len(proof.pose_contacts_m) == len(proof.tyre_sweeps_m) == 6
        assert proof.approach_start_m[0] == station.position_m[0]-24-station.queue_length_m
        assert proof.approach_end_m[0] == station.position_m[0]+24
        assert proof.covered_apron_area_m2 == (72+station.queue_length_m)*10
        for sweep in proof.tyre_sweeps_m:
            assert sweep.min[0] < station.position_m[0]-12
            assert sweep.max[0] > station.position_m[0]+12


@pytest.mark.parametrize('fault', ['pitch', 'roll', 'raised_road', 'overlap'])
def test_support_faces_reject_tilt_step_and_solid_penetration(fault):
    from tools.factory_world.miniature_road_stations import validate_station_geometry
    data = stations()
    station = next(s for s in data.stations if s.role == 'weigh')
    geometry = [g for g in data.geometry if g.station_id == station.id]
    target = next(g for g in geometry if g.role == ('scale_deck' if fault in ('pitch','roll') else 'road_surface'))
    if fault == 'overlap':
        deck = next(g for g in geometry if g.role == 'scale_deck')
        geometry.append(deck.model_copy(update={'id':deck.id+':duplicate','role':'road_surface'}))
    else:
        update = {'pitch':{'pitch_rad':.01},'roll':{'roll_rad':.01},
            'raised_road':{'position_m':(target.position_m[0],target.position_m[1]+.01,target.position_m[2])}}[fault]
        geometry[geometry.index(target)] = target.model_copy(update=update)
    station = station.model_copy(update={'geometry_ids':tuple(g.id for g in geometry)})
    with pytest.raises(WorldContractError):
        validate_station_geometry(station,tuple(geometry),data.source_vehicle)
