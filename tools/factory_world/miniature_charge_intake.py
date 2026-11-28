"""Intact CHARGE-A source endpoint and refusal witnesses, never an ore feeder."""
from dataclasses import dataclass
from hashlib import sha256
from math import atan2, dist, hypot
from pathlib import Path
from struct import unpack_from
from typing import Final, Literal, Self

from pydantic import ConfigDict, model_validator

from app.operations.world_contract import FactoryWorld
from app.operations.world_geometry import inside_envelope, transform_point
from app.operations.world_types import Footprint, Number, Point, Pose, Record, require
from .miniature_caster_geometry import Glb, array, identity_vector, integer, json_object, object_value, point
from .miniature_roller_links import Bounds, NativeMesh, bounds, rotate

GLB: Final = 'public/assets/steelworks/steelmaking/CHARGE-A-lod0.glb'
MANIFEST: Final = 'public/assets/steelworks/steelmaking/manifest.json'
REGISTRY: Final = 'shared/coverage-registry.json'
PINS: Final = {
    GLB: 'bd8dcd6862d5d6efd8862eb38875e47760686a4173fc4f90996c32d153f620ad',
    MANIFEST: '0d7b7354c59ec8c32aad8d19ec1b03ba4d40a75badc0f39a53237f0ff59320d0',
    'assets/source/steelmaking/CHARGE-A.blend': '3d4417d248e53734d4c72b2e2d3aaebe3c182203b2a52bd30e1123a40238d81d',
    'assets/source/steelmaking/upstream.py': '537474577cae5788c83f07f0e761c5b50dc358e4386ff7e3fd52f4af39a494b4',
    'assets/source/steelmaking/geometry.py': '9bbf8ffe9550f3bf4c39ca1d1d6e92fd86a8296e9724c7fc3ae75eb2813b0d77',
    REGISTRY: 'dfa74e9047745b4cdef2e51ca98a728e7cd0af27bf9c6a074b2662ab2755cbef',
}
ARRIVAL_NODE: Final = 'v2:n:raw-belt:3:belt'
ROOT_POINT: Final = (54., 0., 10.)
ConnectionId = Literal['connection:slab:001', 'connection:bloom:001', 'connection:billet:001',
    'connection:hr:001', 'connection:plate:001', 'connection:wire:001', 'connection:cr:001',
    'connection:gi:001', 'connection:ga:001', 'connection:hgi:001', 'connection:eg:001',
    'connection:go:001', 'connection:ngo:001']


class SourceHash(Record):
    path: str
    sha256: str


class Equipment(Record):
    owner_id: Literal['CHARGE-A'] = 'CHARGE-A'
    asset_id: Literal['steelflow:charge:CHARGE-A'] = 'steelflow:charge:CHARGE-A'
    source_glb_path: Literal['public/assets/steelworks/steelmaking/CHARGE-A-lod0.glb'] = GLB
    source_glb_sha256: str
    position_m: Point
    yaw_rad: Number
    scale: Point = (1., 1., 1.)
    native_bounds_m: Bounds


class NominalPad(Record):
    socket_id: Literal['support', 'entry', 'work', 'exit']
    source_node_id: str
    source_local_m: Point
    position_m: Point
    declared_max_load_kg: Literal[60000] = 60000
    status: Literal['NOMINAL_ONLY'] = 'NOMINAL_ONLY'


class TriangleWitness(Record):
    source_node_id: str
    triangle_id: int
    area_m2: Number
    min_y_m: Number
    max_y_m: Number
    upward: bool


class GateState(Record):
    status: Literal['CLOSED', 'OPEN_LOCAL_COLUMN_ONLY']
    source_time_s: Number
    gate_translation_m: Point
    gate_occlusion_area_m2: Number
    landing_coverage_m2: Number
    triangles: tuple[TriangleWitness, ...]


class Opening(Record):
    id: str
    mode: str
    position_m: Point
    width_m: Number
    height_m: Number


class Blocker(Record):
    kind: Literal['ladle_clearance', 'footprint', 'hall_wall']
    reference_id: str
    position_m: Point
    detail: str
    status: Literal['BLOCKED'] = 'BLOCKED'
    required_top_m: Number | None = None
    profile_id: str | None = None
    envelope: Footprint | None = None
    existing_openings: tuple[Opening, ...] = ()


class FinalGap(Record):
    arrival_node_id: Literal['v2:n:raw-belt:3:belt'] = ARRIVAL_NODE
    arrival_m: Point
    receptor_m: Point
    horizontal_m: Number
    drop_m: Number
    status: Literal['BLOCKED'] = 'BLOCKED'
    render_line: Literal[False] = False
    blockers: tuple[Blocker, ...]
    basis: Literal['hypothetical_straight_gravity_centerline_for_refusal_only'] = 'hypothetical_straight_gravity_centerline_for_refusal_only'


class ChargeIntake(Record):
    model_config = ConfigDict(revalidate_instances='always')

    schema_version: Literal[1] = 1
    status: Literal['PENDING'] = 'PENDING'
    owner_id: Literal['CHARGE-A'] = 'CHARGE-A'
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
    source_connection_ids: tuple[ConnectionId, ...]
    sources: tuple[SourceHash, ...]
    world_sha256: str
    equipment: Equipment
    nominal_pads: tuple[NominalPad, ...]
    nominal_draft_work_m: Point
    receptor_m: Point
    rim_bounds_m: Bounds
    throat_bounds_m: Bounds
    column_patch_bounds_m: Bounds
    states: tuple[GateState, GateState]
    final_gap: FinalGap
    limitations: tuple[str, ...]

    @model_validator(mode='after')
    def source_registration(self) -> Self:
        require(self.equipment.position_m == ROOT_POINT and self.equipment.yaw_rad == 0.
            and self.equipment.scale == (1., 1., 1.) and self.equipment.source_glb_sha256 == PINS[GLB],
            'charge_source_registration', 'original CHARGE-A')
        require(len(self.source_connection_ids) == len(set(self.source_connection_ids)) == 13,
            'charge_source_connections', 'thirteen references')
        require(tuple(p.socket_id for p in self.nominal_pads) == ('support', 'entry', 'work', 'exit')
            and all(p.source_node_id == p.socket_id + '_contact' for p in self.nominal_pads),
            'charge_slot', 'nominal original pads')
        pose = Pose(position=ROOT_POINT, yaw_rad=0.)
        require(all(dist(p.position_m, transform_point(p.source_local_m, pose)) < 1e-10 for p in self.nominal_pads),
            'charge_slot', 'source-local to owner registration')
        center = tuple((a + b) / 2 for a, b in zip(self.rim_bounds_m.min, self.rim_bounds_m.max))
        require(dist(center, self.receptor_m) < 1e-10 and self.final_gap.receptor_m == self.receptor_m,
            'charge_receptor', 'rim center')
        require(dist(self.receptor_m, (53.44999998807907, 3.799999952316284, 10.00000011920929)) < 1e-8
            and self.nominal_draft_work_m == (54., 2., 10.), 'charge_receptor', 'pinned original vs nominal draft')
        require(self.states[0].status == 'CLOSED' and self.states[0].source_time_s == 0.
            and abs(self.states[0].gate_occlusion_area_m2 - .01) < 1e-10
            and self.states[1].status == 'OPEN_LOCAL_COLUMN_ONLY' and self.states[1].source_time_s == 1.5
            and self.states[1].gate_occlusion_area_m2 == 0., 'charge_gate_witness', 'source timing')
        require(self.final_gap.arrival_m == (54., 12., -100.), 'charge_arrival', ARRIVAL_NODE)
        require(abs(self.final_gap.horizontal_m - hypot(self.receptor_m[0] - 54., self.receptor_m[2] + 100.)) < 1e-9
            and abs(self.final_gap.drop_m - (12. - self.receptor_m[1])) < 1e-9,
            'charge_arrival', 'measured gap')
        return self


@dataclass(frozen=True, slots=True)
class ChargeSource:
    meshes: tuple[NativeMesh, ...]
    pads: tuple[NominalPad, ...]
    times_s: tuple[float, ...]
    translations_m: tuple[Point, ...]
    rest_m: Point


def verified_sources(root: Path) -> tuple[SourceHash, ...]:
    require(root.is_absolute() and root.is_dir(), 'charge_source_root', str(root))
    result = []
    for relative, expected in PINS.items():
        path = root / relative
        require(path.is_file() and not path.is_symlink(), 'charge_source_file', relative)
        require(sha256(path.read_bytes()).hexdigest() == expected, 'charge_source_hash', relative)
        result.append(SourceHash(path=relative, sha256=expected))
    own = 'tools/factory_world/miniature_charge_intake.py'
    result.append(SourceHash(path=own, sha256=sha256((root / own).read_bytes()).hexdigest()))
    return tuple(result)


def measure_source(manifest_raw: bytes, glb_raw: bytes) -> ChargeSource:
    assets = [object_value(v) for v in array(json_object(manifest_raw).get('assets'))
        if object_value(v).get('id') == 'steelflow:charge:CHARGE-A']
    require(len(assets) == 1, 'charge_source_identity', 'CHARGE-A')
    asset = assets[0]
    require(asset.get('variant') == 'variant:charge:CHARGE-A'
        and asset.get('placement_ids') == ['equipment:CHARGE-A']
        and asset.get('coordinate_system') == {'length': 'm', 'up': '+Y', 'forward': '+X', 'handedness': 'right', 'angle': 'rad'},
        'charge_source_identity', 'variant/placement/metres')
    glb = Glb.read(glb_raw)
    nodes = [object_value(v) for v in array(glb.document.get('nodes'))]
    scene = object_value(array(glb.document.get('scenes'))[integer(glb.document.get('scene'))])
    roots = array(scene.get('nodes'))
    require(len(roots) == 1, 'charge_source_transform', 'single root')
    chains: dict[str, tuple[int, ...]] = {}
    active: set[int] = set()

    def visit(index: int, chain: tuple[int, ...]) -> None:
        require(index < len(nodes) and index not in active, 'charge_source_hierarchy', str(index))
        row = nodes[index]
        name = str(row.get('name'))
        require(name not in chains and 'matrix' not in row
            and identity_vector(row.get('scale', [1, 1, 1]), (1., 1., 1.)), 'charge_source_transform', name)
        if not chain:
            require(name == 'root' and identity_vector(row.get('translation', [0, 0, 0]), (0., 0., 0.))
                and identity_vector(row.get('rotation', [0, 0, 0, 1]), (0., 0., 0., 1.)), 'charge_source_transform', name)
        active.add(index)
        chains[name] = (*chain, index)
        for child in array(row.get('children', [])):
            visit(integer(child), (*chain, index))

    visit(integer(roots[0]), ())
    require(len(active) == len(nodes), 'charge_source_hierarchy', 'all active')

    def placed(value: Point, name: str) -> Point:
        for index in reversed(chains[name]):
            row = nodes[index]
            value = rotate(value, array(row.get('rotation', [0, 0, 0, 1])))
            offset = point(row.get('translation', [0, 0, 0]))
            value = tuple(a + b for a, b in zip(value, offset))
        return value

    meshes = []
    mesh_rows = array(glb.document.get('meshes'))
    for name, chain in chains.items():
        row = nodes[chain[-1]]
        if 'mesh' not in row:
            continue
        vertices, triangles = [], []
        for value in array(object_value(mesh_rows[integer(row['mesh'])]).get('primitives')):
            primitive = object_value(value)
            require(primitive.get('mode', 4) == 4, 'charge_source_mesh', name)
            positions = tuple(placed(tuple(float(v) for v in p), name) for p in glb.accessor(
                integer(object_value(primitive.get('attributes')).get('POSITION')), True))
            indices = tuple(int(v[0]) for v in glb.accessor(integer(primitive.get('indices')), False))
            require(len(indices) % 3 == 0 and all(i < len(positions) for i in indices), 'charge_source_mesh', name)
            base = len(vertices)
            triangles.extend(tuple(base + v for v in indices[i:i + 3]) for i in range(0, len(indices), 3))
            vertices.extend(positions)
        meshes.append(NativeMesh(name, tuple(vertices), tuple(triangles), bounds(tuple(vertices))))
    pads = []
    pose = Pose(position=ROOT_POINT, yaw_rad=0.)
    for role in ('support', 'entry', 'work', 'exit'):
        sockets = [object_value(s) for s in array(asset.get('sockets')) if object_value(s).get('id') == role]
        require(len(sockets) == 1, 'charge_source_socket', role)
        socket = sockets[0]
        name = role + '_contact'
        require(socket.get('node_id') == name and socket.get('role') == role
            and socket.get('forms') == ['ORE'] and socket.get('max_load_kg') == 60000,
            'charge_source_socket', role)
        local = placed(point(object_value(socket.get('transform')).get('position_m')), name)
        pads.append(NominalPad(socket_id=role, source_node_id=name, source_local_m=local,
            position_m=transform_point(local, pose)))
    animation, = [object_value(a) for a in array(glb.document.get('animations'))]
    channel, = [object_value(c) for c in array(animation.get('channels'))]
    target = object_value(channel.get('target'))
    require(nodes[integer(target.get('node'))].get('name') == 'charge_feed'
        and target.get('path') == 'translation', 'charge_source_animation', 'charge_feed')
    sampler = object_value(array(animation.get('samplers'))[integer(channel.get('sampler'))])
    require(sampler.get('interpolation') == 'LINEAR', 'charge_source_animation', 'linear keys')
    accessor = object_value(array(glb.document.get('accessors'))[integer(sampler.get('input'))])
    view = object_value(array(glb.document.get('bufferViews'))[integer(accessor.get('bufferView'))])
    require(accessor.get('componentType') == 5126 and accessor.get('type') == 'SCALAR'
        and view.get('buffer') == 0, 'charge_source_animation', 'time accessor')
    base = integer(view.get('byteOffset', 0)) + integer(accessor.get('byteOffset', 0))
    count, stride = integer(accessor.get('count')), integer(view.get('byteStride', 4))
    require(count > 0 and base + (count - 1) * stride + 4 <= len(glb.binary), 'charge_source_animation', 'bounds')
    times = tuple(unpack_from('<f', glb.binary, base + i * stride)[0] for i in range(count))
    translations = tuple(tuple(float(v) for v in p) for p in glb.accessor(integer(sampler.get('output')), True))
    require(len(times) == len(translations) == 73 and times[0] == 0., 'charge_source_animation', 'original samples')
    rest = point(nodes[chains['charge_feed'][-1]].get('translation'))
    return ChargeSource(tuple(meshes), tuple(pads), times, translations, rest)


def clipped(poly: tuple[Point, ...]) -> tuple[Point, ...]:
    for axis, edge, sign in ((0, -.1, 1), (0, 0., -1), (2, .06, 1), (2, .16, -1)):
        if not poly:
            return ()
        result = []
        previous = poly[-1]
        pv = sign * (previous[axis] - edge)
        for current in poly:
            cv = sign * (current[axis] - edge)
            if (cv >= 0) != (pv >= 0):
                fraction = pv / (pv - cv)
                result.append(tuple(a + fraction * (b - a) for a, b in zip(previous, current)))
            if cv >= 0:
                result.append(current)
            previous, pv = current, cv
        poly = tuple(result)
    return poly


def gate_state(source: ChargeSource, index: int) -> GateState:
    delta = tuple(a - b for a, b in zip(source.translations_m[index], source.rest_m))
    witnesses = []
    for mesh in source.meshes:
        for i, triangle in enumerate(mesh.triangles):
            vertices = tuple(mesh.vertices[v] for v in triangle)
            if mesh.name == 'metering_slide':
                vertices = tuple(tuple(a + b for a, b in zip(v, delta)) for v in vertices)
            poly = clipped(vertices)
            if not poly or max(p[1] for p in poly) < 1.49 or min(p[1] for p in poly) > 3.81:
                continue
            area = abs(sum(a[0] * b[2] - b[0] * a[2] for a, b in zip(poly, (*poly[1:], poly[0])))) / 2
            if area == 0:
                continue
            a, b, c = vertices
            normal = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
            witnesses.append(TriangleWitness(source_node_id=mesh.name, triangle_id=i, area_m2=area,
                min_y_m=min(p[1] for p in poly), max_y_m=max(p[1] for p in poly), upward=normal > 0))
    gate = sum(w.area_m2 for w in witnesses if w.source_node_id == 'metering_slide' and w.upward)
    landing = sum(w.area_m2 for w in witnesses if w.source_node_id == 'feed_chute' and w.upward)
    require(abs(landing - .01) < 1e-10, 'charge_landing', 'actual upward feed_chute patch')
    return GateState(status='CLOSED' if index == 0 else 'OPEN_LOCAL_COLUMN_ONLY', source_time_s=source.times_s[index],
        gate_translation_m=source.translations_m[index], gate_occlusion_area_m2=gate,
        landing_coverage_m2=landing, triangles=tuple(witnesses))


def line_box(start: Point, end: Point, box: Footprint) -> tuple[float, float] | None:
    inverse = Pose(position=(0., 0., 0.), yaw_rad=-box.pose.yaw_rad)
    a, b = (transform_point(tuple(p[i] - box.pose.position[i] for i in range(3)), inverse) for p in (start, end))
    lo, hi = 0., 1.
    for i in range(3):
        half, delta = box.size_m[i] / 2, b[i] - a[i]
        if delta == 0:
            if abs(a[i]) >= half:
                return None
            continue
        enter, leave = sorted(((-half - a[i]) / delta, (half - a[i]) / delta))
        lo, hi = max(lo, enter), min(hi, leave)
        if hi <= lo:
            return None
    return lo, hi


def final_blockers(world: FactoryWorld, start: Point, end: Point) -> tuple[Blocker, ...]:
    require(world.spatial is not None, 'charge_spatial', 'actual source world')
    nodes = {n.id: n.position for n in world.nodes}
    footprints = {f.id: f for f in world.footprints}
    hall_ids = {h.footprint_id for h in world.spatial.halls}
    result = []
    at = lambda t: tuple(a + t * (b - a) for a, b in zip(start, end))
    for box in world.footprints:
        if box.id in hall_ids or box.owner_id == 'CHARGE-A':
            continue
        interval = line_box(start, end, box)
        if interval is not None:
            result.append(Blocker(kind='footprint', reference_id=box.id, position_m=at(sum(interval) / 2), envelope=box,
                detail='Hypothetical centerline penetrates an existing source-world footprint; no feeder is designed.'))
    policies = {p.segment_id: p for p in world.spatial.segment_policies}
    profiles = {p.id: p for p in world.spatial.profiles}
    for segment in world.segments:
        if segment.mode != 'ladle':
            continue
        for profile_id in policies[segment.id].profile_ids:
            profile = profiles[profile_id]
            for a, b in zip(segment.points, segment.points[1:]):
                pose = Pose(position=tuple((a[i] + b[i]) / 2 for i in range(3)),
                    yaw_rad=atan2(-(b[2] - a[2]), b[0] - a[0]))
                for label, size, offset in (
                    ('body', (max(profile.size_m[0], profile.consist_length_m), *profile.size_m[1:]), profile.body_offset_m),
                    ('load', profile.load_size_m, profile.load_offset_m)):
                    center = transform_point((offset[0], offset[1] + profile.clearance_m / 2, offset[2]), pose)
                    box = Footprint(id='fp:charge:ladle-envelope', owner_id='charge-probe', pose=Pose(position=center, yaw_rad=pose.yaw_rad),
                        size_m=(dist(a, b) + size[0] + 2 * profile.clearance_m,
                            size[1] + profile.clearance_m, size[2] + 2 * profile.clearance_m))
                    interval = line_box(start, end, box)
                    if interval is not None:
                        t = (center[2] - start[2]) / (end[2] - start[2])
                        witness = at(t if interval[0] <= t <= interval[1] else sum(interval) / 2)
                        result.append(Blocker(kind='ladle_clearance', reference_id=segment.id + ':' + label,
                            position_m=witness, profile_id=profile_id, required_top_m=center[1] + box.size_m[1] / 2,
                            envelope=box, detail='Actual source profile body/load swept box including clearance intersects the refusal-only hypothesis.'))
    for hall in world.spatial.halls:
        box = footprints[hall.footprint_id]
        interval = line_box(start, end, box)
        if interval is None or not inside_envelope(end, box.pose, box.size_m):
            continue
        witness = at(interval[0])
        openings = tuple(Opening(id=o.id, mode=o.mode, position_m=nodes[o.node_id], width_m=o.width_m, height_m=o.height_m)
            for o in world.spatial.openings if o.hall_id == hall.id)
        require(all(dist(o.position_m, witness) > o.width_m / 2 for o in openings),
            'charge_hall_opening', 'hypothesis no longer matches audited wall blocker')
        result.append(Blocker(kind='hall_wall', reference_id=hall.id, position_m=witness, envelope=box,
            existing_openings=openings, detail='Entry crosses the receiving hall boundary away from every existing source opening. '
                'The enclosing hall volume is not treated as a solid interior; this is its boundary crossing.'))
    return tuple(result)


def build_charge_intake(world: FactoryWorld, root: Path, *, arrival_m: Point | None = None) -> ChargeIntake:
    require((world.units, world.up_axis, world.forward_axis, world.yaw_unit) == ('m', 'Y', '+X', 'rad'), 'charge_units', 'world')
    sources = verified_sources(root)
    owners = [o for o in world.owners if o.id == 'CHARGE-A']
    require(len(owners) == 1 and owners[0].pose.position == ROOT_POINT and owners[0].pose.yaw_rad == 0.,
        'charge_owner', 'exact draft placement')
    ports = [p for p in world.ports if p.id == 'v2:p:CHARGE-A:work']
    require(len(ports) == 1 and ports[0].owner_id == 'CHARGE-A' and ports[0].socket_id == 'work'
        and ports[0].node_id == 'v2:n:CHARGE-A:work', 'charge_slot', 'original nominal work port')
    work_slots = [s for s in owners[0].sockets if s.id == 'work']
    require(len(work_slots) == 1 and work_slots[0].pose.position == (0., 2., 0.)
        and work_slots[0].pose.yaw_rad == 0., 'charge_slot', 'actual draft owner work socket')
    nodes = {n.id: n.position for n in world.nodes}
    require(nodes.get(ARRIVAL_NODE) == (54., 12., -100.) and (arrival_m is None or arrival_m == nodes[ARRIVAL_NODE]),
        'charge_arrival', 'actual final conveyor node')
    require(nodes.get(ports[0].node_id) == (54., 2., 10.), 'charge_slot', 'generic draft work is distinct')
    final = [s for s in world.segments if s.id == 'miniature:conveyor:2:out']
    arrival_ports = [p for p in world.ports if p.id == 'v2:p:raw-belt:3:belt']
    require(len(arrival_ports) == 1 and arrival_ports[0].owner_id == 'raw-belt:3'
        and arrival_ports[0].socket_id == 'belt' and arrival_ports[0].node_id == ARRIVAL_NODE
        and 'conveyor' in arrival_ports[0].modes, 'charge_arrival', 'actual belt dock')
    require(len(final) == 1 and final[0].mode == 'conveyor' and final[0].to_node_id == ARRIVAL_NODE
        and final[0].points[-1] == nodes[ARRIVAL_NODE],
        'charge_arrival', 'directed final edge')
    source = measure_source((root / MANIFEST).read_bytes(), (root / GLB).read_bytes())
    meshes = {m.name: m for m in source.meshes}
    walls = tuple(v for name in ('hopper_side_-1', 'hopper_side_1', 'hopper_end_-1', 'hopper_end_1') for v in meshes[name].vertices)
    pose = owners[0].pose
    rim = bounds(tuple(transform_point(v, pose) for v in walls if v[1] > 3.))
    throat = bounds(tuple(transform_point(v, pose) for v in walls if v[1] < 3.))
    receptor = tuple((a + b) / 2 for a, b in zip(rim.min, rim.max))
    open_index = min(range(len(source.times_s)), key=lambda i: source.translations_m[i][2])
    states = (gate_state(source, 0), gate_state(source, open_index))
    require(states[0].source_time_s == 0. and abs(states[0].gate_occlusion_area_m2 - .01) < 1e-10
        and states[1].source_time_s == 1.5 and states[1].gate_occlusion_area_m2 == 0.
        and abs(dist(source.translations_m[open_index], source.translations_m[0]) - 1.12) < 1e-6,
        'charge_gate_witness', 'actual closed/open original animation')
    inventory = object_value(json_object((root / REGISTRY).read_bytes()).get('observed_inventory'))
    identities = tuple(str(object_value(c)['id']) for c in array(inventory.get('compiled_connections'))
        if object_value(c).get('from_equipment_id') == 'ORE-SOURCE' and object_value(c).get('to_equipment_id') == 'CHARGE-A')
    arrival = nodes[ARRIVAL_NODE]
    blockers = final_blockers(world, arrival, receptor)
    require({'ladle_clearance', 'footprint', 'hall_wall'} <= {b.kind for b in blockers},
        'charge_blocker_premise', 'audited refusal cannot silently disappear')
    require(sources == verified_sources(root), 'charge_source_changed', 'inputs changed during source measurement')
    return ChargeIntake(source_connection_ids=identities, sources=sources,
        world_sha256=sha256(world.model_dump_json().encode()).hexdigest(),
        equipment=Equipment(source_glb_sha256=PINS[GLB], position_m=ROOT_POINT, yaw_rad=0.,
            native_bounds_m=bounds(tuple(v for m in source.meshes if not m.name.startswith('axis_') for v in m.vertices))),
        nominal_pads=source.pads, nominal_draft_work_m=nodes[ports[0].node_id], receptor_m=receptor,
        rim_bounds_m=rim, throat_bounds_m=throat,
        column_patch_bounds_m=Bounds(min=(53.9, 1.49, 10.06), max=(54., receptor[1], 10.16)), states=states,
        final_gap=FinalGap(arrival_m=arrival, receptor_m=receptor,
            horizontal_m=hypot(arrival[0] - receptor[0], arrival[2] - receptor[2]),
            drop_m=arrival[1] - receptor[1], blockers=blockers),
        limitations=('Only a 0.10x0.10m local geometric column is measured, not a parcel or loose-ore transport proof.',
            'Original nominal socket declarations are not admissible loads on a point or hopper flow capacity.',
            'Original gate is closed at t0; its sampled 1.5s opening proves local clearance only.',
            'Final110m transport, wall passage, receiving custody and granular flow remain unadmitted; no feeder is drawn.'))
