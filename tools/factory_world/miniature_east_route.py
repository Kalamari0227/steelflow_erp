"""Source-bound EAST partial voyage; geometry never admits transport or custody."""
import json
from hashlib import sha256
from itertools import product
from math import atan2, cos, dist, hypot, sin
from pathlib import Path
from typing import Final, Literal

from app.operations.world_clearance import segment_box
from app.operations.world_contract import FactoryWorld
from app.operations.world_geometry import transform_point
from app.operations.world_trajectory import Line
from app.operations.world_types import Point, Pose, Record, require
from tools.qa.coverage import parse_registry
from .miniature_caster_geometry import Glb, array, integer, json_object, object_value, point
from .miniature_raw_corridor import HISTORY, SourceHash

TRANSPORT: Final = 'public/assets/steelworks/transport/'
MANIFEST_PIN: Final = '4e2446f73a8b44430adf2c47b0b672ad719709378e34d91ccd67b45b0dee80f0'
PINS: Final = {
    'ship-existing': ('8677bbcc5b73bd11a61e06795b0120431d545c4b065bbd3d404af21d62c01726',
        '186a7272a7456789231ba46e4d52e33b3995f1a8775af0fac93fa34c9f63213a'),
    'ship-product': ('54f59180921a957097583d5142814e244e3c55ab356c831535c530eba4a71b4c',
        'e115562278f704bde28ef0ad4acf9c553bb5cc52090786ae3c23d4b95852ce28'),
}
SEA: Final = tuple(f'miniature:sea:product:{i}:out' for i in range(4))
ROAD: Final = ('road:shared:314:out', 'road:shared:33:out', 'road:shared:34:out', 'road:shared:55:back')
HOME: Final = 'v2:p:SHIP:hold'
UNLOAD: Final = 'v2:p:miniature:destination:sea-product:unload'
ROAD_START: Final = 'v2:p:miniature:destination:sea-product:road'
CUSTOMER: Final = 'v2:p:CUSTOMER:dock'


class VesselSource(Record):
    asset_id: str
    variant_id: str
    placement_ids: tuple[str, ...]
    glb_source: SourceHash
    native_source: SourceHash
    bounds_min_m: Point
    bounds_max_m: Point
    hold_local_m: Point
    socket_declared_max_load_kg: int
    socket_forms: tuple[str, ...]
    delivery: Literal['private_local_source_envelope'] = 'private_local_source_envelope'
    designation: Literal['source_measured_geometry_only'] = 'source_measured_geometry_only'
    bounds_basis: Literal['indexed_functional_meshes_neutral_pose'] = 'indexed_functional_meshes_neutral_pose'
    excluded_marker_node_ids: tuple[str, ...] = ('axis_origin','axis_front','axis_side','axis_up')


class HullFrame(Record):
    reference_position_m: Point
    root_pose: Pose
    true_hold_position_m: Point
    hold_reference_gap_m: float


class FootprintRisk(Record):
    footprint_id: str
    owner_id: str
    classification: Literal['own_registered_berth', 'parking_registration_pending', 'foreign_obstacle']
    status: Literal['PENDING'] = 'PENDING'


class EdgeTrace(Record):
    id: str
    from_node_id: str
    to_node_id: str
    points_m: tuple[Point, ...]
    length_m: float
    berth_ids: tuple[str, ...]
    conflict_zone_ids: tuple[str, ...]
    footprint_risk_ids: tuple[str, ...]
    footprint_risks: tuple[FootprintRisk, ...] = ()
    hull_frames: tuple[HullFrame, ...] = ()


class EastLeg(Record):
    id: str
    mode: Literal['sea', 'road']
    cargo: Literal['material', 'empty_vehicle']
    profile_id: str
    from_port_id: str
    to_port_id: str
    node_ids: tuple[str, ...]
    edge_ids: tuple[str, ...]
    edges: tuple[EdgeTrace, ...]
    length_m: float
    status: Literal['geometry_only'] = 'geometry_only'


class Handoff(Record):
    id: str
    from_position_m: Point
    to_position_m: Point
    horizontal_gap_m: float
    elevation_delta_m: float
    reason: str
    status: Literal['PENDING'] = 'PENDING'


class SemanticReference(Record):
    product_id: str
    source_connection_id: str
    source_path_id: str
    leg_ids: tuple[str, ...] = ('t7:east:sea:loaded', 't7:east:road:loaded')
    status: Literal['gap'] = 'gap'


class BerthConstraint(Record):
    id: str
    usable_length_m: float
    declared_depth_m: float
    segment_ids: tuple[str, ...]
    port_ids: tuple[str, ...]
    reservation_scope: Literal['all_referenced_segments'] = 'all_referenced_segments'
    status: Literal['PENDING'] = 'PENDING'


class EastRoute(Record):
    schema_version: Literal[1] = 1
    revision: Literal['task7-source-east-v1'] = 'task7-source-east-v1'
    status: Literal['draft_unadmitted'] = 'draft_unadmitted'
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    load_admission: Literal['PENDING'] = 'PENDING'
    world_publications: Literal[0] = 0
    world_sha256: str
    sources: tuple[SourceHash, ...]
    vessels: tuple[VesselSource, ...]
    actual_asset_id: Literal['steelflow:transport:ship-existing'] = 'steelflow:transport:ship-existing'
    legs: tuple[EastLeg, ...]
    handoffs: tuple[Handoff, ...]
    process_references: tuple[SemanticReference, ...]
    berth_constraints: tuple[BerthConstraint, ...]
    limitations: tuple[str, ...]


def measure_vessel(asset_raw: bytes, glb_raw: bytes) -> tuple[Point, Point, Point]:
    """Measure indexed triangles in their actual GLB hierarchy, including quaternions."""
    asset, glb = json_object(asset_raw), Glb.read(glb_raw)
    nodes, meshes = array(glb.document.get('nodes')), array(glb.document.get('meshes'))
    parents = {integer(c): i for i, v in enumerate(nodes) for c in array(object_value(v).get('children', []))}
    def transformed(index: int, value: Point) -> Point:
        node = object_value(nodes[index])
        require('matrix' not in node and 'skin' not in node, 'east_source_transform', str(index))
        scale, offset = point(node.get('scale', [1, 1, 1])), point(node.get('translation', [0, 0, 0]))
        q = array(node.get('rotation', [0, 0, 0, 1]))
        require(len(q) == 4 and all(type(v) in (int, float) for v in q), 'east_source_quaternion', str(index))
        x, y, z, w = (float(v) for v in q)
        require(abs(x*x + y*y + z*z + w*w - 1) < 1e-5, 'east_source_quaternion', str(index))
        a, b, c = (value[i] * scale[i] for i in range(3))
        u, v, t = 2*(y*c-z*b), 2*(z*a-x*c), 2*(x*b-y*a)
        rotated = (a+w*u+y*t-z*v+offset[0], b+w*v+z*u-x*t+offset[1], c+w*t+x*v-y*u+offset[2])
        return transformed(parents[index], rotated) if index in parents else rotated
    vertices: list[Point] = []
    for i, raw in enumerate(nodes):
        node = object_value(raw)
        if 'mesh' in node and node.get('name') not in ('axis_origin','axis_front','axis_side','axis_up'):
            for raw_primitive in array(object_value(meshes[integer(node['mesh'])]).get('primitives')):
                primitive = object_value(raw_primitive)
                positions = glb.accessor(integer(object_value(primitive.get('attributes')).get('POSITION')), True)
                indices = glb.accessor(integer(primitive.get('indices')), False)
                vertices.extend(transformed(i, tuple(float(v) for v in positions[int(row[0])])) for row in indices)
    floors = [i for i, node in enumerate(nodes) if object_value(node).get('name') == 'cargo_floor']
    sockets = [object_value(v) for v in array(asset.get('sockets')) if object_value(v).get('id') == 'support']
    require(bool(vertices) and len(floors) == len(sockets) == 1, 'east_source_hold', 'cargo_floor/support')
    hold = transformed(floors[0], point(object_value(sockets[0].get('transform')).get('position_m')))
    return tuple(min(v[i] for v in vertices) for i in range(3)), tuple(max(v[i] for v in vertices) for i in range(3)), hold


def hull_frame(reference: Point, yaw: float, vessel: VesselSource) -> HullFrame:
    pose = Pose(position=(reference[0], 0., reference[2]), yaw_rad=yaw)
    hold = transform_point(vessel.hold_local_m, pose)
    return HullFrame(reference_position_m=reference, root_pose=pose, true_hold_position_m=hold,
        hold_reference_gap_m=dist(reference, hold))


def trace_leg(world: FactoryWorld, request: EastLeg, vessel: VesselSource) -> EastLeg:
    require(world.spatial is not None, 'east_spatial', request.id)
    segments, nodes = {s.id: s for s in world.segments}, {n.id: n for n in world.nodes}
    ports, policies = {p.id: p for p in world.ports}, {p.segment_id: p for p in world.spatial.segment_policies}
    require(all(s in segments for s in request.edge_ids), 'east_segment_missing', request.id)
    spans, traces = tuple(segments[s] for s in request.edge_ids), []
    require(bool(spans), 'east_route_empty', request.id)
    for span in spans:
        require(span.mode == request.mode and request.profile_id in policies[span.id].profile_ids,
            'east_mode_profile', span.id)
        require(span.points[0] == nodes[span.from_node_id].position and span.points[-1] == nodes[span.to_node_id].position,
            'east_edge_contact', span.id)
        frames, risks = (), ()
        if request.mode == 'sea':
            require(len(span.points) == 2 and span.points[0][1] == span.points[1][1] == 15., 'east_sea_line', span.id)
            a, b = span.points
            yaw = atan2(-(b[2]-a[2]), b[0]-a[0])
            frames = tuple(hull_frame(p, yaw, vessel) for p in span.points)
            corners = [transform_point(p, f.root_pose) for f in frames for p in product(*zip(vessel.bounds_min_m, vessel.bounds_max_m))]
            lo, hi = (tuple(fn(p[i] for p in corners) for i in range(3)) for fn in (min, max))
            centre, half = tuple((a+b)/2 for a,b in zip(lo,hi)), tuple((b-a)/2 for a,b in zip(lo,hi))
            risks = tuple(f.id for f in world.footprints if segment_box(Line(centre, centre), f,
                (abs(cos(f.pose.yaw_rad))*half[0]+abs(sin(f.pose.yaw_rad))*half[2],half[1],
                 abs(sin(f.pose.yaw_rad))*half[0]+abs(cos(f.pose.yaw_rad))*half[2])))
        risk_rows = tuple(FootprintRisk(footprint_id=f.id, owner_id=f.owner_id,
            classification='own_registered_berth' if f.owner_id == 'SHIP' else
                'parking_registration_pending' if f.owner_id in ('bay:ship:03','bay:ship:04') else 'foreign_obstacle')
            for f in world.footprints if f.id in risks)
        traces.append(EdgeTrace(id=span.id, from_node_id=span.from_node_id, to_node_id=span.to_node_id,
            points_m=span.points, length_m=sum(dist(a,b) for a,b in zip(span.points,span.points[1:])),
            berth_ids=policies[span.id].berth_ids, conflict_zone_ids=span.conflict_zone_ids,
            footprint_risk_ids=risks, footprint_risks=risk_rows, hull_frames=frames))
    require(all(a.to_node_id == b.from_node_id for a,b in zip(spans,spans[1:])), 'east_route_gap', request.id)
    require(spans[0].from_node_id == ports[request.from_port_id].node_id
        and spans[-1].to_node_id == ports[request.to_port_id].node_id, 'east_route_endpoint', request.id)
    return request.model_copy(update={'edges': tuple(traces), 'node_ids': (spans[0].from_node_id, *(s.to_node_id for s in spans)),
        'length_m': sum(t.length_m for t in traces)})


def build_east_route(world: FactoryWorld, root: Path) -> EastRoute:
    require((world.units,world.up_axis,world.forward_axis,world.yaw_unit) == ('m','Y','+X','rad'), 'east_units', 'world')
    candidates = [p / HISTORY for p in (root,*root.parents) if (p / HISTORY / 'assets/source/transport/ship-existing.blend').is_file()]
    require(bool(candidates), 'east_source_missing', HISTORY)
    history, sources, vessels = candidates[0], [], []
    def source(relative: str, expected: str) -> SourceHash:
        path = history / relative
        require(path.is_file() and not path.is_symlink(), 'east_source_file', str(path))
        digest = sha256(path.read_bytes()).hexdigest()
        require(digest == expected, 'east_source_hash', str(path))
        proof = SourceHash(path=HISTORY+'/'+relative, resolved_path=str(path), sha256=digest)
        sources.append(proof)
        return proof
    manifest = json_object(Path(source(TRANSPORT+'manifest.json', MANIFEST_PIN).resolved_path).read_bytes())
    for name, (native_pin, glb_pin) in PINS.items():
        native, glb = source('assets/source/transport/'+name+'.blend', native_pin), source(TRANSPORT+name+'-lod0.glb', glb_pin)
        asset = next(object_value(a) for a in array(manifest.get('assets')) if object_value(a).get('id') == 'steelflow:transport:'+name)
        require(asset.get('coordinate_system') == {'length':'m','up':'+Y','forward':'+X','handedness':'right','angle':'rad'}, 'east_source_units', name)
        lo, hi, hold = measure_vessel(json.dumps(asset).encode(), Path(glb.resolved_path).read_bytes())
        socket = next(object_value(s) for s in array(asset.get('sockets')) if object_value(s).get('id') == 'support')
        vessels.append(VesselSource(asset_id=str(asset['id']), variant_id=str(asset['variant']),
            placement_ids=tuple(str(p) for p in array(asset.get('placement_ids'))), glb_source=glb, native_source=native,
            bounds_min_m=lo, bounds_max_m=hi, hold_local_m=hold,
            socket_declared_max_load_kg=integer(socket.get('max_load_kg')), socket_forms=tuple(str(f) for f in array(socket.get('forms')))))
    require(vessels[0].placement_ids == ('equipment:SHIP',), 'east_source_binding', 'SHIP')
    legs = []
    for mode, profile, ids, start, end in (('sea','ship',SEA,HOME,UNLOAD), ('road','truck',ROAD,ROAD_START,CUSTOMER)):
        for cargo, edges, a, b in (('material',ids,start,end), ('empty_vehicle',tuple(s.rsplit(':',1)[0]+(':back' if s.endswith(':out') else ':out') for s in reversed(ids)),end,start)):
            request = EastLeg(id='t7:east:'+mode+(':'+('loaded' if cargo == 'material' else 'empty_return')),
                mode=mode, cargo=cargo, profile_id=profile, from_port_id=a, to_port_id=b, edge_ids=edges, node_ids=(), edges=(), length_m=0.)
            legs.append(trace_leg(world,request,vessels[0]))
    require(legs[0].edges[0].hull_frames[0].root_pose == next(o.pose for o in world.owners if o.id == 'SHIP'),
        'east_home_registration', 'source root must start at actual SHIP berth')
    points = {p.id: next(n.position for n in world.nodes if n.id == p.node_id) for p in world.ports}
    handoffs = []
    for identity, a, b, reason in (('destination',points[UNLOAD],points[ROAD_START],'Sea unload to road has no qualified handling/custody operation.'),
            ('home-hold',points[HOME],legs[0].edges[0].hull_frames[0].true_hold_position_m,'Actual source hold and home reference have distinct contact positions.'),
            ('destination-hold',legs[0].edges[-1].hull_frames[-1].true_hold_position_m,points[UNLOAD],'Actual source hold and destination unload reference have distinct contact positions.'),
            ('customer',points[CUSTOMER],points['v2:p:CUSTOMER:work'],'Road dock to customer work/acceptance remains unqualified.')):
        handoffs.append(Handoff(id='t7:east:handoff:'+identity, from_position_m=a,to_position_m=b,
            horizontal_gap_m=hypot(b[0]-a[0],b[2]-a[2]),elevation_delta_m=b[1]-a[1],reason=reason))
    registry = parse_registry(root / 'shared/coverage-registry.json')
    refs = tuple(SemanticReference(product_id=c.product_id,source_connection_id=c.id,source_path_id=c.path_id)
        for c in registry.observed_inventory.compiled_connections if (c.from_equipment_id,c.to_equipment_id)==('SHIP','CUSTOMER'))
    require(len(refs) == len({r.product_id for r in refs}) == 20, 'east_products', 'SHIP->CUSTOMER')
    for relative in ('shared/coverage-registry.json','tools/factory_world/miniature_east_route.py','tools/factory_world/miniature_infrastructure.py'):
        sources.append(SourceHash(path=relative,resolved_path=str(root/relative),sha256=sha256((root/relative).read_bytes()).hexdigest()))
    require(world.spatial is not None, 'east_spatial', 'berths')
    return EastRoute(world_sha256=sha256(world.model_dump_json().encode()).hexdigest(),sources=tuple(sources),vessels=tuple(vessels),legs=tuple(legs),handoffs=tuple(handoffs),process_references=refs,
        berth_constraints=tuple(BerthConstraint(id=b.id,usable_length_m=b.usable_length_m,declared_depth_m=b.depth_m,
            segment_ids=b.segment_ids,port_ids=b.port_ids) for b in world.spatial.berths if any(b.id in e.berth_ids for l in legs for e in l.edges)),
        limitations=('Native envelope preview only; original GLB remains private, no source bytes copied or public asset URL promised.',
            'Reference path and true source hold are distinct; preserve root trajectory and expose residual.',
            'Footprint hits are conservative full-source AABB sweep candidates including own berth and parking, never ignored as clearance.',
            'Bounds exclude four declared authoring axis markers; neutral hull envelope does not prove animated propulsion/rudder sweep or the 25m draft profile height.',
            'Empty return reverses actual directed geometry; destination turnaround/unloading and home reberthing remain PENDING.',
            'Road empty return belongs to road vehicle, never the vessel; road turns are topology only.',
            'Sea branch and all20 process references retain separate partial legs, never continuous cargo custody.',
            'Water level, draft, under-keel clearance, channel width, dynamic berth/occupancy reservations, cargo mass/tare, handling and material versions remain PENDING.'))
