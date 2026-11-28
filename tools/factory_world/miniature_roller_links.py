from dataclasses import dataclass
from hashlib import sha256
from math import ceil, cos, dist, isfinite, sin
from pathlib import Path, PurePosixPath
from typing import Final, Literal

from pydantic import JsonValue

from app.operations.world_contract import FactoryWorld
from app.operations.world_geometry import transform_point
from app.operations.world_types import Point, Pose, Record, Size, require
from .miniature_caster_geometry import Glb, Mesh, array, identity_vector, integer, json_object, object_value, plate_top, point


MANIFEST: Final = 'public/assets/steelworks/steelmaking/manifest.json'
PINS: Final = {
    MANIFEST: '0d7b7354c59ec8c32aad8d19ec1b03ba4d40a75badc0f39a53237f0ff59320d0',
    'assets/source/steelmaking/CAST-SLAB.blend': 'f8d3b441675e515595f747bb56cde0a8c9f8e071f90b0743d3d4ee751b6f1909',
    'assets/source/steelmaking/CUT-SLAB.blend': '722fe657f760c783ded4c01b5517da144c07e2b467dfbbacc308710b2185df64',
    'public/assets/steelworks/steelmaking/CAST-SLAB-lod0.glb': '9d98c3c10bd473cdb29e7ba6297a64a066bd6ff7d6bdd049342d04e5f183f32f',
    'public/assets/steelworks/steelmaking/CUT-SLAB-lod0.glb': 'c94620b154e1daebab890d279afb2166e4d9164b38cbb884de1e5be04a601e50',
    'assets/source/steelmaking/casting.py': '3307456aa0b9b9fa7bab784364844774142dc28f75b27be9abf7ba50ff4a32cd',
    'assets/source/steelmaking/details.py': 'd026a37123715e839407b4ab41903ae19d8f3be133d2ccb5d439cbfe28020aa6',
    'assets/source/steelmaking/geometry.py': '9bbf8ffe9550f3bf4c39ca1d1d6e92fd86a8296e9724c7fc3ae75eb2813b0d77',
    'assets/source/steelmaking/manifest.py': 'ee0da4fa866bc18380b4882edc5493ce3754882bf8b0b9eeede8791cb1695fdc',
    'assets/source/steelmaking/build.py': 'd5cef6d77bb1e91330af359773e41507def39d667388d33ba349059f18207987',
    'assets/source/steelmaking/recipe.json': 'ec4b81a55baf0df34361ffed324a64079a72a37b2372c6a387509c62b3e28479',
    'shared/fixtures/miniature-cast-slab-registration-inputs.json': '879325e1bb515772166517e5ff9928bcc765be9d8d1cd4a2cde176f617fbc472',
    'shared/coverage-registry.json': 'dfa74e9047745b4cdef2e51ca98a728e7cd0af27bf9c6a074b2662ab2755cbef',
}
PREFIX: Final = 'v2:t7:roller:'
LINK: Final = 't7:roller:CAST-SLAB:CUT-SLAB'
BED: Final = 't7:roller:bed:CAST-SLAB:CUT-SLAB'
TOL: Final = 1e-5


class SourceHash(Record):
    path: str
    sha256: str


class Bounds(Record):
    min: Point
    max: Point


class RollerNode(Record):
    id: str
    position_m: Point
    modes: tuple[Literal['roller'], ...] = ('roller',)


class BoundPort(Record):
    id: str
    owner_id: str
    socket_id: str
    node_id: str
    modes: tuple[Literal['roller'], ...] = ('roller',)
    form: str
    source_asset_id: str
    source_node_id: str
    source_socket_id: str
    source_local_m: Point
    position_m: Point
    declared_max_load_kg: int


class RollerEdge(Record):
    id: str
    from_node_id: str
    to_node_id: str
    mode: Literal['roller'] = 'roller'
    form: str
    points_m: tuple[Point, Point]
    length_m: float
    kind: Literal['native', 'bridge']
    link_id: str


class RollerLink(Record):
    id: str
    from_owner_id: str
    to_owner_id: str
    form: str
    from_port_id: str
    to_port_id: str
    node_ids: tuple[str, ...]
    edge_ids: tuple[str, ...]
    source_connection_ids: tuple[str, ...]
    bed_id: str


class EndpointOverride(Record):
    owner_id: str
    socket_id: Literal['work'] = 'work'
    form: str
    mode: Literal['roller'] = 'roller'
    port_id: str


class Primitive(Record):
    id: str
    bed_id: str
    role: Literal['roller', 'shaft', 'bearing', 'rail', 'leg', 'foot']
    shape: Literal['cylinder', 'box']
    position_m: Point
    size_m: Size
    yaw_rad: float
    radius_m: float | None = None
    length_m: float | None = None
    axis_m: Point | None = None
    origin: Literal['new_design'] = 'new_design'


class NativeSupport(Record):
    owner_id: str
    source_node_id: str
    center_m: Point
    radius_m: float
    width_m: float
    top_m: float


class BedProof(Record):
    roller_count: int
    leg_pair_count: int
    bridge_socket_gap_m: float
    native_center_gap_m: float
    maximum_new_roller_pitch_m: float
    maximum_native_roller_pitch_m: float
    maximum_support_span_m: float
    minimum_contacts_under_reference_material: int
    minimum_com_bracket_margin_m: float
    contact_height_residual_m: float
    obstruction_count: Literal[0] = 0
    removed_middle_roller_detected: bool


class RollerBed(Record):
    id: str
    link_id: str
    start_port_id: str
    end_port_id: str
    start_m: Point
    end_m: Point
    length_m: float
    material_size_m: Size
    material_com_offset_m: Point
    support_frame: Pose
    swept_envelope_m: Bounds
    roller_pitch_limit_m: float
    support_span_limit_m: float
    geometry_ids: tuple[str, ...]
    native_supports: tuple[NativeSupport, ...]
    proof: BedProof
    design_note: str


class EquipmentDisplay(Record):
    owner_id: str
    asset_id: str
    source_glb_path: str
    position_m: Point
    yaw_rad: float
    scale: Point = (1., 1., 1.)
    native_bounds_m: Bounds


class RollerLinks(Record):
    schema_version: Literal[1] = 1
    revision: Literal['task7-source-roller-v1'] = 'task7-source-roller-v1'
    status: Literal['draft_unadmitted'] = 'draft_unadmitted'
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
    load_admission: Literal['PENDING'] = 'PENDING'
    sources: tuple[SourceHash, ...]
    nodes: tuple[RollerNode, ...]
    ports: tuple[BoundPort, ...]
    edges: tuple[RollerEdge, ...]
    links: tuple[RollerLink, ...]
    endpoint_overrides: tuple[EndpointOverride, ...]
    geometry: tuple[Primitive, ...]
    beds: tuple[RollerBed, ...]
    equipment: tuple[EquipmentDisplay, ...]
    limitations: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class NativeMesh:
    name: str
    vertices: tuple[Point, ...]
    triangles: tuple[tuple[int, int, int], ...]
    bounds: Bounds


@dataclass(frozen=True, slots=True)
class NativeAsset:
    asset_id: str
    sockets: dict[str, Point]
    meshes: tuple[NativeMesh, ...]


def bounds(vertices: tuple[Point, ...]) -> Bounds:
    require(bool(vertices), 'roller_mesh', 'empty vertices')
    return Bounds(min=tuple(min(v[i] for v in vertices) for i in range(3)),
        max=tuple(max(v[i] for v in vertices) for i in range(3)))


def verified_sources(root: Path) -> dict[str, bytes]:
    require(root.is_absolute() and root.is_dir(), 'roller_source_root', str(root))
    result = {}
    for relative, digest in PINS.items():
        path = root
        for part in PurePosixPath(relative).parts:
            path /= part
            require(not path.is_symlink(), 'roller_source_path', relative)
        require(path.is_file(), 'roller_source_file', relative)
        raw = path.read_bytes()
        require(sha256(raw).hexdigest() == digest, 'roller_source_hash', relative)
        result[relative] = raw
    return result


def rotate(value: Point, quaternion: list[JsonValue]) -> Point:
    require(len(quaternion) == 4 and all(type(v) in (int, float) and isfinite(v) for v in quaternion),
        'roller_source_transform', 'quaternion')
    x, y, z, w = (float(v) for v in quaternion)
    require(abs(x*x+y*y+z*z+w*w-1) < TOL, 'roller_source_transform', 'unit quaternion')
    qv = (x, y, z)
    def cross(a: Point, b: Point) -> Point:
        return (a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0])
    first = cross(qv, value)
    second = cross(qv, first)
    return tuple(value[i] + 2*w*first[i] + 2*second[i] for i in range(3))


def measure_asset(asset: dict[str, JsonValue], glb: Glb, owner_id: str, kind: str,
                  roles: tuple[str, ...], form: str) -> NativeAsset:
    require(asset.get('id') == f'steelflow:{kind}:{owner_id}'
        and asset.get('variant') == f'variant:{kind}:{owner_id}'
        and asset.get('placement_ids') == ['equipment:' + owner_id], 'roller_source_identity', owner_id)
    require(asset.get('coordinate_system') == {'length':'m','up':'+Y','forward':'+X','handedness':'right','angle':'rad'}
        and asset.get('root_node_id') == 'root', 'roller_source_units', owner_id)
    lods = [object_value(v) for v in array(asset.get('lods')) if object_value(v).get('level') == 0]
    require(len(lods) == 1, 'roller_source_identity', owner_id + ':LOD0')
    declared_rows = [object_value(v) for v in array(lods[0].get('nodes'))]
    declared = {str(v['id']): v for v in declared_rows}
    require(len(declared) == len(declared_rows), 'roller_source_identity', owner_id + ':duplicate node')
    nodes = [object_value(v) for v in array(glb.document.get('nodes'))]
    scenes = array(glb.document.get('scenes'))
    scene = integer(glb.document.get('scene'))
    require(scene < len(scenes), 'roller_source_hierarchy', owner_id)
    roots = array(object_value(scenes[scene]).get('nodes'))
    require(len(roots) == 1, 'roller_source_hierarchy', owner_id)
    chains: dict[int, tuple[int, ...]] = {}
    names: dict[str, int] = {}

    def visit(index: int, chain: tuple[int, ...]) -> None:
        require(index < len(nodes) and index not in chains, 'roller_source_hierarchy', owner_id)
        node = nodes[index]
        name = str(node.get('name'))
        extra = object_value(node.get('extras', {}))
        locator = '/'.join(str(nodes[i]['name']) for i in (*chain, index))
        require(name in declared and name not in names and extra.get('semantic_id') == name
            and extra.get('asset_kind') == owner_id and extra.get('locator') == locator
            and declared[name].get('locator') == locator
            and declared[name].get('parent_id') == (nodes[chain[-1]]['name'] if chain else None),
            'roller_source_hierarchy', owner_id + ':' + name)
        require('matrix' not in node and 'skin' not in node and not node.get('extensions')
            and identity_vector(node.get('scale', [1,1,1]), (1.,1.,1.)), 'roller_source_transform', name)
        transform = object_value(declared[name].get('transform'))
        require(dist(point(node.get('translation', [0,0,0])), point(transform.get('position_m'))) < TOL,
            'roller_source_transform', name + ':translation')
        actual_q = array(node.get('rotation', [0,0,0,1]))
        manifest_q = array(transform.get('rotation_xyzw'))
        rotate((0.,0.,0.), actual_q)
        require(len(manifest_q) == 4 and all(type(v) in (int,float) and isfinite(v) for v in manifest_q)
            and min(sum((float(a)-float(b))**2 for a,b in zip(actual_q,manifest_q)),
                sum((float(a)+float(b))**2 for a,b in zip(actual_q,manifest_q))) < TOL*TOL,
            'roller_source_transform', name + ':rotation')
        if not chain:
            require(name == 'root' and point(node.get('translation', [0,0,0])) == (0,0,0)
                and identity_vector(actual_q, (0.,0.,0.,1.)), 'roller_source_transform', owner_id + ':root')
        names[name] = index
        chains[index] = (*chain, index)
        for child in array(node.get('children', [])):
            visit(integer(child), (*chain, index))

    visit(integer(roots[0]), ())
    require(set(names) == set(declared), 'roller_source_hierarchy', owner_id + ':node coverage')

    def placed(value: Point, index: int) -> Point:
        for parent in reversed(chains[index]):
            row = nodes[parent]
            value = rotate(value, array(row.get('rotation', [0,0,0,1])))
            offset = point(row.get('translation', [0,0,0]))
            value = tuple(value[i] + offset[i] for i in range(3))
        return value

    meshes = []
    mesh_rows = array(glb.document.get('meshes'))
    for name, index in names.items():
        node = nodes[index]
        if 'mesh' not in node:
            continue
        mi = integer(node['mesh'])
        require(mi < len(mesh_rows), 'roller_mesh', name)
        primitives = array(object_value(mesh_rows[mi]).get('primitives'))
        require(bool(primitives), 'roller_mesh', name)
        merged_vertices = []
        merged_triangles = []
        for value in primitives:
            primitive = object_value(value)
            require(primitive.get('mode',4) == 4 and not primitive.get('targets') and not primitive.get('extensions'),
                'roller_mesh', name)
            vertices = tuple(placed(tuple(float(v) for v in row), index)
                for row in glb.accessor(integer(object_value(primitive.get('attributes')).get('POSITION')), True))
            indices = tuple(int(row[0]) for row in glb.accessor(integer(primitive.get('indices')), False))
            require(len(indices) % 3 == 0 and all(v < len(vertices) for v in indices), 'roller_mesh', name)
            base = len(merged_vertices)
            merged_triangles.extend(tuple(base+v for v in indices[i:i+3]) for i in range(0,len(indices),3))
            merged_vertices.extend(vertices)
        vertices = tuple(merged_vertices)
        meshes.append(NativeMesh(name,vertices,tuple(merged_triangles),bounds(vertices)))
    by_name = {row.name: row for row in meshes}
    sockets = {}
    for role in roles:
        candidates = [object_value(v) for v in array(asset.get('sockets')) if object_value(v).get('id') == role]
        require(len(candidates) == 1, 'roller_source_port', owner_id + ':' + role)
        socket = candidates[0]
        name = role + '_contact'
        require(socket.get('role') == role and socket.get('node_id') == name and socket.get('forms') == [form]
            and socket.get('max_load_kg') == 60000 and type(socket.get('max_load_kg')) is int
            and identity_vector(socket.get('normal'), (0.,1.,0.)), 'roller_source_port', owner_id + ':' + role)
        transform = object_value(socket.get('transform'))
        offset = point(transform.get('position_m'))
        require(identity_vector(transform.get('rotation_xyzw'), (0.,0.,0.,1.)) and name in by_name
            and len(chains[names[name]]) == 2, 'roller_source_port', owner_id + ':' + role)
        for animation in array(glb.document.get('animations', [])):
            require(all(object_value(object_value(channel).get('target')).get('node') not in chains[names[name]]
                for channel in array(object_value(animation).get('channels'))), 'roller_source_transform', name + ':animated socket')
        row = by_name[name]
        translation = point(nodes[names[name]].get('translation', [0,0,0]))
        vertices = tuple(tuple(v[i]-translation[i] for i in range(3)) for v in row.vertices)
        top, _ = plate_top(Mesh(vertices, row.triangles, translation))
        require(dist(top, offset) < TOL, 'roller_source_surface', owner_id + ':' + role)
        sockets[role] = placed(offset, names[name])
    return NativeAsset(str(asset['id']), sockets, tuple(meshes))


def overlaps(a: Bounds, b: Bounds, tolerance: float = 0.) -> bool:
    return all(min(a.max[i],b.max[i]) - max(a.min[i],b.min[i]) > tolerance for i in range(3))


def local_position(value: Point, pose: Pose) -> Point:
    return transform_point(tuple(value[i]-pose.position[i] for i in range(3)), Pose(position=(0.,0.,0.),yaw_rad=-pose.yaw_rad))


def primitive_bounds(row: Primitive, frame: Pose) -> Bounds:
    center = local_position(row.position_m, frame)
    yaw = row.yaw_rad-frame.yaw_rad
    half = tuple(v/2 for v in row.size_m)
    extent = (abs(cos(yaw))*half[0]+abs(sin(yaw))*half[2], half[1],
        abs(sin(yaw))*half[0]+abs(cos(yaw))*half[2])
    return Bounds(min=tuple(center[i]-extent[i] for i in range(3)),max=tuple(center[i]+extent[i] for i in range(3)))


def support_proof(geometry: tuple[Primitive, ...], native: tuple[NativeSupport, ...],
                  frame: Pose, start: Point, end: Point, material: Size) -> BedProof:
    require(len({row.id for row in geometry}) == len(geometry), 'roller_geometry_identity', BED)
    rollers = sorted((local_position(row.position_m,frame)[0], row) for row in geometry if row.role == 'roller')
    require(len(rollers) >= 3, 'roller_support_gap', 'missing bed rollers')
    native_points = sorted((local_position(row.center_m,frame)[0], row) for row in native)
    left = max(x for x,_ in native_points if x < rollers[0][0])
    right = min(x for x,_ in native_points if x > rollers[-1][0])
    stations = [left, *(x for x,_ in rollers), right]
    pitch = max(b-a for a,b in zip(stations,stations[1:]))
    require(pitch <= .65+TOL, 'roller_support_gap', str(pitch))
    surface_y = local_position(start,frame)[1]
    residual = max(abs(local_position(row.position_m,frame)[1]+float(row.radius_m or 0)-surface_y) for _,row in rollers)
    native_residual = max(abs(local_position(row.center_m,frame)[1]+row.radius_m-surface_y) for row in native)
    require(native_residual < TOL and all(row.width_m >= material[2] and row.radius_m > 0 for row in native),
        'roller_native_support', BED)
    require(residual < TOL and all(abs(local_position(row.position_m,frame)[2]) < TOL
        and row.shape == 'cylinder' and row.radius_m == .16 and row.length_m == 1.7
        and row.size_m == (.32,.32,1.7) and row.axis_m == (0.,0.,1.)
        and abs(row.yaw_rad-frame.yaw_rad) < TOL for _,row in rollers), 'roller_contact_geometry', BED)
    boxes = [(row,primitive_bounds(row,frame)) for row in geometry]
    rails = [(row,box) for row,box in boxes if row.role == 'rail']
    require(len(rails) == 2, 'roller_frame_support', BED + ':two rails')
    for x,roller in rollers:
        shafts = [(row,box) for row,box in boxes if row.role == 'shaft'
            and abs(local_position(row.position_m,frame)[0]-x) < TOL]
        bearings = [(row,box) for row,box in boxes if row.role == 'bearing'
            and abs(local_position(row.position_m,frame)[0]-x) < TOL]
        require(len(shafts) == 1 and len(bearings) == 2, 'roller_frame_support', roller.id + ':shaft bearings')
        shaft,shaft_box = shafts[0]
        require(shaft.shape == 'cylinder' and shaft.axis_m == (0.,0.,1.) and shaft.radius_m == .06
            and shaft.length_m == 2.2 and shaft.size_m == (.12,.12,2.2)
            and dist(shaft.position_m,roller.position_m) < TOL,
            'roller_frame_support', roller.id + ':shaft contact')
        for side in (-1,1):
            matching = [(row,box) for row,box in bearings
                if abs(local_position(row.position_m,frame)[2]-side*.98) < TOL]
            require(len(matching) == 1, 'roller_frame_support', roller.id + ':bearing side')
            bearing,box = matching[0]
            require(bearing.shape == 'box' and bearing.size_m == (.28,.28,.22)
                and abs(local_position(bearing.position_m,frame)[1]-(surface_y-.16)) < TOL
                and overlaps(shaft_box,box), 'roller_frame_support', bearing.id + ':bearing contact')
            require(any(rail.shape == 'box' and rail_box.min[0] <= box.min[0]+TOL
                and rail_box.max[0] >= box.max[0]-TOL and abs(rail_box.max[1]-box.min[1]) < TOL
                and rail_box.min[2] <= box.min[2]+TOL and rail_box.max[2] >= box.max[2]-TOL
                for rail,rail_box in rails), 'roller_frame_support', bearing.id + ':rail contact')
    legs = sorted(set(round(local_position(row.position_m,frame)[0],8) for row in geometry if row.role == 'leg'))
    require(len(legs) >= 2, 'roller_frame_support', BED)
    span = max(b-a for a,b in zip(legs,legs[1:]))
    require(span <= 3.+TOL and rollers[0][0]-legs[0] >= -1.2 and legs[-1]-rollers[-1][0] >= -1.2,
        'roller_frame_support', BED)
    for x in legs:
        pair = [(row,box) for row,box in boxes if row.role == 'leg'
            and abs(local_position(row.position_m,frame)[0]-x) < TOL]
        require(len(pair) == 2, 'roller_frame_support', BED + ':leg pair')
        for side in (-1,1):
            selected = [(row,box) for row,box in pair if abs(local_position(row.position_m,frame)[2]-side*.98) < TOL]
            require(len(selected) == 1, 'roller_frame_support', BED + ':leg side')
            leg,box = selected[0]
            require(leg.shape == 'box' and abs(box.min[1]-.12) < TOL
                and any(abs(rail_box.min[1]-box.max[1]) < TOL and rail_box.min[0] <= box.min[0]+TOL
                    and rail_box.max[0] >= box.max[0]-TOL and rail_box.min[2] <= box.min[2]+TOL
                    and rail_box.max[2] >= box.max[2]-TOL for _,rail_box in rails),
                'roller_frame_support', leg.id + ':rail leg contact')
            require(any(foot.role == 'foot' and foot.shape == 'box' and abs(foot_box.min[1]) < TOL
                and abs(foot_box.max[1]-box.min[1]) < TOL and foot_box.min[0] <= box.min[0]+TOL
                and foot_box.max[0] >= box.max[0]-TOL and foot_box.min[2] <= box.min[2]+TOL
                and foot_box.max[2] >= box.max[2]-TOL for foot,foot_box in boxes),
                'roller_frame_support', leg.id + ':grounded foot contact')
    all_stations = sorted(set(x for x,_ in native_points) | {x for x,_ in rollers})
    first, last = local_position(start,frame)[0],local_position(end,frame)[0]
    events = {first,last}
    half_length = material[0]/2
    for x in all_stations:
        for event in (x-half_length,x,x+half_length):
            if first < event < last:
                events.add(event)
    ordered = sorted(events)
    probes = sorted(events | {(a+b)/2 for a,b in zip(ordered,ordered[1:])})
    minimum, margin = len(all_stations), float('inf')
    for com in probes:
        contacts = [x for x in all_stations if abs(x-com) <= half_length+TOL]
        require(len(contacts) >= 2 and min(contacts) <= com+TOL and max(contacts) >= com-TOL,
            'roller_com_unsupported', str(com))
        minimum = min(minimum,len(contacts))
        margin = min(margin,com-min(contacts),max(contacts)-com)
    for lower,upper in zip(ordered,ordered[1:]):
        com = (lower+upper)/2
        contacts = [x for x in all_stations if abs(x-com) <= half_length]
        require(len(contacts) >= 2 and min(contacts) <= lower+TOL and max(contacts) >= upper-TOL,
            'roller_com_unsupported', f'{lower}:{upper}')
        minimum = min(minimum,len(contacts))
        margin = min(margin,lower-min(contacts),max(contacts)-upper)
    native_pitch = max(b-a for a,b in zip(all_stations,all_stations[1:]) if first <= a <= last and first <= b <= last)
    middle = len(stations)//2
    removed_pitch = stations[middle+1]-stations[middle-1]
    return BedProof(roller_count=len(rollers),leg_pair_count=len(legs),bridge_socket_gap_m=dist(start,end),
        native_center_gap_m=right-left,maximum_new_roller_pitch_m=pitch,maximum_native_roller_pitch_m=native_pitch,
        maximum_support_span_m=span,minimum_contacts_under_reference_material=minimum,
        minimum_com_bracket_margin_m=margin,contact_height_residual_m=max(residual,native_residual),
        removed_middle_roller_detected=removed_pitch > .65)


def build_roller_links(world: FactoryWorld, root: Path) -> RollerLinks:
    require(world.units == 'm', 'roller_world_units', 'world')
    raw = verified_sources(root)
    manifest = json_object(raw[MANIFEST])
    selected = []
    owners = []
    for identity, kind, roles in (('CAST-SLAB','caster',('work','exit')),('CUT-SLAB','shear',('entry','work'))):
        rows = [object_value(v) for v in array(manifest.get('assets')) if object_value(v).get('id') == f'steelflow:{kind}:{identity}']
        require(len(rows) == 1, 'roller_source_identity', identity)
        asset = rows[0]
        source = object_value(object_value(asset.get('source')).get('artifact'))
        lod = next(object_value(v) for v in array(asset.get('lods')) if object_value(v).get('level') == 0)
        artifact = object_value(lod.get('artifact'))
        for record in (source,artifact):
            path = str(record.get('path'))
            require(record.get('status') == 'built' and record.get('sha256') == PINS.get(path)
                and path in raw, 'roller_source_identity', identity + ':artifact')
        selected.append(measure_asset(asset,Glb.read(raw[str(artifact['path'])]),identity,kind,roles,'SLAB'))
        matches = [o for o in world.owners if o.id == identity]
        require(len(matches) == 1 and matches[0].kind == 'equipment' and 'roller' in matches[0].modes,
            'roller_owner', identity)
        owners.append(matches[0])
    cast,cut = selected
    cast_owner,cut_owner = owners
    frame = cast_owner.pose
    cut_local = local_position(cut_owner.pose.position, frame)
    require(abs(cut_owner.pose.yaw_rad-frame.yaw_rad) < TOL and abs(cut_local[1]) < TOL
        and abs(cut_local[2]) < TOL and cut_local[0] > 12, 'roller_alignment', LINK)
    ports = []
    nodes = []
    for owner, source in zip(owners,selected):
        for role, value in source.sockets.items():
            position = transform_point(value,owner.pose)
            node_id = PREFIX+'node:'+owner.id+':'+role
            port_id = PREFIX+'port:'+owner.id+':'+role
            require(all(row.id != node_id for row in world.nodes) and all(row.id != port_id for row in world.ports),
                'roller_preview_alias', port_id)
            nodes.append(RollerNode(id=node_id,position_m=position))
            ports.append(BoundPort(id=port_id,owner_id=owner.id,socket_id=role,node_id=node_id,
                form='SLAB',source_asset_id=source.asset_id,source_node_id=role+'_contact',
                source_socket_id=role,source_local_m=value,position_m=position,declared_max_load_kg=60000))
    native = []
    native_boxes = []
    equipment = []
    for owner, source in zip(owners,selected):
        for mesh in source.meshes:
            world_vertices = tuple(transform_point(v,owner.pose) for v in mesh.vertices)
            native_boxes.append((owner.id,mesh.name,bounds(tuple(local_position(v,frame) for v in world_vertices))))
            if mesh.name.startswith(('output_roll_', 'withdrawal_roll')) and mesh.name.endswith('_surface') or mesh.name.startswith('support_roll_'):
                box = mesh.bounds
                center = tuple((box.min[i]+box.max[i])/2 for i in range(3))
                radius = (box.max[1]-box.min[1])/2
                native.append(NativeSupport(owner_id=owner.id,source_node_id=mesh.name,
                    center_m=transform_point(center,owner.pose),radius_m=radius,width_m=box.max[2]-box.min[2],
                    top_m=transform_point((center[0],box.max[1],center[2]),owner.pose)[1]))
        equipment.append(EquipmentDisplay(owner_id=owner.id,asset_id=source.asset_id,
            source_glb_path=f'public/assets/steelworks/steelmaking/{owner.id}-lod0.glb',
            position_m=owner.pose.position,yaw_rad=owner.pose.yaw_rad,
            native_bounds_m=bounds(tuple(v for mesh in source.meshes for v in mesh.vertices))))
    work,exit_port,entry,cut_work = ports
    start = local_position(exit_port.position_m,frame)
    end = local_position(entry.position_m,frame)
    require(abs(start[1]-end[1]) < TOL and abs(start[2]-end[2]) < TOL,
        'roller_alignment', LINK + ':socket heights')
    native_local = [(local_position(s.center_m,frame)[0],s) for s in native]
    left = max(x for x,s in native_local if s.owner_id == cast_owner.id)
    right = min(x for x,s in native_local if s.owner_id == cut_owner.id)
    require(right-left > 2, 'roller_gap', LINK)
    count = ceil((right-left)/.6)
    stations = [left+(right-left)*i/count for i in range(1,count)]
    top = start[1]
    pieces = []

    def add(role: Literal['roller','shaft','bearing','rail','leg','foot'], name: str, position: Point,
            size: Size, radius: float | None = None, length: float | None = None) -> None:
        pieces.append(Primitive(id=BED+':'+name,bed_id=BED,role=role,shape='cylinder' if radius else 'box',
            position_m=transform_point(position,frame),size_m=size,yaw_rad=frame.yaw_rad,
            radius_m=radius,length_m=length,axis_m=(0.,0.,1.) if radius else None))

    for i,x in enumerate(stations):
        add('roller',f'roller:{i:03}',(x,top-.16,0.),(.32,.32,1.7),.16,1.7)
        add('shaft',f'shaft:{i:03}',(x,top-.16,0.),(.12,.12,2.2),.06,2.2)
        for side in (-1,1):
            add('bearing',f'bearing:{i:03}:{side}',(x,top-.16,side*.98),(.28,.28,.22))
    rail_a,rail_b = stations[0]-.14,stations[-1]+.14
    for side in (-1,1):
        add('rail',f'rail:{side}',((rail_a+rail_b)/2,top-.45,side*.98),(rail_b-rail_a,.30,.22))
    foundations = [(box.min[0],box.max[0]) for _,name,box in native_boxes if name == 'foundation']
    first = max(rail_a,max(b for a,b in foundations if a < left)+.3)
    last = min(rail_b,min(a for a,b in foundations if b > right)-.3)
    leg_count = ceil((last-first)/3)
    for i in range(leg_count+1):
        x = first+(last-first)*i/leg_count
        for side in (-1,1):
            add('foot',f'foot:{i:03}:{side}',(x,.06,side*.98),(.45,.12,.45))
            height = top-.60-.12
            add('leg',f'leg:{i:03}:{side}',(x,.12+height/2,side*.98),(.18,height,.18))
    material = (2.4,.2,1.35)
    proof = support_proof(tuple(pieces),tuple(native),frame,work.position_m,cut_work.position_m,material)
    proof = proof.model_copy(update={'bridge_socket_gap_m':dist(exit_port.position_m,entry.position_m)})
    sweep = Bounds(min=(local_position(work.position_m,frame)[0]-material[0]/2,top,-material[2]/2),
        max=(local_position(cut_work.position_m,frame)[0]+material[0]/2,top+material[1],material[2]/2))
    world_sweep = bounds(tuple(transform_point((x,y,z),frame)
        for x in (sweep.min[0],sweep.max[0]) for y in (sweep.min[1],sweep.max[1])
        for z in (sweep.min[2],sweep.max[2])))
    for owner_id,name,box in native_boxes:
        support_names = {(s.owner_id,s.source_node_id) for s in native}
        contact = ((owner_id,name) in support_names or name.endswith('_contact')) and box.max[1] <= top+TOL
        require(contact or not overlaps(sweep,box), 'roller_material_obstruction', owner_id+':'+name)
    for piece in pieces:
        box = primitive_bounds(piece,frame)
        contact = piece.role == 'roller' and box.max[1] <= top+TOL
        require(contact or not overlaps(sweep,box), 'roller_material_obstruction', piece.id)
        for owner_id,name,native_box in native_boxes:
            require(not overlaps(box,native_box), 'roller_native_collision', piece.id+':'+owner_id+':'+name)
    hall_ids = set() if world.spatial is None else {row.id for row in world.spatial.halls}
    bed_bounds = bounds(tuple(v for p in pieces for v in (primitive_bounds(p,frame).min,primitive_bounds(p,frame).max)))
    for footprint in world.footprints:
        if footprint.owner_id in {o.id for o in owners} | hall_ids:
            continue
        center = local_position(footprint.pose.position,frame)
        yaw = footprint.pose.yaw_rad-frame.yaw_rad
        hx,hy,hz = (v/2 for v in footprint.size_m)
        extents = (abs(cos(yaw))*hx+abs(sin(yaw))*hz,hy,abs(sin(yaw))*hx+abs(cos(yaw))*hz)
        box = Bounds(min=tuple(center[i]-extents[i] for i in range(3)),max=tuple(center[i]+extents[i] for i in range(3)))
        require(not overlaps(sweep,box) and not overlaps(bed_bounds,box), 'roller_world_obstruction', footprint.id)
    edges = tuple(RollerEdge(id=LINK+':'+name,from_node_id=a.node_id,to_node_id=b.node_id,
        form='SLAB',points_m=(a.position_m,b.position_m),length_m=dist(a.position_m,b.position_m),kind=kind,link_id=LINK)
        for name,a,b,kind in (('cast-native',work,exit_port,'native'),('bridge',exit_port,entry,'bridge'),
            ('cut-native',entry,cut_work,'native')))
    inventory = object_value(json_object(raw['shared/coverage-registry.json']).get('observed_inventory'))
    connections = tuple(str(object_value(v)['id']) for v in array(inventory.get('compiled_connections'))
        if object_value(v).get('from_equipment_id') == 'CAST-SLAB' and object_value(v).get('to_equipment_id') == 'CUT-SLAB')
    require(len(connections) == 10, 'roller_source_connections', LINK)
    return RollerLinks(sources=tuple(SourceHash(path=p,sha256=h) for p,h in sorted(PINS.items())),
        nodes=tuple(nodes),ports=tuple(ports),edges=edges,links=(RollerLink(id=LINK,from_owner_id='CAST-SLAB',
            to_owner_id='CUT-SLAB',form='SLAB',from_port_id=work.id,to_port_id=cut_work.id,
            node_ids=tuple(n.id for n in nodes),edge_ids=tuple(e.id for e in edges),source_connection_ids=connections,bed_id=BED),),
        endpoint_overrides=tuple(EndpointOverride(owner_id=p.owner_id,form=p.form,port_id=p.id) for p in (work,cut_work)),
        geometry=tuple(pieces),beds=(RollerBed(id=BED,link_id=LINK,start_port_id=exit_port.id,end_port_id=entry.id,
            start_m=exit_port.position_m,end_m=entry.position_m,length_m=dist(exit_port.position_m,entry.position_m),
            material_size_m=material,material_com_offset_m=(0.,material[1]/2,0.),support_frame=frame,
            swept_envelope_m=world_sweep,roller_pitch_limit_m=.65,support_span_limit_m=3.,geometry_ids=tuple(p.id for p in pieces),
            native_supports=tuple(native),proof=proof,
            design_note='New synthetic bed; 2.4m material length is a geometric reference assumption. Width 1.35m and thickness .20m follow original casting.py SECTION. No industrial load claim.'),),
        equipment=tuple(equipment),limitations=(
            'Topology preview only; original world, cranes and admission gates remain unchanged.',
            '60000kg is an original socket declaration, not bed WLL or industrial load admission.',
            '2.4m reference piece and centered COM are design assumptions, not runtime material evidence.',
            'CPU original GLB rest mesh bounds provide conservative collision exclusion; no Blender or browser run.',
            'Drive power, thermal effects, bearings, structural stress, foundations and runtime gross loads remain pending.',
            'Native cutting operation motion is outside this stationary bed/rest-pose traversal proof.',
            'HSM HOT_STRIP is not mapped to native STRIP. HR cooling/coiler flexible winding needs separate material and swept-contact evidence.',))
