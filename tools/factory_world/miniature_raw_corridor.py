"""Source-sized NORTH conveyor design overlay; geometry is never flow admission."""
from hashlib import sha256
from math import atan2, ceil, cos, dist, pi, sin
from pathlib import Path
from typing import Final, Literal, Self, assert_never

from pydantic import ConfigDict, model_validator

from app.operations.world_contract import FactoryWorld
from app.operations.world_geometry import transform_point
from app.operations.world_spatial_types import DesignProfile
from app.operations.world_types import (
    Footprint, Number, Point, Pose, PositiveNumber, Record, Segment, Size, WorldContractError, require,
)
from .miniature_caster_geometry import Glb, array, identity_vector, integer, json_object, object_value, point
from .miniature_charge_intake import ChargeIntake, build_charge_intake

HISTORY: Final = '.omo/evidence/uniform-fidelity/uf-20261030-resume06/task-28/implementation/all-families-02/assets'
TRANSPORT: Final = 'public/assets/steelworks/transport/'
NATIVE: Final = 'assets/source/transport/conveyor.blend'
ORIGINAL_PINS: Final = {
    NATIVE: '4ee0f3f061ead1cca3954fc64a83af3cde7b80f506a4f29223834b2cefa75fab',
    TRANSPORT + 'conveyor-lod0.glb': '1f6dadae9400630793779afee433dcb85e277401a23525bdd6534af2590bc26c',
    TRANSPORT + 'conveyor-lod1.glb': '453658933b82614421ddda708e4b55c1280fd6150cf531a1b90ac8d3359143ce',
    TRANSPORT + 'conveyor-lod2.glb': '6cb5b06fdceae2af9b0c8624b2152acec660933fb8c38fd1f9f60378709635c1',
    TRANSPORT + 'manifest.json': '4e2446f73a8b44430adf2c47b0b672ad719709378e34d91ccd67b45b0dee80f0',
}
EDGE_IDS: Final = tuple(f'miniature:conveyor:{i}:out' for i in range(3))
TOL: Final = 1e-5
Role = Literal['belt_deck', 'return_belt', 'pulley', 'shaft', 'idler',
               'longitudinal_support', 'portal_header', 'bearing_seat', 'crosshead', 'leg', 'foot']


class SourceHash(Record):
    path: str
    resolved_path: str
    sha256: str


class SourceMeasurement(Record):
    asset_id: Literal['steelflow:transport:conveyor'] = 'steelflow:transport:conveyor'
    units: Literal['m'] = 'm'
    forward_axis: Literal['+X'] = '+X'
    belt_length_m: float
    belt_width_m: float
    upper_thickness_m: float
    return_thickness_m: float
    deck_top_m: float
    fixed_pad_plane_m: float
    pad_step_m: float
    socket_positions_m: tuple[Point, ...]
    socket_declared_max_load_kg: Literal[40000] = 40000
    source_forms: tuple[str, ...]
    socket_rating_is_flow_admission: Literal[False] = False


class Primitive(Record):
    model_config = ConfigDict(revalidate_instances='always')

    id: str
    bed_id: str
    role: Role
    shape: Literal['box', 'cylinder']
    position_m: Point
    size_m: Size
    yaw_rad: Number
    radius_m: PositiveNumber | None = None
    length_m: PositiveNumber | None = None
    axis_m: Point | None = None
    origin: Literal['new_design'] = 'new_design'

    @model_validator(mode='after')
    def render_bounds_agree(self) -> Self:
        match self.role:
            case 'pulley' | 'shaft' | 'idler':
                require(self.shape == 'cylinder', 'raw_primitive_role_shape', self.id)
                if self.radius_m is None or self.length_m is None:
                    raise WorldContractError('raw_primitive_cylinder', self.id)
                require(self.axis_m == (0., 0., 1.), 'raw_primitive_cylinder', self.id)
                require(self.size_m == (2 * self.radius_m, 2 * self.radius_m, self.length_m),
                    'raw_primitive_bounds', self.id)
            case ('belt_deck' | 'return_belt' | 'longitudinal_support' | 'portal_header'
                  | 'bearing_seat' | 'crosshead' | 'leg' | 'foot'):
                require(self.shape == 'box', 'raw_primitive_role_shape', self.id)
                require(self.radius_m is self.length_m is self.axis_m is None,
                    'raw_primitive_box', self.id)
            case unreachable:
                assert_never(unreachable)
        return self


class RunProof(Record):
    maximum_trestle_span_m: float
    maximum_idler_pitch_m: float
    minimum_foot_bottom_m: float
    deck_endpoint_residual_m: float
    deck_gap_m: float
    trestle_count: int
    idler_count: int
    maximum_standard_span_m: float
    maximum_portal_span_m: float
    portal_span_count: int


class SupportSpan(Record):
    start_station_m: float
    end_station_m: float
    kind: Literal['standard', 'portal_bridge']
    limit_m: float
    obstacle_ids: tuple[str, ...] = ()
    structural_admission: Literal['PENDING'] = 'PENDING'


class RawRun(Record):
    id: str
    edge_id: str
    from_node_id: str
    to_node_id: str
    start_m: Point
    end_m: Point
    length_m: float
    yaw_rad: float
    belt_width_m: float
    deck_top_m: float
    ground_m: float = 0.
    deck_start_m: Point
    deck_end_m: Point
    deck_length_m: float
    trim_start_m: float
    trim_end_m: float
    support_spans: tuple[SupportSpan, ...]
    geometry_ids: tuple[str, ...]
    proof: RunProof


class PendingTransition(Record):
    id: str
    kind: Literal['right_angle_transfer', 'stockpile_to_belt', 'belt_to_charge']
    status: Literal['PENDING'] = 'PENDING'
    position_m: Point
    incoming_edge_id: str | None
    outgoing_edge_id: str | None
    turn_angle_rad: float | None = None
    geometric_overlap_area_m2: float | None = None
    incoming_deck_end_m: Point | None = None
    outgoing_deck_start_m: Point | None = None
    gap_distance_m: float | None = None
    reason: str


class ClearanceFinding(Record):
    kind: Literal['footprint_intersection', 'corridor_crossing', 'profile_sweep_intersection']
    status: Literal['PENDING'] = 'PENDING'
    run_id: str
    reference_id: str
    geometry_ids: tuple[str, ...] = ()
    detail: str


class ProfileSweep(Record):
    id: str
    segment_id: str
    profile_id: str
    component: Literal['body', 'load']
    profile: DesignProfile
    box: Footprint
    source_points_m: tuple[Point, Point]


class Clearance(Record):
    status: Literal['PENDING'] = 'PENDING'
    checked_footprints: int
    checked_corridors: int
    findings: tuple[ClearanceFinding, ...]
    profile_sweeps: tuple[ProfileSweep, ...]
    actual_collision_count: int
    footprint_collision_count: int
    swept_collision_count: int
    minimum_crossing_vertical_clearance_m: float
    detail: str


class RawCorridor(Record):
    model_config = ConfigDict(revalidate_instances='always')

    schema_version: Literal[1] = 1
    revision: Literal['task7-source-raw-v1'] = 'task7-source-raw-v1'
    status: Literal['draft_unadmitted'] = 'draft_unadmitted'
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
    load_admission: Literal['PENDING'] = 'PENDING'
    sources: tuple[SourceHash, ...]
    world_sha256: str
    source_measurement: SourceMeasurement
    runs: tuple[RawRun, ...]
    geometry: tuple[Primitive, ...]
    transitions: tuple[PendingTransition, ...]
    clearance: Clearance
    cross_run_intersection_count: Literal[0] = 0
    design_note: str
    limitations: tuple[str, ...]
    charge_intake: ChargeIntake | None = None


def verified_sources(root: Path, historical_root: Path | None = None) -> tuple[SourceHash, ...]:
    require(root.is_absolute() and root.is_dir(), 'raw_source_root', str(root))
    candidates = (historical_root,) if historical_root is not None else (root, *root.parents)
    matches = tuple(p for p in candidates if (p / HISTORY / NATIVE).is_file())
    require(bool(matches), 'raw_original_missing', HISTORY)
    found = matches[0]
    sources = []
    for relative, expected in ORIGINAL_PINS.items():
        path = found / HISTORY / relative
        require(path.is_file() and not path.is_symlink(), 'raw_source_file', str(path))
        digest = sha256(path.read_bytes()).hexdigest()
        require(digest == expected, 'raw_source_hash', str(path))
        sources.append(SourceHash(path=HISTORY + '/' + relative, resolved_path=str(path), sha256=digest))
    for relative in ('assets/source/transport/bulk.py', 'assets/source/transport/geometry.py',
                     'tools/factory_world/miniature_infrastructure.py',
                     'tools/factory_world/design.py',
                     'tools/factory_world/builder.py',
                     'tools/factory_world/miniature_layout.py',
                     'tools/factory_world/miniature_charge_intake.py',
                     'tools/factory_world/miniature_raw_corridor.py'):
        path = root / relative
        sources.append(SourceHash(path=relative, resolved_path=str(path), sha256=sha256(path.read_bytes()).hexdigest()))
    return tuple(sources)


def measure_source(manifest_raw: bytes, glb_raw: bytes) -> SourceMeasurement:
    manifest = json_object(manifest_raw)
    assets = [object_value(v) for v in array(manifest.get('assets'))
              if object_value(v).get('id') == 'steelflow:transport:conveyor']
    require(len(assets) == 1, 'raw_source_identity', 'conveyor')
    asset = assets[0]
    require(asset.get('coordinate_system') == {'length': 'm', 'up': '+Y', 'forward': '+X',
        'handedness': 'right', 'angle': 'rad'}, 'raw_source_units', 'metres/+X/+Y')
    glb = Glb.read(glb_raw)
    nodes = [object_value(v) for v in array(glb.document.get('nodes'))]
    roots = [i for i, n in enumerate(nodes) if n.get('name') == 'root']
    require(len(roots) == 1, 'raw_source_transform', 'unique root')
    root = nodes[roots[0]]
    require('matrix' not in root and identity_vector(root.get('translation', [0, 0, 0]), (0., 0., 0.))
        and identity_vector(root.get('rotation', [0, 0, 0, 1]), (0., 0., 0., 1.))
        and identity_vector(root.get('scale', [1, 1, 1]), (1., 1., 1.)), 'raw_source_transform', 'root')
    children = {integer(v) for v in array(root.get('children'))}
    meshes = array(glb.document.get('meshes'))

    def bounds(name: str) -> tuple[Point, Point]:
        matches = [(i, n) for i, n in enumerate(nodes) if n.get('name') == name]
        require(len(matches) == 1, 'raw_source_mesh', name)
        index, node = matches[0]
        require(index in children and 'matrix' not in node
            and identity_vector(node.get('scale', [1, 1, 1]), (1., 1., 1.))
            and identity_vector(node.get('rotation', [0, 0, 0, 1]), (0., 0., 0., 1.)),
            'raw_source_transform', name)
        offset = point(node.get('translation', [0, 0, 0]))
        vertices = []
        for value in array(object_value(meshes[integer(node.get('mesh'))]).get('primitives')):
            primitive = object_value(value)
            require(primitive.get('mode', 4) == 4, 'raw_source_mesh', name)
            rows = glb.accessor(integer(object_value(primitive.get('attributes')).get('POSITION')), True)
            vertices.extend(tuple(float(v[i]) + offset[i] for i in range(3)) for v in rows)
        require(bool(vertices), 'raw_source_mesh', name)
        return (tuple(min(v[i] for v in vertices) for i in range(3)),
                tuple(max(v[i] for v in vertices) for i in range(3)))

    lower, upper = bounds('conveyor_upper_belt')
    return_lower, return_upper = bounds('conveyor_return_belt')
    size = tuple(upper[i] - lower[i] for i in range(3))
    require(dist(size, (18., .09, 1.4)) < TOL and abs(upper[1] - 2.045) < TOL,
        'raw_source_dimensions', '18m x 1.4m deck')
    sockets = []
    for role, x in (('entry', -8.2), ('support', 0.), ('exit', 8.2)):
        rows = [object_value(v) for v in array(asset.get('sockets')) if object_value(v).get('id') == role]
        require(len(rows) == 1, 'raw_source_socket', role)
        socket = rows[0]
        require(socket.get('node_id') == role + '_contact' and socket.get('role') == role
            and socket.get('forms') == ['ORE', 'SCRAP', 'PACKAGED']
            and type(socket.get('max_load_kg')) is int and socket.get('max_load_kg') == 40000
            and identity_vector(socket.get('normal'), (0., 1., 0.)), 'raw_source_socket', role)
        lo, hi = bounds(role + '_contact')
        local = point(object_value(socket.get('transform')).get('position_m'))
        require(dist(local, (0., .02, 0.)) < TOL and abs(hi[1] - 2.085) < TOL
            and abs((hi[0] + lo[0]) / 2 - x) < TOL, 'raw_source_pad', role)
        sockets.append((x, hi[1], 0.))
    return SourceMeasurement(belt_length_m=size[0], belt_width_m=size[2], upper_thickness_m=size[1],
        return_thickness_m=return_upper[1] - return_lower[1], deck_top_m=upper[1],
        fixed_pad_plane_m=sockets[0][1], pad_step_m=sockets[0][1] - upper[1],
        socket_positions_m=tuple(sockets), source_forms=('ORE', 'SCRAP', 'PACKAGED'))


def route_spans(world: FactoryWorld) -> tuple[Segment, ...]:
    require((world.units, world.up_axis, world.forward_axis, world.yaw_unit) == ('m', 'Y', '+X', 'rad'),
        'raw_world_units', 'metres/+X/+Y/radians')
    require(world.spatial is not None, 'raw_route', 'missing spatial')
    routes = [r for r in world.spatial.routes if r.id == 'raw:loaded']
    require(len(routes) == 1 and routes[0].segment_ids == EDGE_IDS, 'raw_route', 'three ordered true edge IDs')
    rows = {s.id: s for s in world.segments}
    require(all(e in rows for e in EDGE_IDS), 'raw_segment_missing', 'raw:loaded')
    spans = tuple(rows[e] for e in EDGE_IDS)
    nodes = {n.id: n for n in world.nodes}
    for span in spans:
        require(span.mode == 'conveyor' and len(span.points) == 2, 'raw_segment', span.id)
        a, b = span.points
        require(a[1] == b[1] == 12. and dist(a, b) > 18.
            and (a[0] == b[0] or a[2] == b[2]), 'raw_segment', span.id)
        require(span.from_node_id in nodes and span.to_node_id in nodes
            and nodes[span.from_node_id].position == a and nodes[span.to_node_id].position == b,
            'raw_endpoint', span.id)
    require(spans[0].points == ((82.5, 12., -520.), (-200., 12., -520.))
        and spans[1].points == ((-200., 12., -520.), (-200., 12., -100.))
        and spans[2].points == ((-200., 12., -100.), (54., 12., -100.)),
        'raw_route_frame', 'source-authored NORTH route')
    require(all(a.to_node_id == b.from_node_id for a, b in zip(spans, spans[1:])),
        'raw_route_gap', 'directed joints')
    return spans


def plan_box(start: Point, end: Point, width: float) -> Primitive:
    return Primitive(id='raw-plan', bed_id='raw-plan', role='belt_deck', shape='box',
        position_m=((start[0] + end[0]) / 2, 0., (start[2] + end[2]) / 2),
        size_m=(dist(start, end), 1., width),
        yaw_rad=atan2(-(end[2] - start[2]), end[0] - start[0]))


def plan_overlap(a: Primitive, b: Footprint) -> bool:
    return boxes_overlap(a.model_copy(update={'position_m': (a.position_m[0], 0., a.position_m[2]),
        'size_m': (a.size_m[0], 1., a.size_m[2])}), b.model_copy(update={
            'pose': b.pose.model_copy(update={'position': (b.pose.position[0], 0., b.pose.position[2])}),
            'size_m': (b.size_m[0], 1., b.size_m[2])}))


def profile_sweeps(world: FactoryWorld, spans: tuple[Segment, ...]) -> tuple[ProfileSweep, ...]:
    """Exact straight fixed-yaw extrusion of declared body/load boxes with clearance."""
    require(world.spatial is not None, 'raw_route', 'spatial')
    profiles = {p.id: p for p in world.spatial.profiles}
    policies = {p.segment_id: p for p in world.spatial.segment_policies}
    plans = tuple(plan_box(s.points[0], s.points[-1], 2.2) for s in spans)
    result = []
    for segment in world.segments:
        if segment.mode == 'conveyor':
            continue
        policy = policies.get(segment.id)
        require(policy is not None, 'raw_profile_policy', segment.id)
        for profile_id in policy.profile_ids:
            require(profile_id in profiles, 'raw_profile_missing', profile_id)
            profile = profiles[profile_id]
            require(profile.mode == segment.mode, 'raw_profile_mode', segment.id + ':' + profile_id)
            for index, (a, b) in enumerate(zip(segment.points, segment.points[1:])):
                require(a[1] == b[1], 'raw_sweep_graded', segment.id)
                yaw = atan2(-(b[2] - a[2]), b[0] - a[0])
                length = dist(a, b)
                require(length > 0, 'raw_sweep_zero', segment.id)
                pose = Pose(position=tuple((a[i] + b[i]) / 2 for i in range(3)), yaw_rad=yaw)
                for component, size, offset in (
                    ('body', (max(profile.size_m[0], profile.consist_length_m), *profile.size_m[1:]), profile.body_offset_m),
                    ('load', profile.load_size_m, profile.load_offset_m)):
                    identity = f'raw:sweep:{segment.id}:{profile_id}:{index}:{component}'
                    center = transform_point((offset[0], offset[1] + profile.clearance_m / 2, offset[2]), pose)
                    box = Footprint(id='fp:' + identity, owner_id='raw-sweep',
                        pose=Pose(position=center, yaw_rad=yaw),
                        size_m=(length + size[0] + 2 * profile.clearance_m,
                            size[1] + profile.clearance_m, size[2] + 2 * profile.clearance_m))
                    if any(plan_overlap(p, box) for p in plans):
                        result.append(ProfileSweep(id=identity, segment_id=segment.id,
                            profile_id=profile_id, component=component, profile=profile,
                            box=box, source_points_m=(a, b)))
    return tuple(result)


def support_layout(start: Point, end: Point, obstacles: tuple[Footprint, ...]) -> tuple[SupportSpan, ...]:
    length = dist(start, end)
    yaw = atan2(-(end[2] - start[2]), end[0] - start[0])
    axis = (cos(yaw), -sin(yaw))
    plan = plan_box(start, end, 2.2)
    blocked = []
    for obstacle in obstacles:
        if not plan_overlap(plan, obstacle):
            continue
        center = (obstacle.pose.position[0] - start[0]) * axis[0] + (obstacle.pose.position[2] - start[2]) * axis[1]
        angle = obstacle.pose.yaw_rad - yaw
        half = (abs(cos(angle)) * obstacle.size_m[0] + abs(sin(angle)) * obstacle.size_m[2]) / 2
        lo, hi = max(.3, center - half - .55), min(length - .3, center + half + .55)
        if hi > lo:
            require(lo > .3 and hi < length - .3, 'raw_support_site', obstacle.id)
            blocked.append((lo, hi, (str(obstacle.id),)))
    merged: list[tuple[float, float, tuple[str, ...]]] = []
    for lo, hi, refs in sorted(blocked):
        if merged and lo <= merged[-1][1]:
            previous = merged.pop()
            merged.append((previous[0], max(hi, previous[1]), (*previous[2], *refs)))
        else:
            merged.append((lo, hi, refs))
    result = []
    cursor = .3
    for lo, hi, refs in (*merged, (length - .3, length - .3, ())):
        if lo > cursor:
            count = ceil((lo - cursor) / 4.)
            stations = tuple(cursor + (lo - cursor) * i / count for i in range(count + 1))
            result.extend(SupportSpan(start_station_m=a, end_station_m=b, kind='standard', limit_m=4.)
                for a, b in zip(stations, stations[1:]))
        if hi > lo:
            require(hi - lo <= 18., 'raw_portal_span', ':'.join(refs))
            result.append(SupportSpan(start_station_m=lo, end_station_m=hi,
                kind='portal_bridge', limit_m=18., obstacle_ids=refs))
        cursor = hi
    return tuple(result)


def make_run(span: Segment, source: SourceMeasurement, obstacles: tuple[Footprint, ...],
             ordinal: int) -> tuple[RawRun, tuple[Primitive, ...]]:
    start, end = span.points
    route_length = dist(start, end)
    yaw = atan2(-(end[2] - start[2]), end[0] - start[0])
    trim_start, trim_end = (0. if ordinal == 0 else 1.5), (0. if ordinal == 2 else 1.5)
    length = route_length - trim_start - trim_end
    original_pose = Pose(position=start, yaw_rad=yaw)
    plan = plan_box(start, end, 2.2)
    relevant = tuple(o for o in obstacles if plan_overlap(plan, o))
    highest = max((o.pose.position[1] + o.size_m[1] / 2 for o in relevant), default=0.)
    top = max(12., ceil((highest + 1.39 + .25) * 2) / 2)
    require(top <= 14., 'raw_design_height', span.id)
    deck_start = transform_point((trim_start, top - start[1], 0.), original_pose)
    deck_end = transform_point((route_length - trim_end, top - start[1], 0.), original_pose)
    bed = 't7:raw:run:' + span.id
    pose = Pose(position=(deck_start[0], 0., deck_start[2]), yaw_rad=yaw)
    parts = []
    width = round(source.belt_width_m, 6)

    def add(label: str, role: Role, size: Size, at: Point, radius: float | None = None) -> None:
        parts.append(Primitive(id=bed + ':' + label, bed_id=bed, role=role,
            shape='box' if radius is None else 'cylinder', position_m=transform_point(at, pose),
            size_m=size, yaw_rad=yaw, radius_m=radius, length_m=None if radius is None else size[2],
            axis_m=None if radius is None else (0., 0., 1.)))

    add('deck', 'belt_deck', (length, .09, width), (length / 2, top - .045, 0.))
    add('return', 'return_belt', (length, .08, width), (length / 2, top - .73, 0.))
    for label, x in (('tail', .3), ('head', length - .3)):
        add(label, 'pulley', (.6, .6, width), (x, top - .39, 0.), .3)
        add(label + '-shaft', 'shaft', (.24, .24, width + .45), (x, top - .39, 0.), .12)
        for side in (-1., 1.):
            add(label + '-bearing:' + str(side), 'bearing_seat', (.24, .28, .14),
                (x, top - .65, side * .84))
    for side in (-1., 1.):
        add('beam:' + str(side), 'longitudinal_support', (length - 1., .5, .18),
            (length / 2, top - .54, side * .8))
    support_spans = support_layout(deck_start, deck_end, relevant)
    stations = (support_spans[0].start_station_m, *(s.end_station_m for s in support_spans))
    for i, x in enumerate(stations):
        end_frame = i in (0, len(stations) - 1)
        add('crosshead:' + str(i), 'crosshead', (.6 if end_frame else .3, .6, 2.2), (x, top - 1.09, 0.))
        for side in (-1., 1.):
            name = str(i) + ':' + str(side)
            leg_top = top - 1.39
            add('leg:' + name, 'leg', (.18, leg_top - .3, .18), (x, (leg_top + .3) / 2, side * .8))
            add('foot:' + name, 'foot', (.6, .3, .6), (x, .15, side * .8))
    for i, support in enumerate(support_spans):
        match support.kind:
            case 'portal_bridge':
                for side in (-1., 1.):
                    add(f'portal:{i}:{side}', 'portal_header',
                        (support.end_station_m - support.start_station_m, .3, .18),
                        ((support.start_station_m + support.end_station_m) / 2, top - .94, side * .8))
            case 'standard':
                continue
            case unreachable:
                assert_never(unreachable)
    idlers = ceil((length - 1.4) / .9)
    for i in range(idlers + 1):
        x = .7 + (length - 1.4) * i / idlers
        add('idler:' + str(i), 'idler', (.2, .2, 1.8), (x, top - .19, 0.), .1)
    geometry = tuple(parts)
    proof = inspect_run(geometry, deck_start, deck_end, width, support_spans=support_spans)
    return RawRun(id=bed, edge_id=span.id, from_node_id=span.from_node_id, to_node_id=span.to_node_id,
        start_m=start, end_m=end, length_m=route_length, yaw_rad=yaw, belt_width_m=width, deck_top_m=top,
        deck_start_m=deck_start, deck_end_m=deck_end, deck_length_m=length,
        trim_start_m=trim_start, trim_end_m=trim_end, support_spans=support_spans,
        geometry_ids=tuple(p.id for p in geometry), proof=proof), geometry


def inspect_run(geometry: tuple[Primitive, ...], start: Point, end: Point, width: float,
                *, support_spans: tuple[SupportSpan, ...]) -> RunProof:
    length = dist(start, end)
    top = start[1]
    require(end[1] == top, 'raw_deck_gap', 'level straight deck')
    yaw = atan2(-(end[2] - start[2]), end[0] - start[0])
    inverse = Pose(position=(0., 0., 0.), yaw_rad=-yaw)
    def local(p: Primitive) -> Point:
        return transform_point((p.position_m[0] - start[0], p.position_m[1],
                                p.position_m[2] - start[2]), inverse)
    require(len({p.id for p in geometry}) == len(geometry), 'raw_geometry', 'duplicate primitive')
    require(all(abs(sin((p.yaw_rad - yaw) / 2)) < TOL for p in geometry), 'raw_geometry_yaw', 'directed +X')
    by_role = {role: tuple(p for p in geometry if p.role == role) for role in (
        'belt_deck', 'return_belt', 'pulley', 'shaft', 'idler', 'longitudinal_support', 'crosshead', 'leg', 'foot')}
    require(len(by_role['belt_deck']) == len(by_role['return_belt']) == 1, 'raw_deck_gap', 'one continuous deck/return')
    residual = 0.
    for role, y, height in (('belt_deck', top - .045, .09), ('return_belt', top - .73, .08)):
        p = by_role[role][0]
        residual = max(residual, dist(local(p), (length / 2, y, 0.)), abs(p.size_m[0] - length))
        require(residual < TOL and dist(p.size_m, (length, height, width)) < TOL,
            'raw_deck_gap', role)
    require(len(by_role['longitudinal_support']) == 2, 'raw_support', 'two continuous beams')
    for p, z in zip(sorted(by_role['longitudinal_support'], key=lambda p: local(p)[2]), (-.8, .8)):
        require(dist(local(p), (length / 2, top - .54, z)) < TOL
            and dist(p.size_m, (length - 1., .5, .18)) < TOL, 'raw_support', p.id)
    crossheads = sorted(by_role['crosshead'], key=lambda p: local(p)[0])
    count = len(support_spans) + 1
    require(bool(support_spans), 'raw_support_gap', 'support schedule')
    require(len(crossheads) == count and len(by_role['leg']) == len(by_role['foot']) == count * 2,
        'raw_ground_support', 'complete trestles')
    spans = [local(b)[0] - local(a)[0] for a, b in zip(crossheads, crossheads[1:])]
    require(abs(local(crossheads[0])[0] - .3) < TOL
        and abs(local(crossheads[-1])[0] - (length - .3)) < TOL, 'raw_support_gap', 'trestles')
    portals = tuple(s for s in support_spans if s.kind == 'portal_bridge')
    headers = tuple(p for p in geometry if p.role == 'portal_header')
    require(len(headers) == 2 * len(portals), 'raw_portal_header', 'both underslung girders')
    for a, b, support in zip(crossheads[:-1], crossheads[1:], support_spans, strict=True):
        lo, hi = local(a)[0], local(b)[0]
        require(abs(lo - support.start_station_m) < TOL and abs(hi - support.end_station_m) < TOL,
            'raw_support_gap', a.id)
        require(hi > lo and hi - lo <= support.limit_m + TOL, 'raw_support_gap', a.id)
        match support.kind:
            case 'standard':
                require(support.limit_m == 4. and not support.obstacle_ids, 'raw_support_gap', a.id)
            case 'portal_bridge':
                require(support.limit_m == 18. and bool(support.obstacle_ids), 'raw_portal_header', a.id)
                for z in (-.8, .8):
                    rows = [p for p in headers if dist(local(p), ((lo + hi) / 2, top - .94, z)) < TOL]
                    require(len(rows) == 1 and dist(rows[0].size_m, (hi - lo, .3, .18)) < TOL,
                        'raw_portal_header', a.id)
            case unreachable:
                assert_never(unreachable)
    for i, p in enumerate(crossheads):
        x = local(p)[0]
        end_frame = i in (0, len(crossheads) - 1)
        require(dist(local(p), (x, top - 1.09, 0.)) < TOL
            and dist(p.size_m, (.6 if end_frame else .3, .6, 2.2)) < TOL,
            'raw_support', p.id)
        for z in (-.8, .8):
            leg_top = top - 1.39
            for role, y, size in (('leg', (leg_top + .3) / 2, (.18, leg_top - .3, .18)), ('foot', .15, (.6, .3, .6))):
                rows = [q for q in by_role[role] if dist(local(q), (x, y, z)) < TOL]
                require(len(rows) == 1 and dist(rows[0].size_m, size) < TOL,
                    'raw_ground_support', p.id + ':' + role)
    seats = tuple(p for p in geometry if p.role == 'bearing_seat')
    require(len(seats) == 4, 'raw_shaft_support', 'four bearing seats')
    for x in (.3, length - .3):
        for z in (-.84, .84):
            rows = [p for p in seats if dist(local(p), (x, top - .65, z)) < TOL]
            require(len(rows) == 1 and dist(rows[0].size_m, (.24, .28, .14)) < TOL,
                'raw_shaft_support', 'shaft -> seat -> end crosshead')
    for role, radius, w in (('pulley', .3, width), ('shaft', .12, width + .45)):
        rows = sorted(by_role[role], key=lambda p: local(p)[0])
        require(len(rows) == 2, 'raw_pulley', role)
        for p, x in zip(rows, (.3, length - .3)):
            require(p.shape == 'cylinder' and p.axis_m == (0., 0., 1.)
                and p.radius_m == radius and p.length_m == w
                and dist(local(p), (x, top - .39, 0.)) < TOL, 'raw_pulley', p.id)
    idlers = sorted(by_role['idler'], key=lambda p: local(p)[0])
    require(len(idlers) == ceil((length - 1.4) / .9) + 1, 'raw_idler_gap', 'count')
    pitch = max(local(b)[0] - local(a)[0] for a, b in zip(idlers, idlers[1:]))
    require(pitch <= .9 + TOL and abs(local(idlers[0])[0] - .7) < TOL
        and abs(local(idlers[-1])[0] - (length - .7)) < TOL, 'raw_idler_gap', 'support pitch')
    require(all(abs(local(p)[1] - (top - .19)) < TOL and abs(local(p)[2]) < TOL
        and p.axis_m == (0., 0., 1.) and p.radius_m == .1 and p.length_m == 1.8
        for p in idlers), 'raw_idler_gap', 'contact plane/width')
    return RunProof(maximum_trestle_span_m=max(spans), maximum_idler_pitch_m=pitch,
        minimum_foot_bottom_m=min(p.position_m[1] - p.size_m[1] / 2 for p in by_role['foot']),
        deck_endpoint_residual_m=residual, deck_gap_m=0., trestle_count=count, idler_count=len(idlers),
        maximum_standard_span_m=max((s.end_station_m - s.start_station_m for s in support_spans
            if s.kind == 'standard'), default=0.),
        maximum_portal_span_m=max((s.end_station_m - s.start_station_m for s in portals), default=0.),
        portal_span_count=len(portals))


def boxes_overlap(a: Primitive, b: Footprint) -> bool:
    """Conservative cylinder bounds / exact yaw-box SAT; any positive overlap counts."""
    if abs(a.position_m[1] - b.pose.position[1]) >= (a.size_m[1] + b.size_m[1]) / 2:
        return False
    axes_a = ((cos(a.yaw_rad), -sin(a.yaw_rad)), (sin(a.yaw_rad), cos(a.yaw_rad)))
    axes_b = ((cos(b.pose.yaw_rad), -sin(b.pose.yaw_rad)), (sin(b.pose.yaw_rad), cos(b.pose.yaw_rad)))
    delta = (a.position_m[0] - b.pose.position[0], a.position_m[2] - b.pose.position[2])
    for axis in (*axes_a, *axes_b):
        dot = lambda v: v[0] * axis[0] + v[1] * axis[1]
        ra = sum(abs(dot(v)) * size / 2 for v, size in zip(axes_a, (a.size_m[0], a.size_m[2])))
        rb = sum(abs(dot(v)) * size / 2 for v, size in zip(axes_b, (b.size_m[0], b.size_m[2])))
        if abs(dot(delta)) >= ra + rb:
            return False
    return True


def check_clearance(world: FactoryWorld, runs: tuple[RawRun, ...], geometry: tuple[Primitive, ...]) -> Clearance:
    require(world.spatial is not None, 'raw_route', 'spatial')
    sweeps = profile_sweeps(world, route_spans(world))
    findings = []
    vertical_gaps = []
    for run in runs:
        parts = tuple(p for p in geometry if p.bed_id == run.id)
        envelope = plan_box(run.deck_start_m, run.deck_end_m, 2.2).model_copy(update={
            'size_m': (run.deck_length_m, run.deck_top_m, 2.2),
            'position_m': ((run.deck_start_m[0] + run.deck_end_m[0]) / 2, run.deck_top_m / 2,
                (run.deck_start_m[2] + run.deck_end_m[2]) / 2)})
        for footprint in world.footprints:
            if not boxes_overlap(envelope, footprint):
                continue
            hits = tuple(p.id for p in parts if boxes_overlap(p, footprint))
            if hits:
                findings.append(ClearanceFinding(kind='footprint_intersection', run_id=run.id,
                    reference_id=footprint.id, geometry_ids=hits,
                    detail='Positive overlap of delivered geometry with existing footprint; resolve before admission.'))
        for sweep in sweeps:
            if not plan_overlap(envelope, sweep.box):
                continue
            hits = tuple(p.id for p in parts if boxes_overlap(p, sweep.box))
            if hits:
                findings.append(ClearanceFinding(kind='profile_sweep_intersection', run_id=run.id,
                    reference_id=sweep.id, geometry_ids=hits,
                    detail='Positive overlap with actual declared profile body/load extrusion including clearance.'))
            sweep_top = sweep.box.pose.position[1] + sweep.box.size_m[1] / 2
            vertical_gaps.extend(p.position_m[1] - p.size_m[1] / 2 - sweep_top
                for p in parts if plan_overlap(p, sweep.box)
                and p.position_m[1] - p.size_m[1] / 2 >= sweep_top)
        policies = {p.segment_id: p for p in world.spatial.segment_policies}
        for segment in world.segments:
            if segment.mode == 'conveyor':
                continue
            policy = policies.get(segment.id)
            if policy is None:
                continue
            for a, b in zip(segment.points, segment.points[1:]):
                horizontal = dist((a[0], 0., a[2]), (b[0], 0., b[2]))
                if horizontal == 0:
                    continue
                corridor = Footprint(id='fp:raw-probe', owner_id='raw-probe',
                    pose=Pose(position=((a[0] + b[0]) / 2, 6., (a[2] + b[2]) / 2),
                        yaw_rad=atan2(-(b[2] - a[2]), b[0] - a[0])),
                    size_m=(horizontal, 12., policy.width_m))
                if boxes_overlap(envelope, corridor):
                    declared_top = max(a[1], b[1]) + policy.height_m
                    policy_box = corridor.model_copy(update={
                        'pose': corridor.pose.model_copy(update={'position': (
                            corridor.pose.position[0], declared_top / 2, corridor.pose.position[2])}),
                        'size_m': (horizontal, declared_top, policy.width_m)})
                    hits = tuple(p.id for p in parts if boxes_overlap(p, policy_box))
                    findings.append(ClearanceFinding(kind='corridor_crossing', run_id=run.id,
                        reference_id=segment.id, geometry_ids=hits,
                        detail=f'Conservative allocated policy box top={declared_top:g}m, width={policy.width_m:g}m; '
                            'distinct from profile body/load sweeps. Policy-allocation approval remains PENDING.'))
                    break
    footprints = sum(f.kind == 'footprint_intersection' for f in findings)
    swept = sum(f.kind == 'profile_sweep_intersection' for f in findings)
    return Clearance(checked_footprints=len(world.footprints), checked_corridors=sum(
        s.mode != 'conveyor' for s in world.segments), findings=tuple(findings),
        profile_sweeps=sweeps, actual_collision_count=footprints + swept,
        footprint_collision_count=footprints, swept_collision_count=swept,
        minimum_crossing_vertical_clearance_m=min(vertical_gaps, default=0.),
        detail='Actual straight declared-profile body/load swept OBBs include offsets, consist and clearance; '
            'policy allocation boxes are reported separately. Cylinder bounding boxes are conservative. '
            'Junction turning, native moving meshes, terrain, foundations and structural approval remain PENDING.')


def validate_design(world: FactoryWorld, runs: tuple[RawRun, ...], geometry: tuple[Primitive, ...]) -> Clearance:
    validated_geometry = tuple(Primitive.model_validate(p) for p in geometry)
    spans = route_spans(world)
    require(tuple(r.edge_id for r in runs) == EDGE_IDS and len(runs) == 3,
        'raw_segment_missing', 'three designed runs')
    require(len({p.id for p in validated_geometry}) == len(validated_geometry)
        and {p.bed_id for p in validated_geometry} == {r.id for r in runs}, 'raw_geometry', 'disjoint complete run groups')
    groups = []
    for ordinal, (run, span) in enumerate(zip(runs, spans, strict=True)):
        require((run.start_m, run.end_m) == span.points, 'raw_route_frame', run.edge_id)
        require((run.trim_start_m, run.trim_end_m) == (
            0. if ordinal == 0 else 1.5, 0. if ordinal == 2 else 1.5), 'raw_deck_gap', run.id)
        pose = Pose(position=run.start_m, yaw_rad=run.yaw_rad)
        expected_start = transform_point((run.trim_start_m, run.deck_top_m - run.start_m[1], 0.), pose)
        expected_end = transform_point((run.length_m - run.trim_end_m, run.deck_top_m - run.start_m[1], 0.), pose)
        require(dist(expected_start, run.deck_start_m) < TOL and dist(expected_end, run.deck_end_m) < TOL
            and abs(run.deck_length_m - dist(run.deck_start_m, run.deck_end_m)) < TOL,
            'raw_deck_gap', run.id)
        parts = tuple(p for p in validated_geometry if p.bed_id == run.id)
        require(tuple(p.id for p in parts) == run.geometry_ids, 'raw_geometry', run.id)
        inspect_run(parts, run.deck_start_m, run.deck_end_m, run.belt_width_m, support_spans=run.support_spans)
        boxes = tuple(Footprint(id='fp:' + p.id, owner_id='raw-design',
            pose=Pose(position=p.position_m, yaw_rad=p.yaw_rad), size_m=p.size_m) for p in parts)
        lower = tuple(min(b.pose.position[i] - (
            b.size_m[1] if i == 1 else abs(cos(b.pose.yaw_rad)) * b.size_m[i]
            + abs(sin(b.pose.yaw_rad)) * b.size_m[2 - i]) / 2 for b in boxes) for i in range(3))
        upper = tuple(max(b.pose.position[i] + (
            b.size_m[1] if i == 1 else abs(cos(b.pose.yaw_rad)) * b.size_m[i]
            + abs(sin(b.pose.yaw_rad)) * b.size_m[2 - i]) / 2 for b in boxes) for i in range(3))
        envelope = Primitive(id=run.id, bed_id=run.id, role='belt_deck', shape='box',
            position_m=tuple((a + b) / 2 for a, b in zip(lower, upper)),
            size_m=tuple(b - a for a, b in zip(lower, upper)), yaw_rad=0.)
        groups.append((parts, boxes, envelope))
    for i, (parts, _, envelope) in enumerate(groups):
        for other_parts, other_boxes, other_envelope in groups[i + 1:]:
            other_bound = Footprint(id='fp:raw-group', owner_id='raw-design',
                pose=Pose(position=other_envelope.position_m, yaw_rad=0.), size_m=other_envelope.size_m)
            if boxes_overlap(envelope, other_bound):
                require(not any(boxes_overlap(a, b) for a in parts for b in other_boxes),
                    'raw_corner_intersection', other_parts[0].bed_id)
    clearance = check_clearance(world, runs, validated_geometry)
    require(clearance.actual_collision_count == 0, 'raw_design_collision', ','.join(
        f.reference_id for f in clearance.findings if f.kind != 'corridor_crossing'))
    return clearance


def build_raw_corridor(world: FactoryWorld, root: Path, *, historical_root: Path | None = None) -> RawCorridor:
    """Return renderable source-sized geometry for exactly the true three directed runs."""
    spans = route_spans(world)
    sources = verified_sources(root, historical_root)
    source_paths = {s.path: Path(s.resolved_path) for s in sources}
    source = measure_source(source_paths[HISTORY + '/' + TRANSPORT + 'manifest.json'].read_bytes(),
        source_paths[HISTORY + '/' + TRANSPORT + 'conveyor-lod0.glb'].read_bytes())
    sweeps = profile_sweeps(world, spans)
    obstacles = (*world.footprints, *(s.box for s in sweeps))
    built = tuple(make_run(span, source, obstacles, i) for i, span in enumerate(spans))
    runs = tuple(run for run, _ in built)
    geometry = tuple(p for _, parts in built for p in parts)
    intake = build_charge_intake(world, root, arrival_m=runs[-1].deck_end_m)
    transitions = [PendingTransition(id='t7:raw:stockpile-to-belt', kind='stockpile_to_belt',
        position_m=runs[0].start_m, incoming_edge_id=None, outgoing_edge_id=runs[0].edge_id,
        reason='ORE-SOURCE work/stockpile to elevated belt loading hardware and custody are unproved.')]
    for i, (a, b) in enumerate(zip(runs, runs[1:])):
        angle = abs(atan2(sin(b.yaw_rad - a.yaw_rad), cos(b.yaw_rad - a.yaw_rad)))
        require(abs(angle - pi / 2) < TOL and a.end_m == b.start_m, 'raw_turn', a.edge_id)
        transitions.append(PendingTransition(id=f't7:raw:corner:{i}', kind='right_angle_transfer',
            position_m=a.end_m, incoming_edge_id=a.edge_id, outgoing_edge_id=b.edge_id,
            turn_angle_rad=angle, geometric_overlap_area_m2=0.,
            incoming_deck_end_m=a.deck_end_m, outgoing_deck_start_m=b.deck_start_m,
            gap_distance_m=dist(a.deck_end_m, b.deck_start_m),
            reason='Decks and end drums terminate 1.5m before/after corner without solid overlap. '
                'Actual missing transfer spans the recorded endpoints including height difference; '
                'no source-proven 90-degree chute, drop, circulation or custody.'))
    transitions.append(PendingTransition(id='t7:raw:belt-to-charge', kind='belt_to_charge',
        position_m=runs[-1].end_m, incoming_edge_id=runs[-1].edge_id, outgoing_edge_id=None,
        incoming_deck_end_m=runs[-1].deck_end_m, outgoing_deck_start_m=intake.receptor_m,
        gap_distance_m=dist(runs[-1].deck_end_m, intake.receptor_m),
        reason='Actual original CHARGE-A hopper rim is registered; final gap is BLOCKED by '
            + ', '.join(b.reference_id for b in intake.final_gap.blockers)
            + '. No feeder, ore flight, gate operation or custody admission.'))
    return RawCorridor(sources=sources, world_sha256=sha256(world.model_dump_json().encode()).hexdigest(),
        source_measurement=source, runs=runs, geometry=geometry,
        charge_intake=intake,
        transitions=tuple(transitions), clearance=validate_design(world, runs, geometry),
        design_note='NEW project design using original 18m/+X/1.4m belt as dimension reference, '
            'not scaled/tiled native machines. Route y12 is NEW deck top. Original fixed entry/support/exit '
            'pads stand 40mm above original belt; omit them from this NEW uninterrupted deck. '
            'New full-height ground trestles and beams replace the original 1.65m legs. '
            'Return is lowered relative to original spacing to fit 0.3m end drums below upper belt. '
            'Corners have explicit 1.5m trims and missing transfers. Second straight deck is raised '
            'to 14m above the actual torpedo envelope; original graph anchors remain at 12m. '
            'Portal supports sit outside actual profile sweeps and fp:raw-belt:1. Longer bridge bays '
            'have explicit 0.8m composite longitudinal girders; 18m is a NEW design span limit, '
            'not inherited structural certification from the native 18m belt.',
        limitations=('Original 40000kg per socket is a declaration, never bulk rate, aggregate capacity or certification.',
            'No material is instantiated or operational flow/circulation inferred from deck geometry.',
            'Missing corner transfers, source loading and charge delivery remain typed PENDING.',
            'Support pitch and geometric continuity are design checks, not structural/motor/foundation approval.'))
