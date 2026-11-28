from hashlib import sha256
from math import dist, pi
from pathlib import Path
from typing import Literal, TypeVar

from app.operations.world_clearance import swept_hits, vertical_interval
from app.operations.world_contract import FactoryWorld
from app.operations.world_geometry import transform_point
from app.operations.world_trajectory import fillet_trajectory
from app.operations.world_types import Point, Port, Record, Segment, Size, require
from app.operations.world_types import Node
from .design import profiles
from .miniature_caster_geometry import Glb, array, identity_vector, integer, json_object, object_value, point

HISTORY = '.omo/evidence/uniform-fidelity/uf-20261030-resume06/task-28/implementation/all-families-02/assets'
MANIFEST = 'public/assets/steelworks/transport/manifest.json'
GLB = 'public/assets/steelworks/transport/truck-flatbed-lod0.glb'
ORIGINAL_PINS = {
    MANIFEST: '4e2446f73a8b44430adf2c47b0b672ad719709378e34d91ccd67b45b0dee80f0',
    GLB: 'f478e03b2f3233adce387d5a7d33c5c1548ac4e3896d9199de5dac32dc6dcfbd',
    'assets/source/transport/truck-flatbed.blend': '3f2be5448242a77006ad1033794ec8c5677b41f4951ead35b297c867647feea1',
}
PINS = {
    'shared/coverage-registry.json': 'dfa74e9047745b4cdef2e51ca98a728e7cd0af27bf9c6a074b2662ab2755cbef',
    'shared/motion-recipes.json': '4293c1a358d699ccf57cf5dc0b247588e0742f23933586b91e57b4336a67e52e',
    'assets/source/transport/road.py': '9f42ed0f81457de88881a822a248bc949291058eed953970a8c0b66918833585',
    'assets/source/transport/recipe.json': '0c6be5218391e5425f2a1e1249ebab8855bd616e8e7d4f21e7e30cfb1acfe54d',
    'tools/factory_world/miniature_infrastructure.py': '2fa9c41d6f6a137554afcc9db3b815e63dabd6a07c391d0840f7a4f9480509f0',
    'tools/factory_world/design.py': 'b1d94633615d894334b0f221d074e0487c886ed02421d7882cb6a450d0e01ba6',
}
PREFIX = 'v2:t7:road:'
Branch = Literal['receipt', 'dispatch']
Role = Literal['arrival', 'weigh', 'inspection', 'dispatch', 'wait', 'secure', 'gate-out']
DEFINITIONS: tuple[tuple[str, str, float, float, Role, Branch], ...] = (
    ('scope:receiving:arrival', 'receiving:arrival-gate', 0., -1080., 'arrival', 'receipt'),
    ('scope:receiving:weigh', 'receiving:weighbridge', 170., -1080., 'weigh', 'receipt'),
    ('scope:receiving:inspection', 'receiving:receiving-inspection', 340., -1080., 'inspection', 'receipt'),
    ('scope:road:dispatch', 'road-dispatch:dispatch', 0., 3340., 'dispatch', 'dispatch'),
    ('scope:road:wait', 'road-dispatch:wait', 150., 3340., 'wait', 'dispatch'),
    ('scope:road:secure', 'road-dispatch:secure', 450., 3340., 'secure', 'dispatch'),
    ('scope:road:weigh', 'road-dispatch:weigh', 600., 3340., 'weigh', 'dispatch'),
    ('scope:road:gate-out', 'road-dispatch:gate-out', 750., 3340., 'gate-out', 'dispatch'),
)


class Source(Record):
    path: str
    resolved_path: str
    sha256: str


class Rating(Record):
    kind: Literal['source_socket_limit_kg'] = 'source_socket_limit_kg'
    socket_id: str
    node_id: str
    forms: tuple[str, ...]
    value_kg: int
    source_path: str
    pointer: str


class TyreFootprint(Record):
    source_node_id: str
    min_m: Point
    max_m: Point
    ground_contact_points_m: tuple[Point, ...]


class SourceVehicle(Record):
    asset_id: Literal['steelflow:transport:truck-flatbed'] = 'steelflow:transport:truck-flatbed'
    variant_id: Literal['variant:fleet:truck:standard'] = 'variant:fleet:truck:standard'
    native_ground_m: float
    native_body_size_m: Size
    native_body_center_m: Point
    tyre_contacts_m: tuple[Point, ...]
    tyre_footprints: tuple[TyreFootprint, ...]
    ratings: tuple[Rating, ...]


class Bounds(Record):
    min: Point
    max: Point


class Primitive(Record):
    id: str
    station_id: str
    role: Literal['road_surface', 'scale_deck', 'stop_marking', 'queue_marking', 'checkpoint_post']
    shape: Literal['box'] = 'box'
    position_m: Point
    size_m: Size
    yaw_rad: Literal[0.] = 0.
    pitch_rad: Literal[0.] = 0.
    roll_rad: Literal[0.] = 0.
    origin: Literal['new_design'] = 'new_design'


class VehiclePort(Record):
    id: str
    owner_id: str
    socket_id: Literal['vehicle-stop'] = 'vehicle-stop'
    node_id: str
    modes: tuple[Literal['road'], ...] = ('road',)
    position_m: Point


class SurfaceProof(Record):
    test_pose_m: Point
    approach_start_m: Point
    approach_end_m: Point
    pose_contacts_m: tuple[Point, ...]
    tyre_sweeps_m: tuple[Bounds, ...]
    support_geometry_ids: tuple[str, ...]
    top_m: float
    covered_apron_area_m2: float
    numerical_tolerance_m: Literal[1e-9] = 1e-9
    basis: Literal['full_native_tyre_plan_projection_and_continuous_straight_approach'] = 'full_native_tyre_plan_projection_and_continuous_straight_approach'


class Station(Record):
    id: str
    source_id: str
    requirement_pointer: str
    source_policy_ids: tuple[str, ...]
    source_execution_kind: Literal['logistics', 'transport']
    owner_id: str
    role: Role
    branch_kind: Branch
    mode: Literal['road'] = 'road'
    road_type: Literal['internal_service_apron'] = 'internal_service_apron'
    custody: Literal['vehicle_retained'] = 'vehicle_retained'
    profile_ids: tuple[Literal['truck'], ...] = ('truck',)
    port_id: str
    position_m: Point
    yaw_rad: Literal[0.] = 0.
    ground_m: float
    required_stopping_length_m: float
    usable_stopping_length_m: float
    clear_width_m: float
    road_width_m: float
    queue_positions: int
    queue_length_m: float
    footprint_m: Bounds
    bounded_edge_ids: tuple[str, ...]
    geometry_ids: tuple[str, ...]
    surface_proof: SurfaceProof | None = None
    scale_reading_kg: None = None
    scale_wll_kg: None = None
    actual_gross_kg: None = None
    calibration: Literal['PENDING'] = 'PENDING'
    origin: Literal['new_design'] = 'new_design'


class EndpointOverride(Record):
    source_id: str
    owner_id: str
    branch_kind: Branch
    mode: Literal['road'] = 'road'
    socket_id: Literal['vehicle-stop'] = 'vehicle-stop'
    port_id: str
    profile_ids: tuple[Literal['truck'], ...] = ('truck',)


class Link(Record):
    id: str
    branch_kind: Branch
    kind: Literal['vehicle_service', 'dock_approach_only', 'empty_return_candidate', 'service_return_candidate']
    from_source_id: str
    to_source_id: str
    from_port_id: str
    to_port_id: str
    mode: Literal['road'] = 'road'
    profile_ids: tuple[Literal['truck'], ...] = ('truck',)
    node_ids: tuple[str, ...]
    edge_ids: tuple[str, ...]
    length_m: float
    travel_yaw_rad: float
    vehicle_yaw_rad: Literal[0.] = 0.
    tyre_paths_m: tuple[tuple[Point, Point], ...] = ()
    custody: Literal['vehicle_retained', 'handoff_pending', 'empty_vehicle_pending']
    pending_checks: tuple[str, ...]


class PendingHandoff(Record):
    source_id: str
    owner_id: str | None
    transport_port_id: str | None
    status: Literal['PENDING'] = 'PENDING'
    reason: str


class RoadStations(Record):
    schema_version: Literal[1] = 1
    revision: Literal['task7-road-stations-v2'] = 'task7-road-stations-v2'
    status: Literal['draft_unadmitted'] = 'draft_unadmitted'
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    load_admission: Literal['PENDING'] = 'PENDING'
    world_publications: Literal[0] = 0
    sources: tuple[Source, ...]
    source_vehicle: SourceVehicle
    ports: tuple[VehiclePort, ...]
    stations: tuple[Station, ...]
    endpoint_overrides: tuple[EndpointOverride, ...]
    links: tuple[Link, ...]
    geometry: tuple[Primitive, ...]
    pending_handoffs: tuple[PendingHandoff, ...]
    limitations: tuple[str, ...]


class LaneEndpoint(Record):
    id: str
    node_id: str
    position_m: Point


T = TypeVar('T')


def single(rows: list[T], reference: str) -> T:
    require(len(rows) == 1, 'road_station_identity', reference)
    return rows[0]


def source_bytes(root: Path) -> tuple[dict[str, bytes], tuple[Source, ...]]:
    require(root.is_absolute() and root.is_dir(), 'road_station_source_root', str(root))
    historic = next((p / HISTORY for p in (root, *root.parents)
                     if (p / HISTORY / GLB).is_file()), None)
    require(historic is not None, 'road_station_original_missing', GLB)
    data: dict[str, bytes] = {}
    sources = []
    for base, pins in ((root, PINS), (historic, ORIGINAL_PINS)):
        for relative, expected in pins.items():
            path = base
            for component in Path(relative).parts:
                path /= component
                require(not path.is_symlink(), 'road_station_source_path', relative)
            raw = path.read_bytes()
            require(sha256(raw).hexdigest() == expected, 'road_station_source_hash', relative)
            data[relative] = raw
            sources.append(Source(path=(HISTORY + '/' if base == historic else '') + relative,
                resolved_path=str(path), sha256=expected))
    return data, tuple(sources)


def measure_truck(manifest_raw: bytes, glb_raw: bytes) -> SourceVehicle:
    assets = [object_value(v) for v in array(json_object(manifest_raw).get('assets'))]
    asset = single([a for a in assets if a.get('id') == 'steelflow:transport:truck-flatbed'], 'native truck')
    require(asset.get('coordinate_system') == {'length':'m', 'up':'+Y', 'forward':'+X',
        'handedness':'right', 'angle':'rad'} and asset.get('variant') == 'variant:fleet:truck:standard',
        'road_station_native_frame', 'truck')
    glb = Glb.read(glb_raw)
    nodes = [object_value(v) for v in array(glb.document.get('nodes'))]
    chains: dict[int, tuple[int, ...]] = {}

    def visit(index: int, parents: tuple[int, ...]) -> None:
        require(index < len(nodes) and index not in chains, 'road_station_native_hierarchy', str(index))
        chains[index] = (*parents, index)
        for child in array(nodes[index].get('children', [])):
            visit(integer(child), chains[index])

    scenes = array(glb.document.get('scenes'))
    roots = array(object_value(scenes[integer(glb.document.get('scene'))]).get('nodes'))
    require(len(roots) == 1, 'road_station_native_hierarchy', 'root')
    root = nodes[integer(roots[0])]
    require(root.get('name') == 'root' and point(root.get('translation', [0,0,0])) == (0.,0.,0.)
        and len({n.get('name') for n in nodes}) == len(nodes), 'road_station_native_hierarchy', 'root/name identity')
    visit(integer(roots[0]), ())
    meshes = array(glb.document.get('meshes'))
    contacts = []
    footprints = []
    for index, node in enumerate(nodes):
        if not str(node.get('name')).endswith('_tyre'):
            continue
        require(index in chains, 'road_station_native_hierarchy', 'unreachable tyre')
        offset = (0., 0., 0.)
        for parent in chains[index]:
            row = nodes[parent]
            require('matrix' not in row and identity_vector(row.get('rotation', [0,0,0,1]), (0.,0.,0.,1.))
                and identity_vector(row.get('scale', [1,1,1]), (1.,1.,1.)), 'road_station_native_frame', 'tyre chain')
            p = point(row.get('translation', [0,0,0]))
            offset = tuple(offset[i] + p[i] for i in range(3))
        vertices = []
        for value in array(object_value(meshes[integer(node.get('mesh'))]).get('primitives')):
            primitive = object_value(value)
            require(primitive.get('mode', 4) == 4, 'road_station_native_mesh', 'tyre triangles')
            vertices.extend(tuple(float(p[i]) + offset[i] for i in range(3)) for p in
                glb.accessor(integer(object_value(primitive.get('attributes')).get('POSITION')), True))
        require(bool(vertices), 'road_station_native_mesh', 'empty tyre')
        low = tuple(min(p[i] for p in vertices) for i in range(3))
        high = tuple(max(p[i] for p in vertices) for i in range(3))
        contacts.append(((low[0]+high[0])/2, low[1], (low[2]+high[2])/2))
        footprints.append(TyreFootprint(source_node_id=str(node['name']),
            min_m=(low[0],0.,low[2]),max_m=(high[0],0.,high[2]),
            ground_contact_points_m=tuple(sorted(set(p for p in vertices if abs(p[1]-low[1]) < 1e-5)))))
    require(len(contacts) == 6 and all(abs(p[1]) < 1e-5 for p in contacts),
        'road_station_native_ground', 'six tyre contact patches at Y0')
    body = single([object_value(v) for v in array(asset.get('collision_proxies'))
                   if object_value(v).get('purpose') == 'body'], 'truck body proxy')
    transform = object_value(body.get('transform'))
    require(identity_vector(transform.get('rotation_xyzw'), (0.,0.,0.,1.)), 'road_station_native_frame', 'body')
    ratings = []
    for role in ('support', 'load'):
        socket = single([object_value(v) for v in array(asset.get('sockets'))
                         if object_value(v).get('id') == role], 'truck:' + role)
        require(socket.get('role') == role and socket.get('node_id') == 'deck_load_contact'
            and socket.get('forms') == ['COIL', 'PACKAGED'] and type(socket.get('max_load_kg')) is int
            and socket.get('max_load_kg') == 40000, 'road_station_source_rating', role)
        ratings.append(Rating(socket_id=role, node_id='deck_load_contact', forms=('COIL','PACKAGED'),
            value_kg=40000, source_path=HISTORY+'/'+MANIFEST,
            pointer=f'/assets/{assets.index(asset)}/sockets/{array(asset.get("sockets")).index(socket)}'))
    return SourceVehicle(native_ground_m=0., native_body_size_m=point(body.get('size_m')),
        native_body_center_m=point(transform.get('position_m')), tyre_contacts_m=tuple(contacts),
        tyre_footprints=tuple(footprints), ratings=tuple(ratings))


def dock(world: FactoryWorld, owner_id: str) -> tuple[Port, Node]:
    owner = single([o for o in world.owners if o.id == owner_id], owner_id)
    port = single([p for p in world.ports if p.id == 'v2:p:'+owner_id+':dock'], owner_id+':dock')
    require(port.owner_id == owner_id and port.socket_id == 'dock' and port.modes == ('road',)
        and port.node_id == 'v2:n:'+owner_id+':dock', 'road_station_dock_alignment', owner_id)
    node = single([n for n in world.nodes if n.id == port.node_id], port.node_id)
    socket = single([s for s in owner.sockets if s.id == 'dock'], owner_id+':socket')
    require(node.modes == ('road',) and socket.pose.position == (0.,2.,40.)
        and socket.pose.yaw_rad == 0 and owner.pose.yaw_rad == 0
        and dist(node.position, transform_point(socket.pose.position, owner.pose)) < 1e-8,
        'road_station_dock_alignment', owner_id)
    return port, node


def clear(world: FactoryWorld, points: tuple[Point, ...]) -> None:
    require(world.spatial is not None, 'road_station_spatial', 'world')
    profile = single([p for p in world.spatial.profiles if p.id == 'truck'], 'truck')
    trajectory = fillet_trajectory(points, profile.min_turn_radius_m)
    for box in world.footprints:
        require(not swept_hits(trajectory, box, profile), 'road_station_obstruction', box.id)


def build_road_stations(world: FactoryWorld, root: Path) -> RoadStations:
    require((world.units, world.up_axis, world.forward_axis, world.yaw_unit) == ('m','Y','+X','rad')
        and world.spatial is not None, 'road_station_world_frame', 'metres/+Y/+X')
    raw, sources = source_bytes(root)
    source = measure_truck(raw[MANIFEST], raw[GLB])
    requirements = [object_value(v) for v in array(json_object(raw['shared/coverage-registry.json']).get('approved_scope_requirements'))]
    motions = [object_value(v) for v in array(json_object(raw['shared/motion-recipes.json']).get('recipes'))]
    profile = single([p for p in world.spatial.profiles if p.id == 'truck'], 'truck')
    require(profile == single([p for p in profiles() if p.id == 'truck'], 'source truck profile'),
        'road_station_profile', 'truck road/reverse')
    half_length = max(abs(profile.body_offset_m[0])+max(profile.size_m[0],profile.consist_length_m)/2,
        abs(profile.load_offset_m[0])+profile.load_size_m[0]/2,
        abs(source.native_body_center_m[0])+source.native_body_size_m[0]/2) + profile.clearance_m
    width = 2*max(abs(profile.body_offset_m[2])+profile.size_m[2]/2,
        abs(profile.load_offset_m[2])+profile.load_size_m[2]/2,
        abs(source.native_body_center_m[2])+source.native_body_size_m[2]/2) + 2*profile.clearance_m
    bottom, top = vertical_interval(profile)
    require(abs(2+bottom) < 1e-8 and half_length*2 <= 20 and width < 6,
        'road_station_profile_geometry', 'source-sized 24m station')
    ports, stations, geometry, overrides = [], [], [], []
    for scope, owner_id, x, z, role, branch in DEFINITIONS:
        req = single([r for r in requirements if r.get('id') == scope], scope)
        require(req.get('requirement_origin') == 'approved_scope' and req.get('variant') == scope.removeprefix('scope:'),
            'road_station_source_scope', scope)
        motion = single([r for r in motions if r.get('semantic_id') == scope],scope+':motion')
        execution_kind = 'transport' if role == 'gate-out' else 'logistics'
        require(motion.get('execution_kind') == execution_kind and motion.get('requirement_ids') == [scope],
            'road_station_source_scope', scope+':motion')
        owner = single([o for o in world.owners if o.id == owner_id], owner_id)
        require(owner.pose.position == (x,0.,z) and 'road' in owner.modes,
            'road_station_facility_alignment', owner_id)
        footprint = single([f for f in world.footprints if f.id == 'fp:'+owner_id], owner_id+':footprint')
        require(footprint.owner_id == owner_id and footprint.pose.position == (x,6.,z)
            and footprint.pose.yaw_rad == 0 and footprint.size_m == (24.,12.,20.),
            'road_station_facility_alignment', footprint.id)
        _, node = dock(world, owner_id)
        y, lane_z = node.position[1:]
        incoming = single([e for e in world.segments if e.to_node_id == node.id and e.mode == 'road'
            and e.points == (e.points[0],node.position) and e.points[0][2] == lane_z
            and e.points[0][0] < x], owner_id+':west approach')
        outgoing = single([e for e in world.segments if e.from_node_id == node.id and e.mode == 'road'
            and e.points == (node.position,e.points[-1]) and e.points[-1][2] == lane_z
            and e.points[-1][0] > x], owner_id+':east departure')
        queue = 2 if role in ('arrival', 'wait') else 0
        queue_length = queue*28.
        left, right = x-36-queue_length, x+36
        require(incoming.points[0][0] <= left-2 and outgoing.points[-1][0] >= right+2,
            'road_station_stop_length', owner_id)
        policy_rows = [single([p for p in world.spatial.segment_policies if p.segment_id == e.id], e.id)
                       for e in (incoming,outgoing)]
        for edge in (incoming,outgoing):
            validate_lane_edge(world,edge)
        road_width = min(p.width_m for p in policy_rows)
        require(all('truck' in p.profile_ids and p.height_m >= top-bottom for p in policy_rows)
            and road_width == 10 and road_width >= width+2, 'road_station_lane_policy', owner_id)
        clear(world, ((left,y,lane_z),(right,y,lane_z)))
        identity = PREFIX+owner_id
        local_geometry = []
        if role == 'weigh':
            for index, sign in enumerate((-1,1)):
                local_geometry.append(Primitive(id=identity+f':approach:{index}', station_id=identity,
                    role='road_surface', position_m=(x+sign*24,-.08,lane_z), size_m=(24.,.16,road_width)))
            strip = (road_width-width)/2
            for index, sign in enumerate((-1,1)):
                local_geometry.append(Primitive(id=identity+f':surface:{index}', station_id=identity,
                    role='road_surface', position_m=(x,-.08,lane_z+sign*(width/2+strip/2)), size_m=(24.,.16,strip)))
            local_geometry.append(Primitive(id=identity+':scale', station_id=identity, role='scale_deck',
                position_m=(x,-.12,lane_z), size_m=(24.,.24,width)))
        else:
            local_geometry.append(Primitive(id=identity+':surface', station_id=identity, role='road_surface',
                position_m=((left+right)/2,-.08,lane_z), size_m=(right-left,.16,road_width)))
        for index, mark_x in enumerate((x-12,x+12)):
            local_geometry.append(Primitive(id=identity+f':stop:{index}', station_id=identity,
                role='stop_marking', position_m=(mark_x,.006,lane_z), size_m=(.2,.012,width)))
        for index in range(queue):
            center = x-28-index*28
            for side, sign in enumerate((-1,1)):
                local_geometry.append(Primitive(id=identity+f':queue:{index}:side:{side}', station_id=identity,
                    role='queue_marking', position_m=(center,.006,lane_z+sign*(width/2-.06)), size_m=(24.,.012,.12)))
            local_geometry.append(Primitive(id=identity+f':queue:{index}:stop', station_id=identity,
                role='queue_marking', position_m=(center+12,.006,lane_z), size_m=(.2,.012,width)))
        for index, sign in enumerate((-1,1)):
            local_geometry.append(Primitive(id=identity+f':post:{index}', station_id=identity,
                role='checkpoint_post', position_m=(x+11,1.,lane_z+sign*(road_width/2-.5)), size_m=(.3,2.,.3)))
        port = VehiclePort(id=identity+':vehicle-stop', owner_id=owner_id, node_id=node.id, position_m=node.position)
        station = Station(id=identity, source_id=scope, owner_id=owner_id, role=role, branch_kind=branch,
            requirement_pointer=f'/approved_scope_requirements/{requirements.index(req)}',
            source_policy_ids=tuple(str(p) for p in array(motion.get('policy_ids'))),
            source_execution_kind=execution_kind,
            port_id=port.id, position_m=(x,0.,lane_z), ground_m=0., required_stopping_length_m=half_length*2,
            usable_stopping_length_m=24., clear_width_m=width, road_width_m=road_width,
            queue_positions=queue, queue_length_m=queue_length,
            footprint_m=Bounds(min=(left,0.,lane_z-road_width/2),max=(right,2.,lane_z+road_width/2)),
            bounded_edge_ids=(incoming.id,outgoing.id), geometry_ids=tuple(g.id for g in local_geometry))
        proof = validate_station_geometry(station, tuple(local_geometry), source)
        station = station.model_copy(update={'surface_proof':proof})
        ports.append(port)
        stations.append(station)
        geometry.extend(local_geometry)
        overrides.append(EndpointOverride(source_id=scope, owner_id=owner_id, branch_kind=branch, port_id=port.id))
    return assemble_links(world, RoadStations(sources=sources, source_vehicle=source, ports=tuple(ports),
        stations=tuple(stations), geometry=tuple(geometry), endpoint_overrides=tuple(overrides), links=(),
        pending_handoffs=(), limitations=(
            'New project design on existing internal road lane vertices; original dock/work semantics are unchanged.',
            'Only truck profile is designed; carriers/forklifts/rail/sea and non-road branches have no override.',
            'Straight bounded apron sweep only; global road turns, passing conflicts, braking and reservations remain PENDING.',
            'Native 40000kg COIL/PACKAGED socket limits are source declarations, not scale WLL or route admission.',
            'Payload/gross/tare, scale WLL/calibration/reading, pavement/foundation strength and operational service remain PENDING.',
            'Loading/unloading, warehouse stock/support and customer acceptance require independent custody hardware.',
        )))


def validate_station_geometry(station: Station, geometry: tuple[Primitive, ...], source: SourceVehicle) -> SurfaceProof:
    require(tuple(g.id for g in geometry) == station.geometry_ids and len(set(station.geometry_ids)) == len(geometry),
        'road_station_geometry_identity', station.id)
    for primitive in geometry:
        require(primitive.station_id == station.id and primitive.origin == 'new_design'
            and primitive.shape == 'box' and primitive.yaw_rad == primitive.pitch_rad == primitive.roll_rad == 0,
            'road_station_geometry_identity', primitive.id)
        lo = tuple(primitive.position_m[i]-primitive.size_m[i]/2 for i in range(3))
        hi = tuple(primitive.position_m[i]+primitive.size_m[i]/2 for i in range(3))
        require(lo[0] >= station.footprint_m.min[0]-.2 and hi[0] <= station.footprint_m.max[0]+.2
            and lo[2] >= station.footprint_m.min[2] and hi[2] <= station.footprint_m.max[2],
            'road_station_geometry_bounds', primitive.id)
        if primitive.role == 'checkpoint_post':
            require(abs(primitive.position_m[2]-station.position_m[2]) - primitive.size_m[2]/2
                >= station.clear_width_m/2, 'road_station_post_collision', primitive.id)
        if primitive.role == 'scale_deck':
            require(abs(hi[1]-station.ground_m) < 1e-8 and primitive.size_m[0] >= station.required_stopping_length_m
                and primitive.size_m[2] >= station.clear_width_m, 'road_station_scale_geometry', primitive.id)
            require(abs(primitive.position_m[0]-station.position_m[0]) <= 1e-9
                and abs(primitive.position_m[2]-station.position_m[2]) <= 1e-9
                and abs(primitive.size_m[0]-station.usable_stopping_length_m) <= 1e-9
                and abs(primitive.size_m[2]-station.clear_width_m) <= 1e-9,
                'road_station_scale_centre', primitive.id)
    require(sum(g.role == 'scale_deck' for g in geometry) == (1 if station.role == 'weigh' else 0)
        and sum(g.role == 'checkpoint_post' for g in geometry) == 2
        and sum(g.role == 'queue_marking' for g in geometry) == 3*station.queue_positions,
        'road_station_geometry_missing', station.id)
    return prove_surface_support(station, geometry, source)


def top_face_coverage(required: Bounds, faces: tuple[tuple[str, Bounds], ...]) -> None:
    cuts = tuple(sorted({required.min[i],required.max[i],*(max(required.min[i],min(required.max[i],v))
        for _,box in faces for v in (box.min[i],box.max[i]))}) for i in (0,2))
    for left,right in zip(cuts[0],cuts[0][1:]):
        for near,far in zip(cuts[1],cuts[1][1:]):
            if right-left <= 1e-9 or far-near <= 1e-9:
                continue
            owners = [identity for identity,box in faces if box.min[0] <= left+1e-9
                and box.max[0] >= right-1e-9 and box.min[2] <= near+1e-9 and box.max[2] >= far-1e-9]
            require(len(owners) == 1, 'road_station_surface_gap', str((left,right,near,far,owners)))


def prove_surface_support(station: Station, geometry: tuple[Primitive, ...], source: SourceVehicle) -> SurfaceProof:
    require(station.yaw_rad == 0 and abs(station.position_m[1]-station.ground_m) <= 1e-9
        and len(source.tyre_contacts_m) == len(source.tyre_footprints) == 6,
        'road_station_source_tyre_support', station.id)
    x, ground, z = station.position_m
    half = station.usable_stopping_length_m/2
    expected = Bounds(min=(x-3*half-station.queue_length_m,ground,z-station.road_width_m/2),
        max=(x+3*half,ground,z+station.road_width_m/2))
    require(all(abs(station.footprint_m.min[i]-expected.min[i]) <= 1e-9
        and abs(station.footprint_m.max[i]-expected.max[i]) <= 1e-9 for i in (0,2)),
        'road_station_apron_extent', station.id)
    faces = []
    for g in geometry:
        if g.role not in ('road_surface','scale_deck'):
            continue
        require(all(size > 0 for size in g.size_m), 'road_station_support_solid', g.id)
        low = tuple(g.position_m[i]-g.size_m[i]/2 for i in range(3))
        high = tuple(g.position_m[i]+g.size_m[i]/2 for i in range(3))
        require(abs(high[1]-ground) <= 1e-9 and low[1] < ground,
            'road_station_surface_top', g.id)
        faces.append((g.id,Bounds(min=low,max=high)))
    for index,(identity,a) in enumerate(faces):
        for other,b in faces[index+1:]:
            require(not all(min(a.max[i],b.max[i])-max(a.min[i],b.min[i]) > 1e-9 for i in range(3)),
                'road_station_support_penetration', identity+'>'+other)
    start = (x-2*half-station.queue_length_m,ground,z)
    end = (x+2*half,ground,z)
    sweeps = []
    for tyre in source.tyre_footprints:
        require(bool(tyre.ground_contact_points_m) and all(abs(p[1]-source.native_ground_m) <= 1e-5
            for p in tyre.ground_contact_points_m), 'road_station_source_tyre_support', tyre.source_node_id)
        require(tyre.min_m[0] >= -half and tyre.max_m[0] <= half
            and tyre.min_m[2] >= -station.clear_width_m/2 and tyre.max_m[2] <= station.clear_width_m/2,
            'road_station_source_tyre_support', tyre.source_node_id)
        sweep = Bounds(min=(start[0]+tyre.min_m[0],ground,z+tyre.min_m[2]),
            max=(end[0]+tyre.max_m[0],ground,z+tyre.max_m[2]))
        require(all(sweep.min[i] >= expected.min[i] and sweep.max[i] <= expected.max[i] for i in (0,2)),
            'road_station_approach_extent', tyre.source_node_id)
        top_face_coverage(sweep,tuple(faces))
        sweeps.append(sweep)
    top_face_coverage(expected,tuple(faces))
    return SurfaceProof(test_pose_m=station.position_m,approach_start_m=start,approach_end_m=end,
        pose_contacts_m=tuple((x+p[0],ground+p[1],z+p[2]) for p in source.tyre_contacts_m),
        tyre_sweeps_m=tuple(sweeps),support_geometry_ids=tuple(identity for identity,_ in faces),
        top_m=ground,covered_apron_area_m2=(expected.max[0]-expected.min[0])*station.road_width_m)


def assemble_links(world: FactoryWorld, data: RoadStations) -> RoadStations:
    require(world.spatial is not None, 'road_station_spatial', 'links')
    by_scope = {s.source_id:s for s in data.stations}
    designed = {p.owner_id:p for p in data.ports}
    pairs = [
        ('scope:receiving:arrival','scope:receiving:weigh','vehicle_service'),
        ('scope:receiving:weigh','scope:receiving:inspection','vehicle_service'),
        ('scope:road:dispatch','scope:road:wait','vehicle_service'),
        ('scope:road:secure','scope:road:weigh','vehicle_service'),
        ('scope:road:weigh','scope:road:gate-out','vehicle_service'),
    ]
    links = [road_link(world, (designed[by_scope[a].owner_id],designed[by_scope[b].owner_id]),
        Link(id=PREFIX+'link:'+a+'>'+b, branch_kind=by_scope[a].branch_kind, kind=kind,
             from_source_id=a,to_source_id=b,from_port_id=by_scope[a].port_id,to_port_id=by_scope[b].port_id,
             node_ids=(),edge_ids=(),length_m=0,travel_yaw_rad=0,custody='vehicle_retained',pending_checks=()))
        for a,b,kind in pairs]
    for a, target, scope in (
        ('scope:receiving:inspection','receiving:unload','scope:receiving:unload'),
        ('scope:road:wait','road-dispatch:load','scope:road:load'),
    ):
        start = designed[by_scope[a].owner_id]
        port, _ = dock(world,target)
        end = LaneEndpoint(id=port.id,node_id=port.node_id,
            position_m=single([n for n in world.nodes if n.id == port.node_id],port.node_id).position)
        links.append(road_link(world,(start,end),Link(id=PREFIX+'approach:'+scope,
            branch_kind=by_scope[a].branch_kind,kind='dock_approach_only',from_source_id=a,to_source_id=scope,
            from_port_id=start.id,to_port_id=port.id,node_ids=(),edge_ids=(),length_m=0,travel_yaw_rad=0,
            custody='handoff_pending',pending_checks=('cargo_handoff_hardware_and_custody',))))
    accept, node = dock(world,'road-dispatch:customer-accept')
    end = designed['road-dispatch:wait']
    start = LaneEndpoint(id=accept.id,node_id=node.id,position_m=node.position)
    links.append(road_link(world,(start,end),Link(id=PREFIX+'return:road',branch_kind='dispatch',
        kind='empty_return_candidate',from_source_id='scope:road:empty-return',to_source_id='scope:road:wait',
        from_port_id=start.id,to_port_id=end.id,node_ids=(),edge_ids=(),length_m=0,travel_yaw_rad=0,
        custody='empty_vehicle_pending',pending_checks=('customer_unload_and_acceptance','empty_vehicle_assertion','stopped_reverse_maneuver'))))
    start, end = designed['receiving:receiving-inspection'],designed['receiving:arrival-gate']
    links.append(road_link(world,(start,end),Link(id=PREFIX+'return:receiving',branch_kind='receipt',
        kind='service_return_candidate',from_source_id='scope:receiving:inspection',to_source_id='scope:receiving:arrival',
        from_port_id=start.id,to_port_id=end.id,node_ids=(),edge_ids=(),length_m=0,travel_yaw_rad=0,
        custody='vehicle_retained',pending_checks=('stopped_reverse_maneuver','site_return_procedure'))))
    pending = tuple(PendingHandoff(source_id=scope,owner_id=owner,
        transport_port_id='v2:p:'+owner+':dock' if owner is not None else None,
        reason='Traffic stop or dock approach does not prove cargo support, transfer hardware or custody.'
            if owner is not None else 'Store is form-specific receipt:<form>; no universal cargo support or custody endpoint is inferred.')
        for scope,owner in (
            ('scope:receiving:unload','receiving:unload'),('scope:receiving:store',None),
            ('scope:road:load','road-dispatch:load'),('scope:road:customer-unload','road-dispatch:customer-unload'),
            ('scope:road:customer-accept','road-dispatch:customer-accept'),('scope:road:dispatch','WAREHOUSE')))
    paths = []
    for link in links:
        a, b = (world_node(world,n).position for n in (link.node_ids[0],link.node_ids[-1]))
        paths.append(link.model_copy(update={'tyre_paths_m':tuple(
            ((p[0]+a[0],p[1],p[2]+a[2]),(p[0]+b[0],p[1],p[2]+b[2]))
            for p in data.source_vehicle.tyre_contacts_m)}))
    return data.model_copy(update={'links':tuple(paths),'pending_handoffs':pending})


def world_node(world: FactoryWorld, identity: str) -> Node:
    return single([n for n in world.nodes if n.id == identity],identity)


def validate_lane_edge(world: FactoryWorld, edge: Segment) -> None:
    require(world.spatial is not None, 'road_station_spatial', edge.id)
    a, b = (world_node(world,n) for n in (edge.from_node_id,edge.to_node_id))
    require(edge.mode == 'road' and a.modes == b.modes == ('road',)
        and edge.points == (a.position,b.position) and a.position[1:] == b.position[1:],
        'road_station_edge_geometry', edge.id)
    policy = single([p for p in world.spatial.segment_policies if p.segment_id == edge.id],edge.id)
    require('truck' in policy.profile_ids and policy.width_m >= 6 and policy.height_m >= 7,
        'road_station_lane_policy', edge.id)


def road_link(world: FactoryWorld, endpoints: tuple[VehiclePort | LaneEndpoint, VehiclePort | LaneEndpoint], template: Link) -> Link:
    require(world.spatial is not None, 'road_station_spatial', template.id)
    start, end = endpoints
    a, b = start.position_m,end.position_m
    require(a[1:] == b[1:] and a != b, 'road_station_link_alignment', template.id)
    forward = b[0] > a[0]
    nodes = sorted((n for n in world.nodes if n.modes == ('road',) and n.position[1:] == a[1:]
        and min(a[0],b[0]) <= n.position[0] <= max(a[0],b[0])),key=lambda n:n.position[0],reverse=not forward)
    require(nodes[0].id == start.node_id and nodes[-1].id == end.node_id,
        'road_station_link_alignment', template.id)
    edges = []
    for left,right in zip(nodes,nodes[1:]):
        edge = single([e for e in world.segments if e.from_node_id == left.id and e.to_node_id == right.id], left.id+'>'+right.id)
        validate_lane_edge(world,edge)
        edges.append(edge.id)
    clear(world,tuple(n.position for n in nodes))
    return template.model_copy(update={'node_ids':tuple(n.id for n in nodes),'edge_ids':tuple(edges),
        'length_m':dist(a,b),'travel_yaw_rad':0. if forward else pi})
