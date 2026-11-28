import json
import math
from dataclasses import asdict, dataclass
from hashlib import sha256
from pathlib import Path, PurePosixPath

from pydantic import JsonValue

from app.operations.world_contract import FactoryWorld, parse_world
from app.operations.world_types import Owner, Point, Pose, require
from .miniature_caster_geometry import Glb, array, identity_vector, integer, json_object, object_value, plate_top, point, receiver_lip
from .miniature_receiver_models import PinnedDocument, ReceiverDocuments
from .miniature_contacts import receiver_diagnostics
from .miniature_reconciliation_io import DocumentReference, ReconciliationInputFiles, reconcile_from_files

INPUTS = 'shared/fixtures/miniature-cast-slab-registration-inputs.json'
INPUTS_SHA = '879325e1bb515772166517e5ff9928bcc765be9d8d1cd4a2cde176f617fbc472'


def unique(rows: list[JsonValue], key: str, value: str) -> dict[str, JsonValue]:
    selected = [object_value(row) for row in rows if object_value(row).get(key) == value]
    require(len(selected) == 1, 'caster_source_identity', key + ':' + value)
    return selected[0]


def pinned(reference: DocumentReference, root: Path, history: Path) -> bytes:
    require(root.is_absolute() and history.is_absolute(), 'caster_input_root', 'absolute roots')
    relative = PurePosixPath(reference.path)
    require(not relative.is_absolute() and '..' not in relative.parts and bool(relative.parts), 'caster_input_path', reference.path)
    path = root if reference.origin == 'current' else history
    for part in relative.parts:
        path /= part
        require(not path.is_symlink(), 'caster_input_path', reference.path)
    require(path.is_file(), 'caster_input_file', reference.path)
    return PinnedDocument(raw=path.read_bytes(), expected_sha256=reference.sha256).verified(reference.path)


def inputs(root: Path, history: Path) -> tuple[dict[str, bytes], dict[str, DocumentReference]]:
    raw = pinned(DocumentReference(origin='current', path=INPUTS, sha256=INPUTS_SHA), root, history)
    data = json_object(raw)
    require(data.get('schema_version') == 1, 'caster_input_schema', INPUTS)
    refs = {name: DocumentReference.model_validate_json(json.dumps(data[name]))
        for name in ('source', 'glb', 'asset_manifest', 'renderer', 'reconciliation', 'native_witness')}
    return {name: pinned(ref, root, history) for name, ref in refs.items()}, refs


@dataclass(frozen=True)
class ApproachIssue:
    code: str
    reference: str
    footprint_id: str | None
    interference_witness_m: Point | None


@dataclass(frozen=True)
class Registration:
    owner_position_m: Point
    solid_socket_local_m: Point
    solid_socket_world_m: Point
    solid_surface_world_m: Point
    liquid_entry_world_m: Point
    receiver_lip_world_m: Point
    receiver_inradius_m: float
    r4_receiver_inradius_m: float
    source_lip_to_r4_residual_m: float
    source_radius_to_r4_residual_m: float
    r4_lip_world_m: Point
    r4_vessel_seat_world_m: Point
    r4_target_vessel_world_m: Point
    world_from_r4_m: Point
    r4_track_reference_world_m: Point
    r4_support_pair: tuple[str, str]
    r4_material_version_id: str
    fixture_payload_kg: int
    asset_limit_kg: int
    original_approach_connected: bool
    original_approach_issue: ApproachIssue
    source_face_triangles: tuple[int, ...]
    lip_inner_vertices: int
    inputs_sha256: tuple[tuple[str, str], ...]


def measure_asset(asset: dict[str, JsonValue], glb: Glb) -> tuple[Point, Point, Point, float, tuple[int, ...], int, Point]:
    require(asset.get('id') == 'steelflow:caster:CAST-SLAB' and asset.get('variant') == 'variant:caster:CAST-SLAB'
        and asset.get('placement_ids') == ['equipment:CAST-SLAB'], 'caster_source_identity', 'CAST-SLAB')
    require(asset.get('coordinate_system') == {'length': 'm', 'up': '+Y', 'forward': '+X', 'handedness': 'right', 'angle': 'rad'}
        and asset.get('root_node_id') == 'root', 'caster_source_transform', 'coordinate system')
    lods = [object_value(row) for row in array(asset.get('lods')) if object_value(row).get('level') == 0]
    require(len(lods) == 1, 'caster_source_identity', 'LOD0')
    root = unique(array(lods[0].get('nodes')), 'id', 'root')
    root_transform = object_value(root.get('transform'))
    require(root.get('parent_id') is None and root.get('locator') == 'root'
        and point(root_transform.get('position_m')) == (0, 0, 0)
        and identity_vector(root_transform.get('rotation_xyzw'), (0., 0., 0., 1.)), 'caster_source_transform', 'manifest root')
    sockets = array(asset.get('sockets'))
    measured = []
    work_triangles: tuple[int, ...] = ()
    for role, form in (('work', 'SLAB'), ('entry', 'LIQUID_STEEL')):
        socket = unique(sockets, 'id', role)
        semantic = role + '_contact'
        require(socket.get('node_id') == semantic and socket.get('role') == role and socket.get('forms') == [form]
            and identity_vector(socket.get('normal'), (0., 1., 0.)) and socket.get('max_load_kg') == 60000,
            'caster_socket_role', role)
        transform = object_value(socket.get('transform'))
        offset = point(transform.get('position_m'))
        require(identity_vector(transform.get('rotation_xyzw'), (0., 0., 0., 1.)) and offset[0] == offset[2] == 0,
            'caster_socket_role', role + ':offset')
        mesh = glb.mesh(semantic)
        declared_node = unique(array(lods[0].get('nodes')), 'id', semantic)
        require(declared_node.get('parent_id') == 'root' and declared_node.get('locator') == 'root/' + semantic,
            'caster_source_identity', semantic)
        node_transform = object_value(declared_node.get('transform'))
        require(identity_vector(node_transform.get('rotation_xyzw'), (0., 0., 0., 1.))
            and math.dist(mesh.translation, point(node_transform.get('position_m'))) <= .01,
            'caster_source_transform', semantic)
        actual, triangles = plate_top(mesh)
        require(math.dist(actual, offset) <= .01, 'caster_plate_surface', role + ':socket is not on actual plate')
        measured.append(tuple(mesh.translation[i] + offset[i] for i in range(3)))
        if role == 'work':
            work_triangles = triangles
            surface = tuple(mesh.translation[i] + actual[i] for i in range(3))
    lip, radius, count = receiver_lip(glb.mesh('tundish'))
    return measured[0], measured[1], lip, radius, work_triangles, count, surface


def load_candidate(root: Path, history: Path) -> FactoryWorld:
    raw, _ = inputs(root, history)
    refs = ReconciliationInputFiles.model_validate_json(raw['reconciliation'])
    return FactoryWorld.model_validate_json(pinned(refs.draft, root, history))


def load_registration(root: Path, history: Path) -> Registration:
    raw, references = inputs(root, history)
    fixture = ReconciliationInputFiles.model_validate_json(raw['reconciliation'])
    reconciliation = reconcile_from_files(raw['reconciliation'], root, history)
    receiver_docs = ReceiverDocuments(**{name: PinnedDocument(raw=pinned(getattr(fixture,name),root,history),
        expected_sha256=getattr(fixture,name).sha256) for name in ('draft','registry','report','manifest','approval','legacy')})
    tracks = [row for row in receiver_diagnostics(receiver_docs,fixture.alignments).receivers if row.receiver_id == 'CAST-SLAB']
    require(len(tracks) == 1, 'caster_source_identity', 'original track reference')
    roles = [row.receiver_source_role for row in reconciliation.rows
        if row.receiver_source_role is not None and row.receiver_source_role.receiver_id == 'CAST-SLAB']
    require(len(roles) == 1 and roles[0].physical_issue is not None, 'caster_source_identity', 'approved R4 receiver role')
    role = roles[0]
    asset = unique(array(json_object(raw['asset_manifest']).get('assets')), 'variant', 'variant:caster:CAST-SLAB')
    source = object_value(object_value(asset.get('source')).get('artifact'))
    lod = next(object_value(row) for row in array(asset.get('lods')) if object_value(row).get('level') == 0)
    artifact = object_value(lod.get('artifact'))
    for actual, expected in ((source, references['source']), (artifact, references['glb'])):
        require(actual.get('status') == 'built' and actual.get('path') == expected.path and actual.get('sha256') == expected.sha256,
            'caster_source_identity', expected.path)
    solid, entry, lip, radius, triangles, count, surface = measure_asset(asset, Glb.read(raw['glb']))
    world = FactoryWorld.model_validate_json(pinned(fixture.draft, root, history))
    owners = [owner for owner in world.owners if owner.id == 'CAST-SLAB']
    require(len(owners) == 1 and owners[0].pose.yaw_rad == 0, 'caster_owner_pose', 'CAST-SLAB')
    position = owners[0].pose.position
    native = object_value(object_value(json_object(pinned(fixture.report, root, history)).get('receivers')).get('CAST-SLAB'))
    require(native.get('receiver') == 'CAST-SLAB' and native.get('receiver_sha256') == references['source'].sha256,
        'caster_source_identity', 'R4 receiver source')
    receiver_root = point(native.get('receiver_root_position_m'))
    offset = tuple(position[i] - receiver_root[i] for i in range(3))
    aperture = object_value(native.get('receiver_aperture'))
    r4_lip = (float(aperture['center_x']), float(aperture['lip_y']), float(aperture['center_z']))
    original_lip = tuple(r4_lip[i] - receiver_root[i] for i in range(3))
    require(math.dist(lip, original_lip) <= .01 and abs(radius - float(aperture['inradius_m'])) <= .01,
        'caster_receiver_lip', 'actual GLB lip disagrees with approved R4 aperture')
    states = array(native.get('support_states'))
    initial = object_value(states[0])
    contacts = array(initial.get('supports'))
    seat = object_value(contacts[0])
    require(initial.get('frame') == 1 and initial.get('gate_opening_m') == 0
        and (seat.get('upper'), seat.get('lower')) == ('vessel_floor', 'car_seat')
        and abs(float(seat['gap_m'])) <= .01, 'caster_source_identity', 'original R4 supported seat')
    issue = role.physical_issue
    require(issue is not None, 'caster_source_identity', 'original issue')
    def placed(value: Point) -> Point:
        return tuple(position[i] + value[i] for i in range(3))
    initial_vessel = point(initial.get('vessel_position_m'))
    return Registration(owner_position_m=position, solid_socket_local_m=solid, solid_socket_world_m=placed(solid),
        solid_surface_world_m=placed(surface), liquid_entry_world_m=placed(entry), receiver_lip_world_m=placed(lip),
        receiver_inradius_m=radius, r4_receiver_inradius_m=float(aperture['inradius_m']),
        source_lip_to_r4_residual_m=math.dist(lip,original_lip),
        source_radius_to_r4_residual_m=abs(radius-float(aperture['inradius_m'])),
        r4_lip_world_m=tuple(offset[i]+r4_lip[i] for i in range(3)),
        r4_vessel_seat_world_m=tuple(offset[i]+initial_vessel[i] for i in range(3)),
        r4_target_vessel_world_m=placed(point(native.get('target_vessel_root_receiver_local_m'))),
        world_from_r4_m=offset, r4_track_reference_world_m=tracks[0].world_track_datum_m,
        r4_support_pair=('vessel_floor','car_seat'), r4_material_version_id=str(native['material_version_id']),
        fixture_payload_kg=integer(native.get('mass_kg')),asset_limit_kg=60000,
        original_approach_connected=role.approach_start_connected,
        original_approach_issue=ApproachIssue(issue.code,issue.reference,issue.footprint_id,issue.interference_witness_m),
        source_face_triangles=triangles,lip_inner_vertices=count,
        inputs_sha256=tuple((name,reference.sha256) for name,reference in references.items()))


def candidate_bytes(world: FactoryWorld) -> bytes:
    return world.model_dump_json().encode()


def work_node_exclusive(world: FactoryWorld) -> None:
    ports = [port for port in world.ports if port.node_id == 'v2:n:CAST-SLAB:work'
        or (port.owner_id == 'CAST-SLAB' and port.socket_id == 'work')]
    require(len(ports) == 1 and ports[0].id == 'v2:p:CAST-SLAB:work'
        and not any(slot.node_id == 'v2:n:CAST-SLAB:work'
            or (slot.owner_id == 'CAST-SLAB' and slot.socket_id == 'work') for slot in world.slots),
        'caster_work_alias', 'v2:n:CAST-SLAB:work')
    if world.spatial is not None:
        require(all(stop.id == 'stop:v2:p:CAST-SLAB:work' for stop in world.spatial.stops
            if stop.node_id == 'v2:n:CAST-SLAB:work'), 'caster_work_alias', 'work stop')


def selected_owner(world: FactoryWorld, source: Registration) -> Owner:
    owners = [owner for owner in world.owners if owner.id == 'CAST-SLAB']
    require(len(owners) == 1 and owners[0].kind == 'equipment'
        and 'roller' in owners[0].modes and owners[0].pose == Pose(position=source.owner_position_m, yaw_rad=0),
        'caster_owner_pose', 'CAST-SLAB')
    return owners[0]


def validate_candidate(world: FactoryWorld, source: Registration) -> dict[str, JsonValue]:
    work_node_exclusive(world)
    owner = selected_owner(world, source)
    work = [socket for socket in owner.sockets if socket.id == 'work']
    ports = [port for port in world.ports if port.id == 'v2:p:CAST-SLAB:work']
    require(len(work) == len(ports) == 1 and ports[0].owner_id == owner.id and ports[0].socket_id == 'work'
        and ports[0].node_id == 'v2:n:CAST-SLAB:work' and ports[0].modes == ('roller',),
        'caster_work_identity', 'v2:p:CAST-SLAB:work')
    nodes = [node for node in world.nodes if node.id == ports[0].node_id]
    require(len(nodes) == 1 and nodes[0].modes == ('roller',) and math.dist(work[0].pose.position, source.solid_socket_local_m) <= .01
        and work[0].pose.yaw_rad == 0 and math.dist(nodes[0].position, source.solid_socket_world_m) <= .01
        and math.dist(nodes[0].position, tuple(owner.pose.position[i] + work[0].pose.position[i] for i in range(3))) <= .01,
        'caster_work_datum', 'v2:p:CAST-SLAB:work')
    raw = candidate_bytes(world)
    parse_world(raw)
    return {'status': 'SINGLE_PLACEMENT_REGISTERED', 'owner_id': owner.id,
        'scope': 'source placement only; solid work, liquid entry and actual receiver lip are distinct',
        'path_admitted': False, 'world_publications': 0, 'load_admission': 'PENDING',
        'candidate_sha256': sha256(raw).hexdigest(), 'datums': json_object(json.dumps(asdict(source)).encode())}


def corrected_candidate(world: FactoryWorld, source: Registration) -> FactoryWorld:
    work_node_exclusive(world)
    owner = selected_owner(world, source)
    ports = [port for port in world.ports if port.id == 'v2:p:CAST-SLAB:work' and port.owner_id == owner.id and port.socket_id == 'work']
    require(len(ports) == 1 and ports[0].node_id == 'v2:n:CAST-SLAB:work' and ports[0].modes == ('roller',),
        'caster_work_identity', 'v2:p:CAST-SLAB:work')
    require(not any(ports[0].node_id in (segment.from_node_id, segment.to_node_id) for segment in world.segments),
        'caster_incident_paths_pending', ports[0].node_id)
    updated = owner.model_copy(update={'sockets': tuple(socket.model_copy(update={'pose': Pose(position=source.solid_socket_local_m,yaw_rad=0)})
        if socket.id == 'work' else socket for socket in owner.sockets)})
    result = world.model_copy(update={'owners': tuple(updated if row.id == owner.id else row for row in world.owners),
        'nodes': tuple(node.model_copy(update={'position': source.solid_socket_world_m}) if node.id == ports[0].node_id else node for node in world.nodes)})
    validate_candidate(result, source)
    return result
