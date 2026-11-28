"""Exact-source terminal qualification for one fixed loaded LF-to-CAST motion.

User ownership requires this indivisible evidence provider in one new file.
# noqa: SIZE_OK
"""
import ast
from dataclasses import dataclass
from hashlib import sha256
from math import atan2, dist
from pathlib import Path, PurePosixPath
from typing import Final, Literal

from pydantic import JsonValue

from app.operations.world_contract import FactoryWorld
from app.operations.world_types import Footprint, Point, Pose, Record, WorldContractError, require
from .miniature_caster_geometry import Glb, array, json_object, object_value, point
from .miniature_caster_registration import INPUTS, INPUTS_SHA, load_registration, pinned
from .miniature_ladle_corridor import (
    CAST, EXPORT_TOL, LF, PINS as CORRIDOR_PINS, Finding, LadleCorridor, Scene, SourceHash,
    build_ladle_corridor, decode_scene, footprint_bounds, native_bed_section, primitive_bounds,
)
from .miniature_reconciliation_io import DocumentReference, ReconciliationInputFiles
from .miniature_roller_links import Bounds, NativeAsset, NativeMesh, bounds, measure_asset, overlaps

MANIFEST: Final = 'public/assets/steelworks/steelmaking/manifest.json'
ORIGINAL_LF: Final = 'public/assets/steelworks/steelmaking/LF-A-lod0.glb'
ORIGINAL_CAST: Final = 'public/assets/steelworks/steelmaking/CAST-SLAB-lod0.glb'
LF_SCRIPT: Final = 'assets/source/steelmaking/miniature/lf_ladle_station.py'
CAST_SCRIPT: Final = 'assets/source/steelmaking/miniature/cast_slab_approach.py'
FIXTURE: Final = 'shared/fixtures/miniature-reconciliation-inputs.json'
PINS: Final = {
    MANIFEST: '0d7b7354c59ec8c32aad8d19ec1b03ba4d40a75badc0f39a53237f0ff59320d0',
    ORIGINAL_LF: '15bd4f0754cc0c92282919a9ccfae07729147be5880afa4a0e31a6937abf4423',
    ORIGINAL_CAST: '9d98c3c10bd473cdb29e7ba6297a64a066bd6ff7d6bdd049342d04e5f183f32f',
    LF_SCRIPT: 'a3b77847736c7a62db00bdaf3f93759623c73ca5c28eed886dc344a224e03f35',
    CAST_SCRIPT: 'c175ed0b6689b26e1fbe0c87874aa978c7727443a81221a8b709a27fa5c06890',
    'assets/source/steelmaking/vessels.py': '3c5a56edf8369bb6282132cfb225013605477b9270f90559d7552f6da666beb7',
    'assets/source/steelmaking/details.py': 'd026a37123715e839407b4ab41903ae19d8f3be133d2ccb5d439cbfe28020aa6',
    FIXTURE: 'f57696dddf1495073f3c54a386c29a30b2fb348092a396767ac9624e2184ff80',
    INPUTS: INPUTS_SHA,
}
START: Final[Point] = (242.5, 2.130000114440918, 10.)
END: Final[Point] = (510., 2.130000114440918, 10.)


class Anchor(Record):
    source_id: str
    original_center_m: Point
    variant_center_m: Point
    authored_delta_m: Point
    maximum_vertex_residual_m: float


class FrameRegistration(Record):
    owner_id: Literal['LF-A', 'CAST-SLAB']
    original_glb: str
    variant_glb: str
    world_from_original: Pose
    world_from_variant: Pose
    original_to_variant: Pose
    scale: Point
    roll_rad: float
    pitch_rad: float
    handedness_determinant: float
    horizontal_double_area_m2: float
    retained_mesh_count: int
    corresponding_vertex_mesh_count: int
    intentional_reshaped_mesh_ids: tuple[str, ...]
    maximum_vertex_residual_m: float
    independent_vertical_datum_residual_m: float
    anchors: tuple[Anchor, ...]
    status: Literal['source_registered_draft_design'] = 'source_registered_draft_design'
    surveyed: Literal[False] = False


class FlangeBedSeparation(Record):
    moving_mesh_id: str
    stationary_mesh_id: str
    tested_triangles: int
    bed_sections_world_yz_m: tuple[tuple[float, float, float, float], ...]
    minimum_vertical_clearance_m: float
    swept_longitudinal_overlap_m: float
    method: Literal['all_native_triangles_clipped_to_constant_extruded_bed_sections'] = (
        'all_native_triangles_clipped_to_constant_extruded_bed_sections')


class FootprintPin(Record):
    footprint: Footprint
    footprint_sha256: str
    original_glb_sha256: str
    variant_glb_sha256: str
    world_sha256: str
    qualified_swept_bounds_m: Bounds
    attributed_intersection_bounds_m: Bounds
    whole_footprint_cleared: Literal[False] = False
    scope: Literal['only_this_registered_loaded_forward_sweep'] = 'only_this_registered_loaded_forward_sweep'


class WheelContact(Record):
    moving_mesh_id: str
    native_rail_id: str
    rail_top_m: float
    tread_points_world_m: tuple[Point, ...]
    plane_residual_m: float


class SeatContact(Record):
    lower_mesh_id: Literal['car_seat'] = 'car_seat'
    upper_mesh_id: Literal['vessel_floor'] = 'vessel_floor'
    gap_m: float
    supported_native_vertices_world_m: tuple[Point, ...]
    supporting_triangle_ids: tuple[int, ...]


class LoadedAssembly(Record):
    moving_mesh_ids: tuple[str, ...]
    lf_glb_sha256: str
    cast_glb_sha256: str
    maximum_corresponding_vertex_residual_m: float
    material_version_id: Literal['source-only:liquid-steel:1'] = 'source-only:liquid-steel:1'
    contained_load_mesh_id: Literal['contained_load'] = 'contained_load'
    fixture_form: Literal['LIQUID_STEEL'] = 'LIQUID_STEEL'
    fixture_mass_kg: Literal[100000] = 100000
    topology_identical: Literal[True] = True
    custody_admitted: Literal[False] = False


class TerminalMotion(Record):
    owner_id: Literal['LF-A', 'CAST-SLAB']
    world_from_native: Pose
    start_vessel_m: Point
    end_vessel_m: Point
    footprint: Footprint


class StationAssessment(Record):
    owner_id: Literal['LF-A', 'CAST-SLAB']
    source_path: str
    source_sha256: str
    native_equipment_state: Literal['LF_extracted_frame73', 'CAST_initial_frame1']
    world_from_native: Pose
    source_car_root_m: Point
    start_car_pose: Pose
    end_car_pose: Pose
    start_vessel_pose: Pose
    end_vessel_pose: Pose
    moving_mesh_ids: tuple[str, ...]
    stationary_mesh_ids: tuple[str, ...]
    continuous_distance_m: float
    broadphase_pair_count: int
    aabb_separated_pair_count: int
    positive_aabb_candidates: tuple[FlangeBedSeparation, ...]
    static_design_pair_count: int
    minimum_flange_bed_clearance_m: float
    minimum_wheel_support_margin_m: float
    wheel_contacts: tuple[WheelContact, ...]
    seat_contact: SeatContact
    seat_y_m: float
    gauge_m: float
    footprint_pin: FootprintPin
    status: Literal['registered_native_outward_sweep_proven'] = 'registered_native_outward_sweep_proven'


class StationClearance(Record):
    schema_version: Literal[1] = 1
    revision: Literal['task7-native-station-clearance-v1'] = 'task7-native-station-clearance-v1'
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    world_sha256: str
    geometric_status: Literal['local_geometric_car_travel_proven', 'blocked']
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
    sources: tuple[SourceHash, ...]
    registrations: tuple[FrameRegistration, ...]
    loaded_assembly: LoadedAssembly
    terminals: tuple[StationAssessment, ...]
    source_connection_ids: tuple[str, ...]
    corridor_world_sha256: str
    corridor_geometry_sha256: str
    corridor_geometry_ids: tuple[str, ...]
    proven_forward_edge_ids: tuple[str, ...]
    remaining_findings: tuple[Finding, ...]
    pending_gates: tuple[str, ...]
    limitations: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class AuthoredOffsets:
    service_m: Point
    control_m: Point
    electrode_m: Point


def source_inputs(root: Path) -> tuple[dict[str, bytes], tuple[SourceHash, ...]]:
    require(root.is_absolute() and root.is_dir() and root.resolve() == root,
        'station_source_root', str(root))
    raw: dict[str, bytes] = {}
    receipts: list[SourceHash] = []
    for relative, expected in PINS.items():
        path = root
        for part in PurePosixPath(relative).parts:
            path /= part
            require(not path.is_symlink(), 'station_source_path', relative)
        require(path.is_file(), 'station_source_missing', relative)
        data = path.read_bytes()
        require(sha256(data).hexdigest() == expected, 'station_source_hash', relative)
        raw[relative] = data
        receipts.append(SourceHash(path=relative, resolved_path=str(path), sha256=expected))
    return raw, tuple(receipts)


def source_number(node: ast.expr) -> float:
    match node:
        case ast.Constant(value=int() as value) if type(value) is int:
            return float(value)
        case ast.Constant(value=float() as value):
            return value
        case ast.UnaryOp(op=ast.USub(), operand=operand):
            return -source_number(operand)
        case _:
            raise WorldContractError('station_authoring', ast.dump(node))


def source_point(node: ast.expr) -> Point:
    match node:
        case ast.Tuple(elts=[x, y, z]) | ast.List(elts=[x, y, z]):
            return (source_number(x), source_number(y), source_number(z))
        case _:
            raise WorldContractError('station_authoring', ast.dump(node))


def authored_offsets(raw: bytes, original_lift_y: float) -> AuthoredOffsets:
    tree = ast.parse(raw)
    functions = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
    imported, animate = functions.get('imported_lf'), functions.get('animate')
    if imported is None or animate is None:
        raise WorldContractError('station_authoring', 'LF functions')
    shifts: dict[str, Point] = {}
    lift = None
    for node in ast.walk(imported):
        if isinstance(node, ast.If) and isinstance(node.test, ast.Name) and node.test.id in ('service', 'cabinet'):
            statements = [s for s in node.body if isinstance(s, ast.AugAssign)]
            require(len(statements) == 1, 'station_authoring', node.test.id)
            call = statements[0].value
            if not (isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == 'pos'
                    and len(call.args) == 1):
                raise WorldContractError('station_authoring', node.test.id + ':pos')
            shifts[node.test.id] = source_point(call.args[0])
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'node'
                and len(node.args) == 2 and isinstance(node.args[0], ast.Constant)
                and node.args[0].value == 'electrode_lift'):
            lift = source_point(node.args[1])
    loops = [n for n in ast.walk(animate) if isinstance(n, ast.For) and isinstance(n.target, ast.Tuple)
        and [v.id for v in n.target.elts if isinstance(v, ast.Name)] == ['frame', 'electrode', 'roof', 'x']]
    if len(loops) != 1 or lift is None or set(shifts) != {'service', 'cabinet'}:
        raise WorldContractError('station_authoring', 'LF retained offsets and terminal key')
    keys = loops[0].iter
    if not isinstance(keys, ast.Tuple) or not keys.elts or not isinstance(keys.elts[-1], ast.Tuple):
        raise WorldContractError('station_authoring', 'LF extracted state')
    key = tuple(source_number(n) for n in keys.elts[-1].elts)
    require(key == (73., 2.2, .5, 12.), 'station_authoring', 'LF extracted state')
    return AuthoredOffsets(shifts['service'], shifts['cabinet'], (0., lift[1] + key[1] - original_lift_y, 0.))


def original_asset(raw: bytes, asset: dict[str, JsonValue]) -> NativeAsset:
    owner = str(array(asset.get('placement_ids'))[0]).removeprefix('equipment:')
    kind, form = ('ladle_furnace', 'LIQUID_STEEL') if owner == 'LF-A' else ('caster', 'SLAB')
    require(owner in ('LF-A', 'CAST-SLAB'), 'station_original_identity', owner)
    return measure_asset(asset, Glb.read(raw), owner, kind, ('work',), form)


def authored_cast_frame(raw: bytes) -> Pose:
    constants = {n.target.id: n.value for n in ast.parse(raw).body
        if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name) and n.value is not None}
    require(all(n in constants for n in ('WORLD_FROM_R4', 'CAR_INITIAL_X', 'RAIL_RANGE')),
        'station_authoring', 'CAST constants')
    frame = source_point(constants['WORLD_FROM_R4'])
    rails = constants['RAIL_RANGE']
    if not isinstance(rails, ast.Tuple):
        raise WorldContractError('station_authoring', 'CAST rail range')
    require(frame == (530., 0., 10.) and source_number(constants['CAR_INITIAL_X']) == -20.
        and tuple(source_number(n) for n in rails.elts) == (-32., 4.), 'station_authoring', 'CAST native approach')
    return Pose(position=frame, yaw_rad=0.)


def center(mesh: NativeMesh) -> Point:
    lo, hi = mesh.bounds.min, mesh.bounds.max
    return ((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2)


def offset_point(value: Point, delta: Point) -> Point:
    return (value[0] + delta[0], value[1] + delta[1], value[2] + delta[2])


def vertex_residual(a: NativeMesh, b: NativeMesh, delta: Point) -> float:
    require(a.triangles == b.triangles and len(a.vertices) == len(b.vertices),
        'station_registered_topology', a.name)
    return max(abs(v[i] + delta[i] - w[i]) for v, w in zip(a.vertices, b.vertices, strict=True) for i in range(3))


def register_lf(original: NativeAsset, variant: Scene, offsets: AuthoredOffsets) -> FrameRegistration:
    old, new = ({m.name: m for m in rows} for rows in (original.meshes, variant.meshes))
    retained = tuple(sorted(set(old) & set(new)))
    require(len(retained) == 58, 'station_lf_retained', '58 original mesh identities')
    electrodes = tuple('graphite_electrode_' + str(i) for i in range(3))
    a, b = (tuple(center(rows[n]) for n in electrodes) for rows in (old, new))
    def area(p: tuple[Point, ...]) -> float:
        return (p[1][0] - p[0][0]) * (p[2][2] - p[0][2]) - (p[1][2] - p[0][2]) * (p[2][0] - p[0][0])
    require(area(a) > .8 and area(b) > .8, 'station_lf_handedness', 'labelled non-collinear XZ triangle')
    yaw = atan2(a[1][2] - a[0][2], a[1][0] - a[0][0]) - atan2(b[1][2] - b[0][2], b[1][0] - b[0][0])
    scale = dist(a[0], a[1]) / dist(b[0], b[1])
    require(abs(yaw) <= 1e-8 and abs(scale - 1.) <= 1e-8 and abs(area(a) - area(b)) <= EXPORT_TOL,
        'station_lf_orientation_scale', 'native XZ frame')
    anchors: list[Anchor] = []
    residuals: list[float] = []
    reshaped = ('electrode_slide_carriage', 'guide_slide_pad_-1', 'guide_slide_pad_1', 'refining_roof')
    for name in retained:
        if name in reshaped:
            continue
        delta = (offsets.service_m if name.startswith('lf_service_') else offsets.control_m
            if name.startswith('control_') else offsets.electrode_m)
        residual = vertex_residual(old[name], new[name], delta)
        require(residual <= EXPORT_TOL, 'station_lf_registration_residual', name)
        residuals.append(residual)
        if name in (*electrodes, 'lf_service_deck', 'lf_service_ladder_landing', 'control_cabinet'):
            anchors.append(Anchor(source_id=name, original_center_m=center(old[name]),
                variant_center_m=center(new[name]), authored_delta_m=delta, maximum_vertex_residual_m=residual))
    require(len(anchors) == 6, 'station_lf_datums', 'electrodes, deck, floor landing and control cabinet')
    vertical = max(abs(row.variant_center_m[1] - row.original_center_m[1] - row.authored_delta_m[1])
        for row in anchors if row.source_id not in electrodes)
    require(vertical <= EXPORT_TOL, 'station_lf_vertical_datum', 'stationary floor/landing/deck')
    components = [sum(row.variant_center_m[i] - row.original_center_m[i] - row.authored_delta_m[i]
        for row in anchors) / len(anchors) for i in range(3)]
    translation = (components[0], components[1], components[2])
    require(dist(translation, (0., 0., 0.)) <= EXPORT_TOL,
        'station_lf_position', 'authored deltas removed')
    return FrameRegistration(owner_id='LF-A', original_glb=ORIGINAL_LF, variant_glb=LF + 'extracted.glb',
        world_from_original=Pose(position=(230.5, 0., 10.), yaw_rad=0.),
        world_from_variant=Pose(position=(230.5, 0., 10.), yaw_rad=0.),
        original_to_variant=Pose(position=translation, yaw_rad=yaw), scale=(scale, 1., scale),
        roll_rad=0., pitch_rad=0., handedness_determinant=1., horizontal_double_area_m2=area(b),
        retained_mesh_count=len(retained), corresponding_vertex_mesh_count=len(residuals),
        intentional_reshaped_mesh_ids=reshaped, maximum_vertex_residual_m=max(residuals),
        independent_vertical_datum_residual_m=vertical, anchors=tuple(anchors))


def register_cast(original: NativeAsset, variant: Scene) -> FrameRegistration:
    new = {m.name: m for m in variant.meshes}
    retained = tuple(m for m in original.meshes if 'receiver:CAST-SLAB:' + m.name in new)
    require(len(retained) == 195, 'station_cast_retained', '195 exact original receiver meshes')
    anchors: list[Anchor] = []
    residuals: list[float] = []
    for mesh in retained:
        placed = new['receiver:CAST-SLAB:' + mesh.name]
        residual = vertex_residual(mesh, placed, (12., 0., 0.))
        require(residual <= EXPORT_TOL, 'station_cast_registration_residual', mesh.name)
        residuals.append(residual)
        if mesh.name in ('tundish', 'withdrawal_roll_surface', 'output_roll_0_surface',
                'tundish_saddle_-0.65', 'tundish_saddle_0.65'):
            anchors.append(Anchor(source_id=mesh.name, original_center_m=center(mesh), variant_center_m=center(placed),
                authored_delta_m=(12., 0., 0.), maximum_vertex_residual_m=residual))
    require(len(anchors) == 5, 'station_cast_datums', 'receiver floor/roller/lip frame')
    return FrameRegistration(owner_id='CAST-SLAB', original_glb=ORIGINAL_CAST,
        variant_glb=CAST + 'CAST_APPROACH_RETURN.glb',
        world_from_original=Pose(position=(542., 0., 10.), yaw_rad=0.),
        world_from_variant=Pose(position=(530., 0., 10.), yaw_rad=0.),
        original_to_variant=Pose(position=(12., 0., 0.), yaw_rad=0.), scale=(1., 1., 1.),
        roll_rad=0., pitch_rad=0., handedness_determinant=1., horizontal_double_area_m2=0.,
        retained_mesh_count=len(retained), corresponding_vertex_mesh_count=len(retained),
        intentional_reshaped_mesh_ids=(), maximum_vertex_residual_m=max(residuals),
        independent_vertical_datum_residual_m=max(abs(a.variant_center_m[1] - a.original_center_m[1]) for a in anchors),
        anchors=tuple(anchors))


def clip_z(polygon: tuple[tuple[float, float], ...], boundary: float, sign: int) -> tuple[tuple[float, float], ...]:
    result: list[tuple[float, float]] = []
    for a, b in zip(polygon, (*polygon[1:], *polygon[:1])):
        inside_a, inside_b = sign * (a[0] - boundary) >= 0., sign * (b[0] - boundary) >= 0.
        if inside_a:
            result.append(a)
        if inside_a != inside_b:
            t = (boundary - a[0]) / (b[0] - a[0])
            result.append((boundary, a[1] + t * (b[1] - a[1])))
    return tuple(result)


def bed_separation(moving: NativeMesh, bed: NativeMesh) -> FlangeBedSeparation:
    """Prove all triangles above the real bed, including both sides of each groove."""
    section = native_bed_section(bed)
    require({v[0] for v in bed.vertices} == {bed.bounds.min[0], bed.bounds.max[0]},
        'station_bed_extrusion', bed.name)
    gaps: list[float] = []
    for triangle in moving.triangles:
        polygon = tuple((moving.vertices[i][2] + 10., moving.vertices[i][1]) for i in triangle)
        for lo, hi, _bottom, top in section:
            clipped = clip_z(clip_z(polygon, lo, 1), hi, -1)
            if clipped:
                gap = min(y for _z, y in clipped) - top
                require(gap >= -EXPORT_TOL, 'station_native_swept_collision', moving.name + ':' + bed.name)
                gaps.append(gap)
    require(bool(gaps) and min(gaps) > 0., 'station_bed_clearance', moving.name + ':' + bed.name)
    return FlangeBedSeparation(moving_mesh_id=moving.name, stationary_mesh_id=bed.name,
        tested_triangles=len(moving.triangles), bed_sections_world_yz_m=section,
        minimum_vertical_clearance_m=min(gaps), swept_longitudinal_overlap_m=0.)


def swept_bounds(mesh: NativeMesh, translation: Point, shifts: tuple[float, float]) -> Bounds:
    return Bounds(min=(mesh.bounds.min[0] + translation[0] + min(shifts),
        mesh.bounds.min[1] + translation[1], mesh.bounds.min[2] + translation[2]),
        max=(mesh.bounds.max[0] + translation[0] + max(shifts),
        mesh.bounds.max[1] + translation[1], mesh.bounds.max[2] + translation[2]))


def supports_xz(p: Point, triangle: tuple[Point, ...]) -> bool:
    signs = tuple((b[0] - a[0]) * (p[2] - a[2]) - (b[2] - a[2]) * (p[0] - a[0])
        for a, b in zip(triangle, (*triangle[1:], triangle[0])))
    area = (triangle[1][0] - triangle[0][0]) * (triangle[2][2] - triangle[0][2]) - (
        triangle[1][2] - triangle[0][2]) * (triangle[2][0] - triangle[0][0])
    return abs(area) > 1e-10 and (min(signs) >= -1e-10 or max(signs) <= 1e-10)


def native_contacts(scene: Scene, translation: Point) -> tuple[tuple[WheelContact, ...], SeatContact]:
    meshes = {m.name: m for m in scene.meshes}
    wheels = tuple(m for m in scene.meshes if m.name in scene.moving_ids and '_wheel' in m.name)
    lf = 'lf_rail_bed' in meshes
    require(len(wheels) == 8, 'station_wheel_contact', 'eight native wheels')
    contacts: list[WheelContact] = []
    for wheel in wheels:
        side = '-2.4' if center(wheel)[2] < 0. else '2.4'
        rail = meshes[('lf_rail_extension_' if lf else 'rail_head_') + side]
        points = tuple(v for v in wheel.vertices if v[1] <= wheel.bounds.min[1] + EXPORT_TOL)
        residual = max(abs(v[1] - rail.bounds.max[1]) for v in points)
        require(residual <= EXPORT_TOL and min(v[2] for v in points) <= rail.bounds.min[2]
            and max(v[2] for v in points) >= rail.bounds.max[2]
            and min(v[0] for v in points) > rail.bounds.min[0]
            and max(v[0] for v in points) < rail.bounds.max[0], 'station_wheel_contact', wheel.name)
        contacts.append(WheelContact(moving_mesh_id=wheel.name, native_rail_id=rail.name,
            rail_top_m=rail.bounds.max[1] + translation[1], plane_residual_m=residual,
            tread_points_world_m=tuple(offset_point(v, translation) for v in points)))
    seat, floor = meshes['car_seat'], meshes['vessel_floor']
    gap = floor.bounds.min[1] - seat.bounds.max[1]
    require(abs(gap) <= EXPORT_TOL, 'station_seat_contact', 'actual floor/seat planes')
    tops = tuple((i, tuple(seat.vertices[j] for j in t)) for i, t in enumerate(seat.triangles)
        if all(abs(seat.vertices[j][1] - seat.bounds.max[1]) <= EXPORT_TOL for j in t))
    bottom = tuple(v for v in floor.vertices if abs(v[1] - floor.bounds.min[1]) <= EXPORT_TOL)
    supported: list[tuple[Point, int]] = []
    for axis, direction in ((0, -1.), (0, 1.), (2, -1.), (2, 1.)):
        vertex = max(bottom, key=lambda v: direction * v[axis])
        triangles = tuple(i for i, triangle in tops if supports_xz(vertex, triangle))
        require(bool(triangles), 'station_seat_contact', 'actual bottom vertex on annular seat')
        supported.append((vertex, triangles[0]))
    return tuple(contacts), SeatContact(gap_m=gap,
        supported_native_vertices_world_m=tuple(offset_point(v, translation) for v, _ in supported),
        supporting_triangle_ids=tuple(i for _, i in supported))


def assess_terminal(scene: Scene, motion: TerminalMotion, corridor: LadleCorridor) -> tuple[StationAssessment, Bounds]:
    lf = motion.owner_id == 'LF-A'
    expected_pose = Pose(position=(230.5, 0., 10.) if lf else (530., 0., 10.), yaw_rad=0.)
    require(motion.world_from_native == expected_pose and motion.start_vessel_m == START and motion.end_vessel_m == END,
        'station_motion_frame', motion.owner_id)
    endpoint_x = 12. if lf else -20.
    require(scene.roots['car_root'] == (endpoint_x, .029999999329447746, 0.)
        and scene.roots['vessel_root'] == (endpoint_x, START[1], 0.), 'station_motion_endpoint', motion.owner_id)
    require(scene.moving_ids == corridor.source_measurement.same_car_mesh_ids,
        'station_moving_identity', motion.owner_id)
    moving = tuple(m for m in scene.meshes if m.name in scene.moving_ids)
    stationary = tuple(m for m in scene.meshes if m.name not in scene.moving_ids)
    require(len({m.name for m in scene.meshes}) == len(scene.meshes) and len(moving) == 58,
        'station_mesh_roster', motion.owner_id)
    require(len(stationary) == (77 if lf else 235), 'station_mesh_roster', motion.owner_id + ':stationary')
    shifts = (0., END[0] - START[0]) if lf else (START[0] - END[0], 0.)
    translation = motion.world_from_native.position
    wheel_contacts, seat_contact = native_contacts(scene, translation)
    candidates: list[FlangeBedSeparation] = []
    for mesh in moving:
        swept = swept_bounds(mesh, translation, shifts)
        for fixed in stationary:
            placed = swept_bounds(fixed, translation, (0., 0.))
            if not overlaps(swept, placed):
                continue
            expected_bed = 'lf_rail_bed' if lf else 'cast_approach_rail_bed'
            require(fixed.name == expected_bed, 'station_native_swept_collision', mesh.name + ':' + fixed.name)
            separation = bed_separation(mesh, fixed)
            overlap_x = min(swept.max[0], placed.max[0]) - max(swept.min[0], placed.min[0])
            candidates.append(separation.model_copy(update={'swept_longitudinal_overlap_m': overlap_x}))
    for primitive in corridor.geometry:
        for fixed in stationary:
            require(not overlaps(primitive_bounds(primitive), swept_bounds(fixed, translation, (0., 0.)), 1e-10),
                'station_static_design_collision', primitive.id + ':' + fixed.name)
    swept = bounds(tuple(p for mesh in moving for p in (
        swept_bounds(mesh, translation, shifts).min, swept_bounds(mesh, translation, shifts).max)))
    require(motion.footprint.id == 'fp:' + motion.owner_id and motion.footprint.owner_id == motion.owner_id,
        'station_footprint_identity', motion.owner_id)
    pin = footprint_pin(motion.footprint, swept, corridor.world_sha256)
    car_y = scene.roots['car_root'][1]
    assessment = StationAssessment(owner_id=motion.owner_id, source_path=LF + 'extracted.glb' if lf else CAST + 'CAST_APPROACH_RETURN.glb',
        source_sha256=pin.variant_glb_sha256, native_equipment_state='LF_extracted_frame73' if lf else 'CAST_initial_frame1',
        world_from_native=motion.world_from_native,
        source_car_root_m=scene.roots['car_root'], start_car_pose=Pose(position=(START[0], car_y, START[2]), yaw_rad=0.),
        end_car_pose=Pose(position=(END[0], car_y, END[2]), yaw_rad=0.),
        start_vessel_pose=Pose(position=START, yaw_rad=0.), end_vessel_pose=Pose(position=END, yaw_rad=0.),
        moving_mesh_ids=scene.moving_ids, stationary_mesh_ids=tuple(sorted(m.name for m in stationary)),
        continuous_distance_m=END[0] - START[0], broadphase_pair_count=len(moving) * len(stationary),
        aabb_separated_pair_count=len(moving) * len(stationary) - len(candidates), positive_aabb_candidates=tuple(candidates),
        static_design_pair_count=len(corridor.geometry) * len(stationary),
        minimum_flange_bed_clearance_m=min((p.minimum_vertical_clearance_m for p in candidates), default=0.),
        minimum_wheel_support_margin_m=corridor.proof.minimum_wheel_support_margin_m,
        wheel_contacts=wheel_contacts, seat_contact=seat_contact,
        seat_y_m=corridor.source_measurement.seat_y_m, gauge_m=corridor.source_measurement.gauge_m,
        footprint_pin=pin)
    return assessment, swept


def footprint_pin(footprint: Footprint, swept: Bounds, world_sha256: str) -> FootprintPin:
    box = footprint_bounds(footprint)
    lo = tuple(max(box.min[i], swept.min[i]) for i in range(3))
    hi = tuple(min(box.max[i], swept.max[i]) for i in range(3))
    intersection = Bounds(min=(lo[0], lo[1], lo[2]), max=(hi[0], hi[1], hi[2]))
    lf = footprint.owner_id == 'LF-A'
    return FootprintPin(footprint=footprint, footprint_sha256=sha256(footprint.model_dump_json().encode()).hexdigest(),
        original_glb_sha256=PINS[ORIGINAL_LF if lf else ORIGINAL_CAST],
        variant_glb_sha256=CORRIDOR_PINS[LF + 'extracted.glb' if lf else CAST + 'CAST_APPROACH_RETURN.glb'],
        world_sha256=world_sha256, qualified_swept_bounds_m=swept, attributed_intersection_bounds_m=intersection)


def qualify_ladle_station_clearance(world: FactoryWorld, root: Path) -> StationClearance:
    """Qualify one exact source-bound local geometric journey; never grant hardware/custody admission."""
    raw, extra_sources = source_inputs(root)
    fixture = ReconciliationInputFiles.model_validate_json(raw[FIXTURE])
    histories = tuple(p for p in (root, *(p / 'miniature-wave2' for p in root.parents))
        if (p / fixture.draft.path).is_file())
    require(bool(histories), 'station_history_root', fixture.draft.path)
    history = histories[0]
    original_world = FactoryWorld.model_validate_json(pinned(fixture.draft, root, history))
    if world.spatial is None or original_world.spatial is None:
        raise WorldContractError('station_spatial', 'draft profiles')
    require(tuple(p for p in world.spatial.profiles if p.id == 'ladle-car')
        == tuple(p for p in original_world.spatial.profiles if p.id == 'ladle-car'),
        'station_profile_identity', 'complete original ladle-car profile')
    hall_ids = ('hall-carbon-upstream', 'hall-casting-slab')
    original_halls = tuple(h for h in original_world.spatial.halls if h.id in hall_ids)
    require(tuple(h for h in world.spatial.halls if h.id in hall_ids) == original_halls,
        'station_hall_identity', 'original hall roles')
    hall_footprint_ids = tuple(h.footprint_id for h in original_halls)
    require(tuple(f for f in world.footprints if f.id in hall_footprint_ids)
        == tuple(f for f in original_world.footprints if f.id in hall_footprint_ids),
        'station_hall_identity', 'original wall envelopes')
    original_openings = tuple(o for o in original_world.spatial.openings if o.hall_id in hall_ids)
    require(tuple(o for o in world.spatial.openings if o.hall_id in hall_ids) == original_openings,
        'station_opening_identity', 'all original roller apertures retained')
    opening_nodes = {o.node_id for o in original_openings}
    require(tuple(n for n in world.nodes if n.id in opening_nodes)
        == tuple(n for n in original_world.nodes if n.id in opening_nodes),
        'station_opening_identity', 'original opening positions')
    expected_footprints = tuple(f for f in original_world.footprints if f.id in ('fp:LF-A', 'fp:CAST-SLAB'))
    require(len(expected_footprints) == 2 and all(tuple(f for f in world.footprints if f.id == expected.id) == (expected,)
        for expected in expected_footprints), 'station_footprint_identity', 'immutable source owner/pose/extent')
    corridor = build_ladle_corridor(world, root)
    native_raw = tuple((root / path).read_bytes() for path in (LF + 'extracted.glb', CAST + 'CAST_APPROACH_RETURN.glb'))
    require(all(sha256(data).hexdigest() == CORRIDOR_PINS[path] for path, data in zip(
        (LF + 'extracted.glb', CAST + 'CAST_APPROACH_RETURN.glb'), native_raw, strict=True)),
        'station_source_hash', 'native scene bytes at decode boundary')
    lf = decode_scene(native_raw[0], 'lf-a-ladle-car-source-v2')
    caster = decode_scene(native_raw[1], 'miniature-ladle-transfer')
    manifest = json_object(raw[MANIFEST])
    assets = {owner: next(object_value(a) for a in array(manifest.get('assets'))
        if object_value(a).get('placement_ids') == ['equipment:' + owner]) for owner in ('LF-A', 'CAST-SLAB')}
    native_lf = original_asset(raw[ORIGINAL_LF], assets['LF-A'])
    native_cast = original_asset(raw[ORIGINAL_CAST], assets['CAST-SLAB'])
    glb = Glb.read(raw[ORIGINAL_LF])
    lifts = [object_value(n) for n in array(glb.document.get('nodes')) if object_value(n).get('name') == 'electrode_lift']
    require(len(lifts) == 1, 'station_lf_datums', 'original electrode lift')
    offsets = authored_offsets(raw[LF_SCRIPT], point(lifts[0].get('translation'))[1])
    registrations = (register_lf(native_lf, lf, offsets), register_cast(native_cast, caster))
    require(authored_cast_frame(raw[CAST_SCRIPT]) == registrations[1].world_from_variant,
        'station_cast_authored_frame', 'source WORLD_FROM_R4')
    prior_cast = load_registration(root, history)
    require(prior_cast.owner_position_m == registrations[1].world_from_original.position
        and prior_cast.world_from_r4_m == registrations[1].world_from_variant.position
        and prior_cast.r4_vessel_seat_world_m[1] == START[1], 'station_cast_existing_registration', 'retained accepted source')
    terminals: list[StationAssessment] = []
    for scene, registration in zip((lf, caster), registrations, strict=True):
        expected = next(f for f in expected_footprints if f.owner_id == registration.owner_id)
        motion = TerminalMotion(owner_id=registration.owner_id, world_from_native=registration.world_from_variant,
            start_vessel_m=START, end_vessel_m=END, footprint=expected)
        assessment, _swept = assess_terminal(scene, motion, corridor)
        terminals.append(assessment)
    attributed = {t.footprint_pin.footprint.id for t in terminals}
    remaining = tuple(f.model_copy(update={'status': 'BLOCKED'}) for f in corridor.clearance
        if f.kind != 'footprint' or f.reference_id not in attributed)
    forward = tuple(e for e in corridor.edges if e.direction == 'loaded')
    proven = tuple(e.id for e in forward if e.geometric_status == 'registered_rail_geometry'
        and not any(all(min(swept_bounds_for_edge(e.points_m, corridor).max[i], f.bounds_m.max[i])
            >= max(swept_bounds_for_edge(e.points_m, corridor).min[i], f.bounds_m.min[i]) for i in range(3)) for f in remaining))
    require(len(forward) == 5 and sum(e.length_m for e in forward) == END[0] - START[0],
        'station_forward_path', 'exact forward terminal chain')
    source_refs = [*corridor.sources, *extra_sources,
        SourceHash(path=fixture.draft.path, resolved_path=str(history / fixture.draft.path), sha256=fixture.draft.sha256)]
    registration_inputs = json_object(raw[INPUTS])
    references = [fixture.registry, fixture.report, fixture.manifest, fixture.approval, fixture.legacy, fixture.legacy_world]
    references.extend(DocumentReference.model_validate(registration_inputs[name])
        for name in ('source', 'glb', 'asset_manifest', 'renderer', 'reconciliation', 'native_witness'))
    for reference in references:
        _ = pinned(reference, root, history)
        path = (root if reference.origin == 'current' else history) / reference.path
        source_refs.append(SourceHash(path=reference.path, resolved_path=str(path), sha256=reference.sha256))
    receipts = tuple({s.resolved_path: s for s in source_refs}.values())
    geometry_digest = sha256(''.join(p.model_dump_json() for p in corridor.geometry).encode()).hexdigest()
    lf_meshes, cast_meshes = ({m.name: m for m in scene.meshes} for scene in (lf, caster))
    assembly = LoadedAssembly(moving_mesh_ids=lf.moving_ids,
        lf_glb_sha256=CORRIDOR_PINS[LF + 'extracted.glb'], cast_glb_sha256=CORRIDOR_PINS[CAST + 'CAST_APPROACH_RETURN.glb'],
        maximum_corresponding_vertex_residual_m=max(vertex_residual(
            lf_meshes[name], cast_meshes[name], (-32., 0., 0.)) for name in lf.moving_ids))
    require(assembly.maximum_corresponding_vertex_residual_m <= EXPORT_TOL,
        'station_same_loaded_assembly', 'corresponding source triangles and vertices')
    return StationClearance(world_sha256=corridor.world_sha256,
        geometric_status='local_geometric_car_travel_proven' if not remaining and len(proven) == len(forward) else 'blocked',
        sources=receipts, registrations=registrations, loaded_assembly=assembly, terminals=tuple(terminals),
        source_connection_ids=corridor.source_connection_ids, corridor_world_sha256=corridor.world_sha256,
        corridor_geometry_sha256=geometry_digest, corridor_geometry_ids=tuple(p.id for p in corridor.geometry),
        proven_forward_edge_ids=proven, remaining_findings=remaining,
        pending_gates=('relative_orientation_and_real_site_survey_acceptance', 'portal_structure_and_site_approval',
            'operational_profile_clearance_at_native_stations',
            'mechanical_WLL_tare_axle_braking_ground_capacity', 'thermal_clearance_and_process_interlocks',
            'dynamic_custody_reservations_and_fleet_control', 'LF_work_extraction_and_CAST_unloading_custody',
            'empty_return_custody'),
        limitations=('Only the exact pinned local released LF and initial CAST equipment states are proved.',
            'Source-derived draft registration is not a surveyed real-site position or orientation approval.',
            '58 matching loaded meshes include the contained liquid; equality does not establish custody.',
            'Only the pinned footprint intersection with this continuous +X sweep is attributed to native geometry.',
            'Actual native nonpenetration does not establish the original operational profile clearance at station equipment.',
            'The 100000kg fixture exceeds the original 60000kg declaration; all existing hardware gates remain in force.',
            'No native or source edits, world publication, operational route or reverse movement admission.'))


def swept_bounds_for_edge(points: tuple[Point, Point], corridor: LadleCorridor) -> Bounds:
    b = corridor.source_measurement.loaded_bounds_relative_m
    clearance = corridor.apertures[0].source_clearance_m
    return Bounds(min=(points[0][0] + b.min[0] - clearance, corridor.proof.ground_bearing_bottom_m,
        min(10. + b.min[2] - clearance, corridor.source_measurement.bed_section_yz_m[0][0])),
        max=(points[1][0] + b.max[0] + clearance, b.max[1] + clearance,
        max(10. + b.max[2] + clearance, corridor.source_measurement.bed_section_yz_m[-1][1])))
