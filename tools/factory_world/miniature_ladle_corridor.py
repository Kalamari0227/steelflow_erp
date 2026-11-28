"""Source-bound LF extraction/CAST arrival rail design, with explicit wall blocks.

User ownership confines implementation to this one module. # noqa: SIZE_OK
"""
from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from hashlib import sha256
from importlib import import_module
from itertools import product
from math import atan2, ceil, cos, dist, hypot, isfinite, sin
from pathlib import Path, PurePosixPath
from typing import Annotated, Final, Literal, Protocol, runtime_checkable

from pydantic import Field, JsonValue

from app.operations.world_contract import FactoryWorld
from app.operations.world_geometry import transform_point
from app.operations.world_spatial_types import DesignProfile, SpatialRecords
from app.operations.world_types import EntityId, Footprint, Number, Point, Pose, Record, Size, WorldContractError, require
from .miniature_caster_geometry import Glb, array, identity_vector, integer, json_object, object_value, point
from .miniature_roller_links import Bounds, NativeMesh, bounds, rotate

LF: Final = '.artifacts/runs/edb6c118-3857-4639-aa80-ca405097fe3a/evidence/lf-station-source/'
CAST: Final = '.artifacts/runs/3a8bca55-f258-4303-a729-b12c33628d94/evidence/asset-pipeline/'
PINS: Final = {
    LF + 'source-geometry.json': 'ed968364b30c662ec7b71a0011b822b59caf2ad8359ed2d1d8af4b31d3ddb08b',
    LF + 'LF-A-ladle-car-source.blend': 'a4b12b9745e52a1d6a33f31aaf9129489698c8d60c2daef95e00bde59327ddc7',
    LF + 'extracted.glb': '37677a2ecc3317f65c8783b6210a2e4897911709e8b47f5d7a0babc79c2fcc79',
    '.artifacts/runs/f40c1313-e757-40fd-b9dc-09536eb0591e/evidence/AdversarialVerify.json':
        '604af6a100f5e5b32b6973e3d926a2e09af35219524add1e3eefb4039629e3ad',
    CAST + 'CAST_APPROACH_RETURN.blend': '68ac889ef485de08b67f6c73fa66618dcc090708280fb7bcfdcdbe43d6a5556d',
    CAST + 'CAST_APPROACH_RETURN.glb': '75b720bae0f5c9c3e1d5cf92479f41ec9eb72f337590c323a7b37ed2cec6794f',
    'shared/coverage-registry.json': 'dfa74e9047745b4cdef2e51ca98a728e7cd0af27bf9c6a074b2662ab2755cbef',
    'assets/source/steelmaking/LF-A.blend': '15c8e9bfae51029f3f9b912bfc7504d4369f2fa4e243910faa47db2df0f8bc32',
    'assets/source/steelmaking/CAST-SLAB.blend': 'f8d3b441675e515595f747bb56cde0a8c9f8e071f90b0743d3d4ee751b6f1909',
}
PREFIX: Final = 'v2:t7:ladle:'
LINK: Final = 't7:ladle:LF-A:CAST-SLAB'
EXPORT_TOL: Final = 3e-6
SEAM_TOL: Final = 1e-10
ROOT: Final = Path(__file__).resolve().parents[2]
DRAFT: Final = '.artifacts/runs/69a0430a-6e56-4ce4-b867-6f16a037f696/evidence/unadmitted-miniature-candidate.json'
DRAFT_SHA: Final = '9adb987376a3b109370d4cd853e966e2917b133e4392ae8b058872ec6be05fd2'
STATION_PROVIDER_SHA: Final = '3ae6450b9bfedcfce3594a86c361a854f89e5da03363d3bc5807a0be342dec94'


class SourceHash(Record):
    path: str
    resolved_path: str
    sha256: str


class RegisteredDraft(Record):
    source: SourceHash
    profile: DesignProfile
    footprints: tuple[Footprint, ...]


def xyz(values: Iterable[float]) -> Point:
    x, y, z = values
    return x, y, z


def spatial_records(world: FactoryWorld) -> SpatialRecords:
    if world.spatial is None:
        raise WorldContractError('ladle_world_draft', 'spatial required')
    return world.spatial


def registered_draft(root: Path = ROOT) -> RegisteredDraft:
    path = root.parent / 'miniature-wave2'
    for part in PurePosixPath(DRAFT).parts:
        path /= part
        require(not path.is_symlink(), 'ladle_registration_source', str(path))
    require(path.is_file(), 'ladle_registration_source', str(path))
    raw = path.read_bytes()
    require(sha256(raw).hexdigest() == DRAFT_SHA, 'ladle_registration_source_hash', str(path))
    draft = json_object(raw)
    profiles = tuple(DesignProfile.model_validate(v) for v in array(object_value(draft.get('spatial')).get('profiles'))
        if object_value(v).get('id') == 'ladle-car')
    footprints = tuple(Footprint.model_validate(v) for v in array(draft.get('footprints'))
        if object_value(v).get('id') in ('fp:LF-A', 'fp:CAST-SLAB'))
    require(len(profiles) == 1 and len(footprints) == 2
        and {f.id for f in footprints} == {'fp:LF-A', 'fp:CAST-SLAB'}, 'ladle_registration_source', 'exact draft records')
    return RegisteredDraft(source=SourceHash(path='../miniature-wave2/' + DRAFT,
        resolved_path=str(path), sha256=DRAFT_SHA), profile=profiles[0], footprints=footprints)


class Rail(Record):
    source_lf_id: str
    source_cast_id: str
    lf_bounds_m: Bounds
    cast_bounds_m: Bounds
    center_z_m: float
    width_m: float
    top_m: float
    plane_native_exact: str


class Wheel(Record):
    source_id: str
    rail_index: int
    bounds_relative_m: Bounds
    tread_bottom_m: float
    export_plane_residual_m: float


class SourceMeasurement(Record):
    lf_owner_position_m: Point
    cast_owner_position_m: Point
    world_from_r4_m: Point
    lf_extracted_m: Point
    cast_arrival_m: Point
    seat_y_m: float
    gauge_m: float
    rails: tuple[Rail, ...]
    bed_section_yz_m: tuple[tuple[float, float, float, float], ...]
    bed_start_x_m: float
    bed_end_x_m: float
    loaded_bounds_relative_m: Bounds
    same_car_mesh_count: int
    maximum_same_car_bound_residual_m: float
    same_car_mesh_ids: tuple[str, ...]
    wheels: tuple[Wheel, ...]
    fixture_form: Literal['LIQUID_STEEL'] = 'LIQUID_STEEL'
    fixture_mass_kg: Literal[100000] = 100000
    lf_declared_limit_kg: Literal[60000] = 60000
    lf_registration: Literal['explicit_draft_registration_assumption', 'source_registered_draft_design'] = 'explicit_draft_registration_assumption'


class Primitive(Record):
    id: str
    bed_id: str = LINK
    role: Literal['rail', 'relieved_bed', 'tie', 'ground_bearing', 'wall', 'jamb', 'header', 'portal_foot']
    shape: Literal['box'] = 'box'
    position_m: Point
    size_m: Size
    yaw_rad: Number = 0.
    radius_m: None = None
    length_m: None = None
    axis_m: None = None
    origin: Literal['new_design'] = 'new_design'


class Node(Record):
    id: str
    position_m: Point
    modes: tuple[Literal['ladle'], ...] = ('ladle',)


class Port(Node):
    owner_id: str
    socket_id: str
    node_id: str
    form: Literal['LIQUID_STEEL'] = 'LIQUID_STEEL'
    source_asset_id: str
    source_node_id: Literal['vessel_root'] = 'vessel_root'
    source_socket_id: str
    source_local_m: Point
    declared_max_load_kg: int | None = None
    role: Literal['extracted', 'arrival']


class Edge(Record):
    id: str
    from_node_id: str
    to_node_id: str
    mode: Literal['ladle'] = 'ladle'
    form: Literal['LIQUID_STEEL'] = 'LIQUID_STEEL'
    profile_ids: tuple[Literal['ladle-car'], ...] = ('ladle-car',)
    points_m: tuple[Point, Point]
    length_m: float
    kind: Literal['bridge'] = 'bridge'
    link_id: str = LINK
    direction: Literal['loaded', 'empty_return']
    geometric_status: Literal['registered_rail_geometry', 'blocked']
    obstruction_ids: tuple[str, ...]


class EndpointOverride(Record):
    owner_id: str
    socket_id: str
    form: Literal['LIQUID_STEEL'] = 'LIQUID_STEEL'
    mode: Literal['ladle'] = 'ladle'
    profile_ids: tuple[Literal['ladle-car'], ...] = ('ladle-car',)
    source_connection_ids: tuple[str, ...]
    port_id: str
    role: Literal['extracted', 'arrival']
    work_handoff_status: Literal['PENDING'] = 'PENDING'


class Finding(Record):
    kind: Literal['hall_wall', 'footprint', 'profile_crossing', 'foundation_crossing']
    reference_id: str
    bounds_m: Bounds
    status: Literal['BLOCKED', 'PENDING']
    detail: str


class PreservedOpening(Record):
    id: str
    node_id: str
    position_m: Point
    width_m: float
    height_m: float
    mode: Literal['roller'] = 'roller'
    profile_ids: tuple[Literal['roller'], ...] = ('roller',)
    bounds_m: Bounds


class Aperture(Record):
    id: str
    hall_id: str
    wall_face_x_m: float
    wall_bounds_m: Bounds
    clear_bounds_m: Bounds
    required_bounds_m: Bounds
    existing_openings: tuple[PreservedOpening, ...]
    profile_id: Literal['ladle-car'] = 'ladle-car'
    form: Literal['LIQUID_STEEL'] = 'LIQUID_STEEL'
    mode: Literal['ladle'] = 'ladle'
    source_clearance_m: float
    source_connection_ids: tuple[str, ...]
    geometry_ids: tuple[str, ...]
    wall_thickness_m: Annotated[Number, Field(ge=.3, le=.3)] = .3
    frame_depth_m: Annotated[Number, Field(ge=.3, le=.3)] = .3
    baseline_status: Literal['BLOCKED'] = 'BLOCKED'
    geometric_status: Literal['new_geometry_verified'] = 'new_geometry_verified'
    structural_admission: Literal['PENDING'] = 'PENDING'
    scope: Literal['registered_58_mesh_source_car_only'] = 'registered_58_mesh_source_car_only'


class NativeLeg(Record):
    id: str
    source_path: str
    from_role: str
    to_role: str
    start_m: Point
    end_m: Point
    points_m: tuple[Point, ...]
    status: Literal['independently_verified_local_source'] = 'independently_verified_local_source'
    custody_admitted: Literal[False] = False


class Proof(Record):
    rail_span_m: float
    bed_span_m: float
    seam_height_residual_m: float
    maximum_tie_pitch_m: float
    ground_bearing_bottom_m: float
    wheel_seam_events: tuple[Point, ...]
    minimum_wheel_support_margin_m: float
    flange_relief_depth_m: float
    cross_section_tested_triangles: int
    continuous_track_coverage: Literal[True] = True
    structural_admission: Literal['PENDING'] = 'PENDING'


class TerminalQualification(Record):
    owner_id: Literal['LF-A', 'CAST-SLAB']
    footprint: Footprint
    qualified_swept_bounds_m: Bounds
    attributed_intersection_bounds_m: Bounds
    start_vessel_pose: Pose
    end_vessel_pose: Pose
    source_sha256: str
    moving_mesh_ids: tuple[str, ...]
    stationary_mesh_count: int
    continuous_distance_m: float
    whole_footprint_cleared: Literal[False] = False


class OperationalClearanceWitness(Record):
    moving_mesh_id: str
    stationary_mesh_id: str
    moving_point_m: Point
    stationary_point_m: Point
    measured_distance_m: float
    source_policy_minimum_m: float
    distance_kind: Literal['actual_vertex_pair_upper_bound'] = 'actual_vertex_pair_upper_bound'
    status: Literal['BELOW_SOURCE_POLICY_PENDING'] = 'BELOW_SOURCE_POLICY_PENDING'


class StationQualification(Record):
    world_sha256: str
    corridor_geometry_sha256: str
    station_evidence_sha256: str
    station_module_sha256: str
    proven_forward_edge_ids: tuple[str, ...]
    terminals: tuple[TerminalQualification, ...]
    geometric_path_connected: bool
    operational_clearance_status: Literal['PENDING'] = 'PENDING'
    operational_clearance_witness: OperationalClearanceWitness
    lf_station_state: Literal['released_extracted_frame73'] = 'released_extracted_frame73'
    cast_station_state: Literal['initial_supported_frame1'] = 'initial_supported_frame1'
    loaded_world_yaw_rad: Literal[0] = 0
    physical_scale: Literal[1] = 1
    reverse_scope: Literal['same_source_shape_reverse_rail_geometry_only'] = 'same_source_shape_reverse_rail_geometry_only'
    reverse_custody_admitted: Literal[False] = False


class EvidenceJson(Protocol):
    def model_dump_json(self) -> str: ...


@runtime_checkable
class StationModule(Protocol):
    def qualify_ladle_station_clearance(self, world: FactoryWorld, root: Path) -> EvidenceJson: ...

class FootprintEvidence(Record):
    footprint: Footprint
    world_sha256: str
    qualified_swept_bounds_m: Bounds
    attributed_intersection_bounds_m: Bounds


class TerminalEvidence(Record):
    owner_id: Literal['LF-A', 'CAST-SLAB']
    footprint_pin: FootprintEvidence
    start_vessel_pose: Pose
    end_vessel_pose: Pose
    continuous_distance_m: float
    moving_mesh_ids: tuple[str, ...]
    source_sha256: str
    stationary_mesh_ids: tuple[str, ...]


class StationEvidence(Record):
    world_sha256: str
    corridor_world_sha256: str
    corridor_geometry_ids: tuple[str, ...]
    corridor_geometry_sha256: str
    source_connection_ids: tuple[str, ...]
    terminals: tuple[TerminalEvidence, ...]
    remaining_findings: tuple[Finding, ...]
    proven_forward_edge_ids: tuple[str, ...]
    geometric_status: Literal['local_geometric_car_travel_proven', 'blocked']
    pending_gates: tuple[str, ...]
    sources: tuple[SourceHash, ...]


def station_projection(raw: str) -> StationEvidence:
    document = json_object(raw.encode())
    selected = {key: document.get(key) for key in StationEvidence.model_fields if key != 'terminals'}
    terminals: list[JsonValue] = []
    for raw_terminal in array(document.get('terminals')):
        terminal = object_value(raw_terminal)
        fields = {key: terminal.get(key) for key in TerminalEvidence.model_fields if key != 'footprint_pin'}
        pin = object_value(terminal.get('footprint_pin'))
        fields['footprint_pin'] = {key: pin.get(key) for key in FootprintEvidence.model_fields}
        terminals.append(fields)
    selected['terminals'] = terminals
    return StationEvidence.model_validate(selected)


class LadleCorridor(Record):
    schema_version: Literal[1] = 1
    revision: Literal['task7-source-ladle-v1'] = 'task7-source-ladle-v1'
    status: Literal['draft_unadmitted'] = 'draft_unadmitted'
    geometric_status: Literal['designed_apertures_station_attribution_pending', 'continuous_geometric_path_proven',
        'station_qualified_geometry_blocked_site'] = 'designed_apertures_station_attribution_pending'
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
    load_admission: Literal['PENDING'] = 'PENDING'
    world_sha256: str
    wall_segmentation_margin_m: float = .001
    clearance_checked_footprints: int
    clearance_checked_segments: int
    sources: tuple[SourceHash, ...]
    source_connection_ids: tuple[str, ...]
    source_measurement: SourceMeasurement
    nodes: tuple[Node, ...]
    ports: tuple[Port, ...]
    edges: tuple[Edge, ...]
    endpoint_overrides: tuple[EndpointOverride, ...]
    geometry: tuple[Primitive, ...]
    proof: Proof
    clearance: tuple[Finding, ...]
    baseline_clearance: tuple[Finding, ...]
    apertures: tuple[Aperture, ...]
    station_qualification: StationQualification | None = None
    native_legs: tuple[NativeLeg, ...]
    pending_gates: tuple[str, ...]
    limitations: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Scene:
    meshes: tuple[NativeMesh, ...]
    moving_ids: tuple[str, ...]
    roots: dict[str, Point]
    load: dict[str, JsonValue]


def verified_sources(root: Path) -> tuple[SourceHash, ...]:
    """Resolve only exact retained Task7 inputs, verifying every byte before decode."""
    require(root.is_absolute() and root.is_dir(), 'ladle_source_root', str(root))
    sources: list[SourceHash] = []
    for relative, digest in PINS.items():
        path = root
        for part in PurePosixPath(relative).parts:
            path /= part
            require(not path.is_symlink(), 'ladle_source_path', relative)
        require(path.is_file(), 'ladle_source_missing', relative)
        require(sha256(path.read_bytes()).hexdigest() == digest, 'ladle_source_hash', relative)
        sources.append(SourceHash(path=relative, resolved_path=str(path), sha256=digest))
    return tuple(sources)


def decode_scene(raw: bytes, kind: str) -> Scene:
    """Decode captured Y-up GLB triangles and their complete unscaled TRS ancestry."""
    glb = Glb.read(raw)
    nodes = [object_value(n) for n in array(glb.document.get('nodes'))]
    scenes = array(glb.document.get('scenes'))
    active = integer(glb.document.get('scene'))
    require(active < len(scenes), 'ladle_source_hierarchy', kind)
    roots = array(object_value(scenes[active]).get('nodes'))
    expected_roots = {'lf-a-ladle-car-source-v2': 1, 'miniature-ladle-transfer': 2}
    require(kind in expected_roots and len(roots) == expected_roots[kind], 'ladle_source_transform', kind + ':root')
    chains: dict[str, tuple[int, ...]] = {}
    visited: set[int] = set()

    def visit(index: int, chain: tuple[int, ...]) -> None:
        require(index < len(nodes) and index not in visited, 'ladle_source_hierarchy', kind)
        visited.add(index)
        node = nodes[index]
        name = str(node.get('name'))
        extra = object_value(node.get('extras', {}))
        semantic = name.removeprefix('receiver:CAST-SLAB:').removesuffix('.001')
        allowed_kind = {kind, {'lf-a-ladle-car-source-v2': 'LF-A', 'miniature-ladle-transfer': 'CAST-SLAB'}[kind]}
        identity = extra.get('asset_kind') in allowed_kind and str(extra.get('locator')).split('/')[-1] == semantic
        require(name not in chains and extra.get('semantic_id') == semantic
            and (identity or name == 'cast_approach_rail_bed'), 'ladle_source_hierarchy', name)
        scale = point(node.get('scale', [1, 1, 1]))
        require('matrix' not in node and 'skin' not in node and not node.get('extensions')
            and (scale == (1., 1., 1.) or (name in ('hoist_rope_left', 'hoist_rope_right')
                and scale[0] == scale[2] == 1. and scale[1] > 0.)), 'ladle_source_transform', name)
        if not chain or name in ('car_root', 'vessel_root'):
            require(identity_vector(node.get('rotation', [0, 0, 0, 1]), (0., 0., 0., 1.)),
                'ladle_source_transform', name + ':axes')
        if not chain:
            origins = {'root': (0., 0., 0.), 'receiver:CAST-SLAB:root.001': (12., 0., 0.)}
            require(name in origins and point(node.get('translation', [0, 0, 0])) == origins[name],
                'ladle_source_transform', name + ':origin')
        chains[name] = (*chain, index)
        for child in array(node.get('children', [])):
            visit(integer(child), (*chain, index))

    for scene_root in roots:
        visit(integer(scene_root), ())
    require(len(visited) == len(nodes), 'ladle_source_hierarchy', 'unreachable nodes')
    meshes: list[NativeMesh] = []
    moving: list[str] = []
    mesh_rows = array(glb.document.get('meshes'))
    for name, chain in chains.items():
        node = nodes[chain[-1]]
        if 'mesh' not in node:
            continue
        mi = integer(node['mesh'])
        require(mi < len(mesh_rows), 'ladle_source_mesh', name)
        vertices: list[Point] = []
        triangles: list[tuple[int, int, int]] = []
        for raw_primitive in array(object_value(mesh_rows[mi]).get('primitives')):
            primitive = object_value(raw_primitive)
            require(primitive.get('mode', 4) == 4 and not primitive.get('targets') and not primitive.get('extensions'),
                'ladle_source_mesh', name)
            positions = glb.accessor(integer(object_value(primitive.get('attributes')).get('POSITION')), True)
            indices = tuple(int(v[0]) for v in glb.accessor(integer(primitive.get('indices')), False))
            require(len(indices) % 3 == 0 and all(i < len(positions) for i in indices), 'ladle_source_mesh', name)
            base = len(vertices)
            for row in positions:
                value = xyz(float(v) for v in row)
                for parent in reversed(chain):
                    transform = nodes[parent]
                    scale = point(transform.get('scale', [1, 1, 1]))
                    value = xyz(value[i] * scale[i] for i in range(3))
                    value = rotate(value, array(transform.get('rotation', [0, 0, 0, 1])))
                    offset = point(transform.get('translation', [0, 0, 0]))
                    value = xyz(value[i] + offset[i] for i in range(3))
                vertices.append(value)
            triangles.extend((base + indices[i], base + indices[i + 1], base + indices[i + 2])
                for i in range(0, len(indices), 3))
        meshes.append(NativeMesh(name, tuple(vertices), tuple(triangles), bounds(tuple(vertices))))
        if any(nodes[i].get('name') in ('car_root', 'vessel_root') for i in chain):
            moving.append(name)
    require(all(n in chains for n in ('car_root', 'vessel_root', 'contained_load')), 'ladle_source_mesh', kind)
    return Scene(tuple(meshes), tuple(sorted(moving)),
        {n: point(nodes[chains[n][-1]].get('translation')) for n in ('car_root', 'vessel_root')},
        object_value(nodes[chains['contained_load'][-1]].get('extras')))


def measure_sources(lf: Scene, caster: Scene, report_raw: bytes) -> SourceMeasurement:
    """Bind the same loaded assembly and actual separate left/right rail sections."""
    report = json_object(report_raw)
    require(report.get('source_id') == 'lf-a-ladle-car-source-v2'
        and report.get('coordinate_frame') == 'm,+Y up,+X extraction,scale1'
        and report.get('path_admitted') is False, 'ladle_source_report', 'LF')
    require(lf.roots['car_root'] == (12., .029999999329447746, 0.)
        and caster.roots['car_root'] == (-20., .029999999329447746, 0.)
        and lf.roots['vessel_root'] == (12., 2.130000114440918, 0.)
        and caster.roots['vessel_root'] == (-20., 2.130000114440918, 0.), 'ladle_source_pose', 'loaded end states')
    require(lf.moving_ids == caster.moving_ids and len(lf.moving_ids) == 58,
        'ladle_same_car', '58 exact named loaded meshes')
    left, right = ({m.name: m for m in s.meshes} for s in (lf, caster))
    residuals: list[float] = []
    for name in lf.moving_ids:
        a, b = left[name], right[name]
        require(a.triangles == b.triangles and len(a.vertices) == len(b.vertices), 'ladle_same_car', name)
        require(max(abs(av[i] - bv[i] - (32. if i == 0 else 0.))
            for av, bv in zip(a.vertices, b.vertices, strict=True) for i in range(3)) <= EXPORT_TOL,
            'ladle_same_car', name + ':corresponding vertices')
        residuals.extend(abs(a.bounds.min[i] - b.bounds.min[i] - (32. if i == 0 else 0.)) for i in range(3))
        residuals.extend(abs(a.bounds.max[i] - b.bounds.max[i] - (32. if i == 0 else 0.)) for i in range(3))
    require(max(residuals) <= EXPORT_TOL, 'ladle_same_car', 'normalized source bounds')
    for scene in (lf, caster):
        require(scene.load.get('material_form') == 'LIQUID_STEEL' and scene.load.get('mass_kg') == 100000
            and scene.load.get('material_version_id') == 'source-only:liquid-steel:1', 'ladle_liquid_identity', 'contained_load')
    rails: list[Rail] = []
    for side, plane in (('-2.4', '419431/8388608'), ('2.4', '419429/8388608')):
        a, b = left['lf_rail_extension_' + side].bounds, right['rail_head_' + side].bounds
        az, bz = (a.min[2], a.max[2]), (b.min[2], b.max[2])
        require(az == bz and a.min[1] == b.min[1] == 0. and a.max[1] == b.max[1],
            'ladle_native_seam', side)
        require((a.min[0], a.max[0], b.min[0], b.max[0]) == (-8.5, 20.5, -32., 4.),
            'ladle_native_span', side)
        numerator, denominator = plane.split('/')
        require(a.max[1] == int(numerator) / int(denominator), 'ladle_native_plane', side)
        rails.append(Rail(source_lf_id='lf_rail_extension_' + side, source_cast_id='rail_head_' + side,
            lf_bounds_m=Bounds(min=(222., 0., 10. + az[0]), max=(251., a.max[1], 10. + az[1])),
            cast_bounds_m=Bounds(min=(498., 0., 10. + bz[0]), max=(534., b.max[1], 10. + bz[1])),
            center_z_m=10. + sum(az) / 2, width_m=az[1] - az[0], top_m=a.max[1], plane_native_exact=plane))
    bed_a, bed_b = left['lf_rail_bed'], right['cast_approach_rail_bed']
    section_a = sorted({(v[1], v[2]) for v in bed_a.vertices})
    section_b = sorted({(v[1], v[2]) for v in bed_b.vertices})
    require(section_a == section_b, 'ladle_native_bed', 'identical relieved sections')
    require(bed_a.bounds.max[0] + 230.5 == 252.
        and bed_b.bounds.min[0] + 530. == 498., 'ladle_native_bed', 'bed endpoints/relief')
    section = native_bed_section(bed_a)
    wheels: list[Wheel] = []
    for name in lf.moving_ids:
        if '_wheel' not in name:
            continue
        box = left[name].bounds
        index = 0 if (box.min[2] + box.max[2]) / 2 < 0 else 1
        relative = Bounds(min=(box.min[0] - 12., box.min[1], box.min[2]),
            max=(box.max[0] - 12., box.max[1], box.max[2]))
        residual = abs(box.min[1] - rails[index].top_m)
        require(residual <= EXPORT_TOL, 'ladle_wheel_plane', name)
        wheels.append(Wheel(source_id=name, rail_index=index, bounds_relative_m=relative,
            tread_bottom_m=box.min[1], export_plane_residual_m=residual))
    require(len(wheels) == 8, 'ladle_wheel_roster', 'eight source treads')
    loaded = bounds(tuple((v[0] - 12., v[1], v[2]) for name in lf.moving_ids for v in left[name].vertices))
    return SourceMeasurement(lf_owner_position_m=(230.5, 0., 10.), cast_owner_position_m=(542., 0., 10.),
        world_from_r4_m=(530., 0., 10.), lf_extracted_m=(242.5, 2.130000114440918, 10.),
        cast_arrival_m=(510., 2.130000114440918, 10.), seat_y_m=2.130000114440918,
        gauge_m=rails[1].center_z_m - rails[0].center_z_m, rails=tuple(rails), bed_section_yz_m=section,
        bed_start_x_m=252., bed_end_x_m=498., loaded_bounds_relative_m=loaded,
        same_car_mesh_count=len(lf.moving_ids), maximum_same_car_bound_residual_m=max(residuals),
        same_car_mesh_ids=lf.moving_ids, wheels=tuple(wheels))


def native_bed_section(mesh: NativeMesh) -> tuple[tuple[float, float, float, float], ...]:
    zs = sorted({v[2] for v in mesh.vertices})
    require(len(zs) == 6, 'ladle_native_bed', 'five actual transverse relief intervals')
    return tuple((lo + 10., hi + 10., mesh.bounds.min[1],
        max(mesh.vertices[t[0]][1] for t in mesh.triangles
            if len({mesh.vertices[i][1] for i in t}) == 1
            and mesh.vertices[t[0]][1] > mesh.bounds.min[1]
            and min(mesh.vertices[i][2] for i in t) < (lo + hi) / 2
            < max(mesh.vertices[i][2] for i in t))) for lo, hi in zip(zs, zs[1:]))


def create_geometry(source: SourceMeasurement) -> tuple[Primitive, ...]:
    parts: list[Primitive] = []
    for i, rail in enumerate(source.rails):
        start, end = rail.lf_bounds_m.max[0], rail.cast_bounds_m.min[0]
        require(end > start, 'ladle_design_length', rail.source_lf_id)
        parts.append(Primitive(id=f'{LINK}:rail:{i}', role='rail',
            position_m=((start + end) / 2, rail.top_m / 2, rail.center_z_m),
            size_m=(end - start, rail.top_m, rail.width_m)))
    start, end = source.bed_start_x_m, source.bed_end_x_m
    require(end > start, 'ladle_design_length', 'foundation')
    for i, (lo, hi, bottom, top) in enumerate(source.bed_section_yz_m):
        parts.append(Primitive(id=f'{LINK}:bed:{i}', role='relieved_bed',
            position_m=((start + end) / 2, (bottom + top) / 2, (lo + hi) / 2),
            size_m=(end - start, top - bottom, hi - lo)))
    bottom = min(s[2] for s in source.bed_section_yz_m)
    zlo, zhi = source.bed_section_yz_m[0][0], source.bed_section_yz_m[-1][1]
    count = max(1, ceil((end - start - .3) / 1.5))
    require(end - start >= .6, 'ladle_design_length', 'tie bearing length')
    for i in range(count + 1):
        x = start + .15 + (end - start - .3) * i / count
        parts.append(Primitive(id=f'{LINK}:tie:{i}', role='tie', position_m=(x, bottom - .1, (zlo + zhi) / 2),
            size_m=(.3, .2, zhi - zlo)))
    parts.append(Primitive(id=LINK + ':bearing', role='ground_bearing',
        position_m=((start + end) / 2, bottom - .3, (zlo + zhi) / 2), size_m=(end - start, .2, zhi - zlo)))
    return tuple(parts)


def primitive_bounds(p: Primitive) -> Bounds:
    require(p.yaw_rad == 0. and p.shape == 'box', 'ladle_geometry_axes', p.id)
    require(p.radius_m is p.length_m is p.axis_m is None, 'ladle_geometry_shape', p.id)
    require(all(isfinite(v) for v in (*p.position_m, *p.size_m)) and all(v > 0 for v in p.size_m),
        'ladle_geometry_number', p.id)
    return Bounds(min=xyz(p.position_m[i] - p.size_m[i] / 2 for i in range(3)),
        max=xyz(p.position_m[i] + p.size_m[i] / 2 for i in range(3)))


def boxes_overlap(a: Primitive, b: Footprint) -> bool:
    if abs(a.position_m[1] - b.pose.position[1]) >= (a.size_m[1] + b.size_m[1]) / 2:
        return False
    axes_a = ((cos(a.yaw_rad), -sin(a.yaw_rad)), (sin(a.yaw_rad), cos(a.yaw_rad)))
    axes_b = ((cos(b.pose.yaw_rad), -sin(b.pose.yaw_rad)), (sin(b.pose.yaw_rad), cos(b.pose.yaw_rad)))
    delta = (a.position_m[0] - b.pose.position[0], a.position_m[2] - b.pose.position[2])
    for axis in (*axes_a, *axes_b):
        def dot(v: tuple[float, float]) -> float:
            return v[0] * axis[0] + v[1] * axis[1]
        ra = sum(abs(dot(v)) * size / 2 for v, size in zip(axes_a, (a.size_m[0], a.size_m[2])))
        rb = sum(abs(dot(v)) * size / 2 for v, size in zip(axes_b, (b.size_m[0], b.size_m[2])))
        if abs(dot(delta)) >= ra + rb:
            return False
    return True


def inspect_geometry(source: SourceMeasurement, geometry: tuple[Primitive, ...], lf: Scene) -> Proof:
    native_bed = next((m for m in lf.meshes if m.name == 'lf_rail_bed'), None)
    require(native_bed is not None and source.bed_section_yz_m == native_bed_section(native_bed),
        'ladle_native_bed', 'source-derived flange relief cannot be substituted')
    portal_beds = {LINK + ':portal:hall-carbon-upstream', LINK + ':portal:hall-casting-slab'}
    require(all(p.bed_id == LINK or p.bed_id in portal_beds for p in geometry), 'ladle_geometry_roster', 'foreign bed')
    geometry = tuple(p for p in geometry if p.bed_id == LINK)
    require(len({p.id for p in geometry}) == len(geometry), 'ladle_geometry_roster', 'duplicate primitive')
    require(all(p.bed_id == LINK for p in geometry), 'ladle_geometry_roster', 'foreign bed')
    rails = tuple(p for p in geometry if p.role == 'rail')
    require(len(rails) == 2, 'ladle_rail_roster', 'two actual heads')
    for rail, native in zip(rails, source.rails, strict=True):
        box = primitive_bounds(rail)
        require(abs(box.min[0] - native.lf_bounds_m.max[0]) <= SEAM_TOL
            and abs(box.max[0] - native.cast_bounds_m.min[0]) <= SEAM_TOL, 'ladle_rail_gap', rail.id)
        require(abs(box.max[1] - native.top_m) <= SEAM_TOL and abs(box.min[1]) <= SEAM_TOL,
            'ladle_seam_plane', rail.id)
        require(abs(box.min[2] - native.lf_bounds_m.min[2]) <= SEAM_TOL
            and abs(box.max[2] - native.lf_bounds_m.max[2]) <= SEAM_TOL, 'ladle_gauge', rail.id)
    bed = tuple(p for p in geometry if p.role == 'relieved_bed')
    require(len(bed) == len(source.bed_section_yz_m), 'ladle_bed_relief', 'five source intervals')
    for part, (lo, hi, bottom, top) in zip(bed, source.bed_section_yz_m, strict=True):
        box = primitive_bounds(part)
        require(dist(box.min, (source.bed_start_x_m, bottom, lo)) <= SEAM_TOL
            and dist(box.max, (source.bed_end_x_m, top, hi)) <= SEAM_TOL, 'ladle_bed_relief', part.id)
    ties = sorted((p for p in geometry if p.role == 'tie'), key=lambda p: p.position_m[0])
    require(len(ties) >= 2, 'ladle_support', 'ties')
    bottom = min(s[2] for s in source.bed_section_yz_m)
    zlo, zhi = source.bed_section_yz_m[0][0], source.bed_section_yz_m[-1][1]
    for tie in ties:
        box = primitive_bounds(tie)
        require(abs(box.max[1] - bottom) <= SEAM_TOL and abs(box.min[1] - (bottom - .2)) <= SEAM_TOL
            and abs(box.min[2] - zlo) <= SEAM_TOL and abs(box.max[2] - zhi) <= SEAM_TOL
            and abs(tie.size_m[0] - .3) <= SEAM_TOL, 'ladle_support', tie.id)
    pitches = tuple(b.position_m[0] - a.position_m[0] for a, b in zip(ties, ties[1:]))
    pitch = max(pitches)
    require(min(pitches) >= .3 - SEAM_TOL and pitch <= 1.5 + SEAM_TOL
        and abs(primitive_bounds(ties[0]).min[0] - source.bed_start_x_m) <= SEAM_TOL
        and abs(primitive_bounds(ties[-1]).max[0] - source.bed_end_x_m) <= SEAM_TOL, 'ladle_support', 'span/end bearings')
    ground = tuple(p for p in geometry if p.role == 'ground_bearing')
    require(len(ground) == 1, 'ladle_ground_bearing', 'continuous ground bearing')
    box = primitive_bounds(ground[0])
    require(dist(box.min, (source.bed_start_x_m, bottom - .4, zlo)) <= SEAM_TOL
        and dist(box.max, (source.bed_end_x_m, bottom - .2, zhi)) <= SEAM_TOL,
        'ladle_ground_bearing', ground[0].id)
    require(len(geometry) == len(rails) + len(bed) + len(ties) + 1, 'ladle_geometry_roster', 'outlier geometry')
    events: list[Point] = []
    margins: list[float] = []
    for wheel in source.wheels:
        rail = source.rails[wheel.rail_index]
        wb = wheel.bounds_relative_m
        require(wb.min[2] + 10. <= rail.lf_bounds_m.min[2] and wb.max[2] + 10. >= rail.lf_bounds_m.max[2],
            'ladle_wheel_gauge', wheel.source_id)
        require(abs(wheel.tread_bottom_m - rail.top_m) <= EXPORT_TOL, 'ladle_wheel_plane', wheel.source_id)
        for seam in (rail.lf_bounds_m.max[0], rail.cast_bounds_m.min[0]):
            for offset in (wb.min[0], (wb.min[0] + wb.max[0]) / 2, wb.max[0]):
                center = seam - offset
                require(source.lf_extracted_m[0] <= center <= source.cast_arrival_m[0],
                    'ladle_wheel_seam', wheel.source_id)
                events.append((center, source.seat_y_m, 10.))
        margins.extend((source.lf_extracted_m[0] + wb.min[0] - rail.lf_bounds_m.min[0],
            rail.cast_bounds_m.max[0] - source.cast_arrival_m[0] - wb.max[0]))
    require(min(margins) > 0, 'ladle_wheel_support', 'native terminal support')
    obstacles = tuple((r.lf_bounds_m.min[2], r.lf_bounds_m.max[2], 0., r.top_m) for r in source.rails) + source.bed_section_yz_m
    triangles = 0
    for mesh in lf.meshes:
        if mesh.name not in lf.moving_ids:
            continue
        for triangle in mesh.triangles:
            yz = tuple((mesh.vertices[i][2] + 10., mesh.vertices[i][1]) for i in triangle)
            for lo, hi, lower, upper in obstacles:
                axes = ((1., 0.), (0., 1.), *((-(b[1] - a[1]), b[0] - a[0])
                    for a, b in zip(yz, (*yz[1:], yz[0]))))
                rectangle = ((lo, lower), (lo, upper), (hi, lower), (hi, upper))
                separated = False
                for ax, ay in axes:
                    norm = hypot(ax, ay)
                    if norm == 0:
                        continue
                    a = tuple((z * ax + y * ay) / norm for z, y in yz)
                    b = tuple((z * ax + y * ay) / norm for z, y in rectangle)
                    if min(max(a), max(b)) - max(min(a), min(b)) <= EXPORT_TOL:
                        separated = True
                        break
                require(separated, 'ladle_track_swept_collision', mesh.name)
            triangles += 1
    return Proof(rail_span_m=source.rails[0].cast_bounds_m.min[0] - source.rails[0].lf_bounds_m.max[0],
        bed_span_m=source.bed_end_x_m - source.bed_start_x_m, seam_height_residual_m=0.,
        maximum_tie_pitch_m=pitch, ground_bearing_bottom_m=bottom - .4, wheel_seam_events=tuple(events),
        minimum_wheel_support_margin_m=min(margins), flange_relief_depth_m=-min(s[3] for s in source.bed_section_yz_m),
        cross_section_tested_triangles=triangles)


def world_frame(world: FactoryWorld, source: SourceMeasurement, *, root: Path = ROOT) -> None:
    require((world.units, world.up_axis, world.forward_axis, world.yaw_unit) == ('m', 'Y', '+X', 'rad'),
        'ladle_world_units', 'metres/+Y/+X/radians')
    spatial = spatial_records(world)
    profiles = tuple(p for p in spatial.profiles if p.id == 'ladle-car')
    require(profiles == (registered_draft(root).profile,), 'ladle_aperture_profile', 'exact immutable source profile')
    for owner_id, position in (('LF-A', source.lf_owner_position_m), ('CAST-SLAB', source.cast_owner_position_m)):
        owners = tuple(o for o in world.owners if o.id == owner_id)
        require(len(owners) == 1 and owners[0].pose == Pose(position=position, yaw_rad=0.),
            'ladle_world_registration', owner_id)
        work = tuple(p for p in world.ports if p.owner_id == owner_id and p.socket_id == 'work')
        require(len(work) == 1 and work[0].modes == ('roller',), 'ladle_liquid_solid_port', owner_id)
    halls = {h.id for h in spatial.halls}
    require({'hall-carbon-upstream', 'hall-casting-slab'} <= halls, 'ladle_world_draft', 'source halls')


def sweep_box(source: SourceMeasurement, start_x: float, end_x: float, clearance_m: float = 0.) -> Primitive:
    b = source.loaded_bounds_relative_m
    return Primitive(id='ladle-sweep', role='rail',
        position_m=((start_x + end_x + b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1] + clearance_m) / 2,
            10. + (b.min[2] + b.max[2]) / 2),
        size_m=(end_x - start_x + b.max[0] - b.min[0] + 2 * clearance_m,
            b.max[1] - b.min[1] + clearance_m, b.max[2] - b.min[2] + 2 * clearance_m))


def footprint_bounds(box: Footprint) -> Bounds:
    return bounds(tuple(transform_point(xyz(signs[i] * box.size_m[i] / 2 for i in range(3)), box.pose)
        for signs in product((-1., 1.), repeat=3)))


def portal_geometry(aperture: Aperture) -> tuple[Primitive, ...]:
    wall, hole = aperture.wall_bounds_m, aperture.clear_bounds_m
    openings = (hole, *(o.bounds_m for o in aperture.existing_openings))
    zs = sorted({wall.min[2], wall.max[2], *(v for o in openings for v in (o.min[2], o.max[2]))})
    ys = sorted({wall.min[1], wall.max[1], *(v for o in openings for v in (max(wall.min[1], o.min[1]), o.max[1]))})
    parts: list[Primitive] = []

    def add(label: str, role: Literal['wall', 'jamb', 'header', 'portal_foot'], lo: Point, hi: Point) -> None:
        require(all(hi[i] > lo[i] for i in range(3)), 'ladle_portal_solid', aperture.id + ':' + label)
        parts.append(Primitive(id=aperture.id + ':' + label, bed_id=aperture.id, role=role,
            position_m=xyz((lo[i] + hi[i]) / 2 for i in range(3)), size_m=xyz(hi[i] - lo[i] for i in range(3))))

    for zi, (zlo, zhi) in enumerate(zip(zs, zs[1:])):
        for yi, (ylo, yhi) in enumerate(zip(ys, ys[1:])):
            if any(o.min[2] < (zlo + zhi) / 2 < o.max[2] and o.min[1] < (ylo + yhi) / 2 < o.max[1]
                   for o in openings):
                continue
            add(f'wall:{zi}:{yi}', 'wall', (wall.min[0], ylo, zlo), (wall.max[0], yhi, zhi))
    outer = aperture.wall_face_x_m
    frame_lo, frame_hi = ((outer, outer + .3) if wall.max[0] == outer else (outer - .3, outer))
    for i, (zlo, zhi) in enumerate(((hole.min[2] - .3, hole.min[2]), (hole.max[2], hole.max[2] + .3))):
        add(f'jamb:{i}', 'jamb', (frame_lo, 0., zlo), (frame_hi, hole.max[1], zhi))
        add(f'foot:{i}', 'portal_foot', (frame_lo, -.3, zlo), (frame_hi, 0., zhi))
    add('header', 'header', (frame_lo, hole.max[1], hole.min[2] - .3),
        (frame_hi, hole.max[1] + .4, hole.max[2] + .3))
    return tuple(parts)


def design_apertures(world: FactoryWorld, source: SourceMeasurement, ids: tuple[str, ...], *,
                     root: Path = ROOT) -> tuple[Aperture, ...]:
    spatial = spatial_records(world)
    profiles = tuple(p for p in spatial.profiles if p.id == 'ladle-car')
    require(profiles == (registered_draft(root).profile,), 'ladle_aperture_profile', 'exact immutable source profile')
    clearance = profiles[0].clearance_m
    require(clearance > 0, 'ladle_aperture_profile', 'positive source clearance')
    nodes = {n.id: n for n in world.nodes}
    footprints = {f.id: f for f in world.footprints}
    result: list[Aperture] = []
    b = source.loaded_bounds_relative_m
    zlo = min(10. + b.min[2] - clearance, source.bed_section_yz_m[0][0])
    zhi = max(10. + b.max[2] + clearance, source.bed_section_yz_m[-1][1])
    lower = min(s[2] for s in source.bed_section_yz_m) - .4
    for hall_id, side, face_x in (('hall-carbon-upstream', 1., 307.), ('hall-casting-slab', -1., 467.)):
        hall = next((h for h in spatial.halls if h.id == hall_id), None)
        if hall is None:
            raise WorldContractError('ladle_hall_boundary', hall_id)
        require(hall.footprint_id in footprints, 'ladle_hall_boundary', hall_id)
        hall_box = footprints[hall.footprint_id]
        require(hall_box.pose.yaw_rad == 0. and hall_box.pose.position[0] + side * hall_box.size_m[0] / 2 == face_x,
            'ladle_hall_boundary', hall_id + ':registered face')
        wall_xlo, wall_xhi = sorted((face_x, face_x - side * .3))
        original = footprint_bounds(hall_box)
        wall = Bounds(min=(wall_xlo, 0., original.min[2]), max=(wall_xhi, original.max[1], original.max[2]))
        require(zlo > wall.min[2] + .3 and zhi < wall.max[2] - .3
            and b.max[1] + clearance + .4 < wall.max[1], 'ladle_aperture_size', hall_id)
        preserved: list[PreservedOpening] = []
        for opening in spatial.openings:
            if opening.hall_id != hall_id:
                continue
            require(opening.node_id in nodes, 'ladle_aperture_source_opening', opening.id)
            p = nodes[opening.node_id].position
            if p[0] != face_x:
                continue
            require(opening.mode == 'roller' and opening.profile_ids == ('roller',),
                'ladle_aperture_source_opening', opening.id)
            preserved.append(PreservedOpening(id=str(opening.id), node_id=str(opening.node_id), position_m=p,
                width_m=opening.width_m, height_m=opening.height_m,
                bounds_m=Bounds(min=(wall_xlo, p[1] - opening.height_m / 2, p[2] - opening.width_m / 2),
                    max=(wall_xhi, p[1] + opening.height_m / 2, p[2] + opening.width_m / 2))))
        require(len(preserved) == 1, 'ladle_aperture_source_opening', hall_id + ':one retained original face opening')
        required = Bounds(min=(wall_xlo - .3, lower, zlo), max=(wall_xhi + .3, b.max[1] + clearance, zhi))
        hole = Bounds(min=(wall_xlo, lower - .001, zlo - .001),
            max=(wall_xhi, required.max[1] + .001, zhi + .001))
        aperture = Aperture(id=LINK + ':portal:' + hall_id, hall_id=hall_id, wall_face_x_m=face_x,
            wall_bounds_m=wall, clear_bounds_m=hole, required_bounds_m=required,
            existing_openings=tuple(preserved), source_clearance_m=clearance, source_connection_ids=ids,
            geometry_ids=())
        result.append(aperture.model_copy(update={'geometry_ids': tuple(p.id for p in portal_geometry(aperture))}))
    return tuple(result)


def inspect_apertures(world: FactoryWorld, source: SourceMeasurement, ids: tuple[str, ...],
                      apertures: tuple[Aperture, ...], geometry: tuple[Primitive, ...], *, root: Path = ROOT) -> None:
    expected = design_apertures(world, source, ids, root=root)
    require(apertures == expected, 'ladle_aperture_registration', 'exact source boundary and measured body clearance')
    delivered = tuple(p for p in geometry if p.bed_id != LINK)
    correct = tuple(p for a in expected for p in portal_geometry(a))
    require(len({p.id for p in delivered}) == len(delivered) and {p.id for p in delivered} == {p.id for p in correct},
        'ladle_aperture_roster', 'complete split wall, jamb/header and bearing')
    by_id = {p.id: p for p in delivered}
    for actual in correct:
        require(by_id[actual.id] == actual, 'ladle_aperture_solid', actual.id)
        _ = primitive_bounds(actual)
    for aperture in expected:
        required = aperture.required_bounds_m
        probe = Primitive(id='aperture-source-envelope', role='wall',
            position_m=xyz((required.min[i] + required.max[i]) / 2 for i in range(3)),
            size_m=xyz(required.max[i] - required.min[i] for i in range(3)))
        for part in delivered:
            box = Footprint(id=EntityId('fp:' + part.id), owner_id=EntityId(aperture.hall_id),
                pose=Pose(position=part.position_m, yaw_rad=part.yaw_rad), size_m=part.size_m)
            require(not boxes_overlap(probe, box), 'ladle_aperture_collision', part.id)
        for track in geometry:
            if track.bed_id != LINK:
                continue
            for part in delivered:
                box = Footprint(id=EntityId('fp:' + part.id), owner_id=EntityId(aperture.hall_id),
                    pose=Pose(position=part.position_m, yaw_rad=part.yaw_rad), size_m=part.size_m)
                require(not boxes_overlap(track, box), 'ladle_aperture_track_collision', part.id + ':' + track.id)


def declared_sweeps(world: FactoryWorld) -> tuple[Footprint, ...]:
    spatial = spatial_records(world)
    profiles = {p.id: p for p in spatial.profiles}
    policies = {p.segment_id: p for p in spatial.segment_policies}
    result: list[Footprint] = []
    for segment in world.segments:
        require(segment.id in policies, 'ladle_crossing_policy', str(segment.id))
        for profile_id in policies[segment.id].profile_ids:
            require(profile_id in profiles, 'ladle_crossing_profile', str(profile_id))
            profile = profiles[profile_id]
            require(profile.mode == segment.mode, 'ladle_crossing_mode', str(segment.id))
            for index, (a, b) in enumerate(zip(segment.points, segment.points[1:])):
                length = dist(a, b)
                require(length > 0 and a[1] == b[1], 'ladle_crossing_grade', str(segment.id))
                pose = Pose(position=xyz((a[i] + b[i]) / 2 for i in range(3)),
                    yaw_rad=atan2(-(b[2] - a[2]), b[0] - a[0]))
                for component, size, offset in (
                    ('body', (max(profile.size_m[0], profile.consist_length_m), *profile.size_m[1:]), profile.body_offset_m),
                    ('load', profile.load_size_m, profile.load_offset_m)):
                    center = transform_point((offset[0], offset[1] + profile.clearance_m / 2, offset[2]), pose)
                    result.append(Footprint(id=EntityId(f'sweep:{segment.id}:{profile_id}:{index}:{component}'),
                        owner_id=segment.id, pose=Pose(position=center, yaw_rad=pose.yaw_rad),
                        size_m=(length + size[0] + 2 * profile.clearance_m,
                            size[1] + profile.clearance_m, size[2] + 2 * profile.clearance_m)))
    return tuple(result)


def caster_vessel_path(raw: bytes) -> tuple[Point, ...]:
    glb = Glb.read(raw)
    nodes = tuple(object_value(n) for n in array(glb.document.get('nodes')))
    clips = tuple(object_value(v) for v in array(glb.document.get('animations')))
    require(len(clips) == 1 and clips[0].get('name') == 'CAST_APPROACH_RETURN', 'ladle_cast_clip', 'frozen source')
    channels = tuple(object_value(c) for c in array(clips[0].get('channels')))
    selected = tuple(c for c in channels if object_value(c.get('target')).get('path') == 'translation'
        and nodes[integer(object_value(c.get('target')).get('node'))].get('name') == 'vessel_root')
    require(len(selected) == 1, 'ladle_cast_clip', 'unique vessel track')
    sampler = object_value(array(clips[0].get('samplers'))[integer(selected[0].get('sampler'))])
    require(sampler.get('interpolation', 'LINEAR') == 'LINEAR', 'ladle_cast_clip', 'affine native intervals')
    values = glb.accessor(integer(sampler.get('output')), True)
    require(len(values) == 20, 'ladle_cast_clip', '20 reviewed support stages')
    path: list[Point] = []
    for value in values:
        position = (float(value[0]) + 530., float(value[1]), float(value[2]) + 10.)
        if not path or position != path[-1]:
            path.append(position)
    require(len(path) == 5 and path[0] == (510., 2.130000114440918, 10.)
        and path[1] == (522., 2.130000114440918, 10.), 'ladle_cast_clip', 'true arrival/pickup')
    return tuple(path)


def check_clearance(world: FactoryWorld, source: SourceMeasurement, geometry: tuple[Primitive, ...], *,
                    apertures: tuple[Aperture, ...] = (), root: Path = ROOT) -> tuple[Finding, ...]:
    spatial = spatial_records(world)
    registration = registered_draft(root)
    profiles = tuple(p for p in spatial.profiles if p.id == 'ladle-car')
    require(profiles == (registration.profile,), 'ladle_aperture_profile', 'exact immutable source profile')
    require(len({f.id for f in world.footprints}) == len(world.footprints), 'ladle_footprint_identity', 'duplicate footprint ID')
    if apertures:
        inspect_apertures(world, source, apertures[0].source_connection_ids, apertures, geometry, root=root)
    clearance = registration.profile.clearance_m
    sweep = sweep_box(source, source.lf_extracted_m[0], source.cast_arrival_m[0], clearance)
    footprints = {f.id: f for f in world.footprints}
    findings: list[Finding] = []
    hall_ids = {h.footprint_id for h in spatial.halls}
    for hall in spatial.halls:
        require(hall.footprint_id in footprints, 'ladle_hall_boundary', hall.id)
        box = footprints[hall.footprint_id]
        require(box.pose.yaw_rad == 0., 'ladle_hall_boundary', hall.id + ':yaw')
        for face in (-1., 1.):
            x = box.pose.position[0] + face * box.size_m[0] / 2
            if not source.lf_extracted_m[0] < x < source.cast_arrival_m[0]:
                continue
            wall = box.model_copy(update={'pose': Pose(position=(x, box.pose.position[1], box.pose.position[2]), yaw_rad=0.),
                'size_m': (.00000008, box.size_m[1], box.size_m[2])})
            if boxes_overlap(sweep, wall):
                if any(a.hall_id == hall.id and a.wall_face_x_m == x for a in apertures):
                    continue
                openings = tuple(o for o in spatial.openings if o.hall_id == hall.id)
                findings.append(Finding(kind='hall_wall', reference_id=hall.id + (':exit' if face > 0 else ':entry'),
                    bounds_m=Bounds(min=(x, 0., box.pose.position[2] - box.size_m[2] / 2),
                        max=(x, box.pose.position[1] + box.size_m[1] / 2, box.pose.position[2] + box.size_m[2] / 2)),
                    status='BLOCKED', detail='No designed/verified ladle aperture at z10. Existing openings: '
                        + ','.join(f'{o.id}:mode={o.mode},width={o.width_m},height={o.height_m}' for o in openings)))
    for footprint in world.footprints:
        if footprint.id in hall_ids:
            continue
        hits = boxes_overlap(sweep, footprint)
        foundation = any(boxes_overlap(p, footprint) for p in geometry)
        if hits or foundation:
            local_source = footprint in registration.footprints
            detail = ('Generic station AABB overlaps separately qualified native source; attribution and extent remain pending.'
                if local_source else 'Actual site footprint intersects loaded sweep or new track foundation.')
            p = footprint
            findings.append(Finding(kind='footprint', reference_id=str(p.id),
                bounds_m=footprint_bounds(p),
                status='PENDING' if local_source else 'BLOCKED', detail=detail))
    foundation_box = bounds(tuple(v for p in geometry for v in (primitive_bounds(p).min, primitive_bounds(p).max)))
    foundation_sweep = Primitive(id='ladle-foundation-sweep', role='ground_bearing',
        position_m=xyz((foundation_box.min[i] + foundation_box.max[i]) / 2 for i in range(3)),
        size_m=xyz(foundation_box.max[i] - foundation_box.min[i] for i in range(3)))
    for body in declared_sweeps(world):
        hits = boxes_overlap(sweep, body)
        foundation = boxes_overlap(foundation_sweep, body) and any(boxes_overlap(p, body) for p in geometry)
        if hits or foundation:
            findings.append(Finding(kind='profile_crossing' if hits else 'foundation_crossing',
                reference_id=str(body.id), bounds_m=footprint_bounds(body), status='BLOCKED',
                detail='Existing declared vehicle/load sweep intersects corridor; no reservation or grade separation is proved.'))
    return tuple(findings)


def apply_station_clearance(world: FactoryWorld, root: Path, corridor: LadleCorridor,
                            evidence: EvidenceJson, caster: Scene) -> LadleCorridor:
    module_path = root / 'tools/factory_world/miniature_ladle_station_clearance.py'
    require(sha256(module_path.read_bytes()).hexdigest() == STATION_PROVIDER_SHA,
        'ladle_station_provider_hash', 'independently verified station provider bytes')
    provider = import_module('tools.factory_world.miniature_ladle_station_clearance')
    if not isinstance(provider, StationModule):
        raise WorldContractError('ladle_station_provider', 'canonical station module required')
    raw = evidence.model_dump_json()
    canonical = provider.qualify_ladle_station_clearance(world, root).model_dump_json()
    require(raw == canonical, 'ladle_station_evidence', 'canonical source-bound terminal proof')
    station = station_projection(canonical)
    require(station.world_sha256 == station.corridor_world_sha256 == corridor.world_sha256
        and station.corridor_geometry_ids == tuple(p.id for p in corridor.geometry)
        and station.corridor_geometry_sha256 == sha256(''.join(p.model_dump_json() for p in corridor.geometry).encode()).hexdigest()
        and station.source_connection_ids == corridor.source_connection_ids, 'ladle_station_scope', 'world/geometry/source IDs')
    registration = registered_draft(root)
    require(len(station.terminals) == 2 and {t.owner_id for t in station.terminals} == {'LF-A', 'CAST-SLAB'},
        'ladle_station_scope', 'both exact native terminal owners')
    for terminal in station.terminals:
        require(terminal.footprint_pin.footprint in registration.footprints
            and tuple(f for f in world.footprints if f.id == terminal.footprint_pin.footprint.id) == (terminal.footprint_pin.footprint,)
            and terminal.footprint_pin.world_sha256 == corridor.world_sha256
            and terminal.start_vessel_pose == Pose(position=corridor.source_measurement.lf_extracted_m, yaw_rad=0.)
            and terminal.end_vessel_pose == Pose(position=corridor.source_measurement.cast_arrival_m, yaw_rad=0.)
            and terminal.continuous_distance_m == 267.5
            and terminal.moving_mesh_ids == corridor.source_measurement.same_car_mesh_ids,
            'ladle_station_scope', terminal.owner_id + ':exact footprint and full forward range')
    attributed = {t.footprint_pin.footprint.id for t in station.terminals}
    remaining = tuple(f for f in corridor.clearance if not (
        f.kind == 'footprint' and f.status == 'PENDING' and f.reference_id in attributed))
    require(tuple(f.model_copy(update={'status': 'BLOCKED'}) for f in remaining) == station.remaining_findings,
        'ladle_station_scope', 'unrelated footprint/crossing findings must survive')
    connected = not remaining and station.proven_forward_edge_ids == tuple(e.id for e in corridor.edges if e.direction == 'loaded')
    require((station.geometric_status == 'local_geometric_car_travel_proven') == connected,
        'ladle_station_scope', 'coherent continuous geometric path result')
    meshes = {m.name: m for m in caster.meshes}
    moving_id = 'rear_bogie_wheel1_-2.4000000000000004'
    stationary_id = 'frame_foot_-3_-3.7'
    require(moving_id in meshes and stationary_id in meshes, 'ladle_operational_clearance', 'native witness meshes')
    distance_m, a, b = min((dist(a, b), a, b) for a in meshes[moving_id].vertices for b in meshes[stationary_id].vertices)
    require(0. < distance_m < registration.profile.clearance_m,
        'ladle_operational_clearance', 'actual native upper-bound witness below original policy')
    witness = OperationalClearanceWitness(moving_mesh_id=moving_id, stationary_mesh_id=stationary_id,
        moving_point_m=(a[0] + 530., a[1], a[2] + 10.), stationary_point_m=(b[0] + 530., b[1], b[2] + 10.),
        measured_distance_m=distance_m, source_policy_minimum_m=registration.profile.clearance_m)
    module_source = SourceHash(path='tools/factory_world/miniature_ladle_station_clearance.py',
        resolved_path=str(module_path), sha256=sha256(module_path.read_bytes()).hexdigest())
    qualification = StationQualification(world_sha256=corridor.world_sha256,
        corridor_geometry_sha256=station.corridor_geometry_sha256,
        station_evidence_sha256=sha256(canonical.encode()).hexdigest(),
        station_module_sha256=module_source.sha256, proven_forward_edge_ids=station.proven_forward_edge_ids,
        terminals=tuple(TerminalQualification(owner_id=t.owner_id, footprint=t.footprint_pin.footprint,
            qualified_swept_bounds_m=t.footprint_pin.qualified_swept_bounds_m,
            attributed_intersection_bounds_m=t.footprint_pin.attributed_intersection_bounds_m,
            start_vessel_pose=t.start_vessel_pose, end_vessel_pose=t.end_vessel_pose,
            source_sha256=t.source_sha256, moving_mesh_ids=t.moving_mesh_ids,
            stationary_mesh_count=len(t.stationary_mesh_ids), continuous_distance_m=t.continuous_distance_m)
            for t in station.terminals), geometric_path_connected=connected, operational_clearance_witness=witness)
    removed: set[str] = {'LF_registration_approval'} | ({'site_footprint_attribution_and_crossings'} if connected else set())
    gates = tuple(dict.fromkeys((*tuple(g for g in corridor.pending_gates if g not in removed),
        *station.pending_gates, 'operational_clearance_pending')))
    sources = tuple({(s.resolved_path, s.sha256): s for s in (*corridor.sources, *station.sources, module_source)}.values())
    return corridor.model_copy(update={'station_qualification': qualification, 'clearance': remaining,
        'geometric_status': 'continuous_geometric_path_proven' if connected else 'station_qualified_geometry_blocked_site',
        'source_measurement': corridor.source_measurement.model_copy(update={'lf_registration': 'source_registered_draft_design'}),
        'pending_gates': gates, 'sources': sources})


def build_ladle_corridor(world: FactoryWorld, root: Path, *, station_clearance: EvidenceJson | None = None) -> LadleCorridor:
    """Return a JSON-compatible rail overlay; wall clearance and operations fail closed."""
    sources = verified_sources(root)
    lf = decode_scene((root / LF / 'extracted.glb').read_bytes(), 'lf-a-ladle-car-source-v2')
    caster = decode_scene((root / CAST / 'CAST_APPROACH_RETURN.glb').read_bytes(), 'miniature-ladle-transfer')
    source = measure_sources(lf, caster, (root / LF / 'source-geometry.json').read_bytes())
    world_frame(world, source, root=root)
    registration = registered_draft(root)
    sources = (*sources, registration.source)
    registry = json_object((root / 'shared/coverage-registry.json').read_bytes())
    inventory = object_value(registry.get('observed_inventory'))
    ids = tuple(str(c['id']) for raw in array(inventory.get('compiled_connections'))
        if (c := object_value(raw)).get('from_equipment_id') == 'LF-A' and c.get('to_equipment_id') == 'CAST-SLAB')
    require(len(ids) == len(set(ids)) == 10, 'ladle_source_connections', 'exact LF-A -> CAST-SLAB')
    track_geometry = create_geometry(source)
    proof = inspect_geometry(source, track_geometry, lf)
    baseline = check_clearance(world, source, track_geometry, root=root)
    apertures = design_apertures(world, source, ids, root=root)
    geometry = (*track_geometry, *(p for a in apertures for p in portal_geometry(a)))
    clearance = check_clearance(world, source, geometry, apertures=apertures, root=root)
    b = source.loaded_bounds_relative_m
    stations = (242.5, 307. - b.max[0] - .001, 307. - b.min[0] + .001,
        467. - b.max[0] - .001, 467. - b.min[0] + .001, 510.)
    nodes = tuple(Node(id=f'{PREFIX}n:{i}', position_m=(x, source.seat_y_m, 10.)) for i, x in enumerate(stations))
    endpoints: tuple[tuple[str, Literal['extracted', 'arrival'], Node, str, Point], ...] = (
        ('LF-A', 'extracted', nodes[0], 'lf-a-ladle-car-source-v2', (12., source.seat_y_m, 0.)),
        ('CAST-SLAB', 'arrival', nodes[-1], 'CAST_APPROACH_RETURN', (-20., source.seat_y_m, 0.)))
    ports = tuple(Port(id=PREFIX + 'p:' + owner + ':' + role, owner_id=owner, socket_id=role,
        node_id=node.id, position_m=node.position_m, source_asset_id=asset, source_socket_id=role,
        source_local_m=local, role=role) for owner, role, node, asset, local in endpoints)
    edges: list[Edge] = []
    for i, (a, z) in enumerate(zip(nodes, nodes[1:])):
        local_sweep = sweep_box(source, a.position_m[0], z.position_m[0], apertures[0].source_clearance_m)
        local_track = Bounds(min=(max(251., a.position_m[0] + b.min[0]), proof.ground_bearing_bottom_m, 5.),
            max=(min(498., z.position_m[0] + b.max[0]), max(r.top_m for r in source.rails), 15.))
        blocked = tuple(f.reference_id for f in clearance if f.status == 'BLOCKED' and
            any(all(min(probe.max[j], f.bounds_m.max[j]) >= max(probe.min[j], f.bounds_m.min[j])
                for j in range(3)) for probe in (primitive_bounds(local_sweep), local_track)))
        status = 'blocked' if blocked else 'registered_rail_geometry'
        directions: tuple[tuple[Literal['loaded', 'empty_return'], Node, Node], ...] = (
            ('loaded', a, z), ('empty_return', z, a))
        for direction, start, end in directions:
            edges.append(Edge(id=f'{LINK}:{direction}:{i}', from_node_id=start.id, to_node_id=end.id,
                points_m=(start.position_m, end.position_m), length_m=dist(start.position_m, end.position_m),
                direction=direction, geometric_status=status, obstruction_ids=blocked))
    native_legs = (
        NativeLeg(id='lf-a-ladle-car-source-v2:home-extracted', source_path=LF + 'source-geometry.json',
            from_role='LF_work', to_role='LF_extracted', start_m=(230.5, source.seat_y_m, 10.), end_m=source.lf_extracted_m,
            points_m=((230.5, source.seat_y_m, 10.), source.lf_extracted_m)),
        NativeLeg(id='CAST_APPROACH_RETURN:arrival-pickup', source_path=CAST + 'CAST_APPROACH_RETURN.glb',
            from_role='CAST_arrival', to_role='CAST_pickup', start_m=source.cast_arrival_m, end_m=(522., source.seat_y_m, 10.),
            points_m=(source.cast_arrival_m, (522., source.seat_y_m, 10.))))
    caster_path = caster_vessel_path((root / CAST / 'CAST_APPROACH_RETURN.glb').read_bytes())
    native_legs = (*native_legs, NativeLeg(id='CAST_APPROACH_RETURN:pickup-stand',
        source_path=CAST + 'CAST_APPROACH_RETURN.glb', from_role='CAST_pickup', to_role='CAST_stand',
        start_m=caster_path[1], end_m=caster_path[-1], points_m=caster_path[1:]))
    result = LadleCorridor(world_sha256=sha256(world.model_dump_json().encode()).hexdigest(), sources=sources,
        clearance_checked_footprints=len(world.footprints), clearance_checked_segments=len(world.segments),
        source_connection_ids=ids, source_measurement=source, nodes=nodes, ports=ports, edges=tuple(edges),
        endpoint_overrides=tuple(EndpointOverride(owner_id=p.owner_id, socket_id=p.socket_id, role=p.role,
            source_connection_ids=ids, port_id=p.id) for p in ports), geometry=geometry, proof=proof,
        clearance=clearance, baseline_clearance=baseline, apertures=apertures, native_legs=native_legs,
        pending_gates=('new_ladle_aperture_structure_and_site_approval', 'site_footprint_attribution_and_crossings', 'LF_registration_approval',
            'liquid_work_to_extracted_and_arrival_to_stand_custody', 'empty_same_car_reverse_custody',
            'fixture_100000kg_exceeds_LF_60000kg', 'tare_gross_axle_reactions_braking_and_ground_capacity',
            'motive_power_dynamic_reservations_and_fleet_control'),
        limitations=('Only the exact 10 LF-A -> CAST-SLAB source references use this new corridor.',
            'LF and CAST local source identities remain independent; geometric equality does not establish custody.',
            'Native GLB bounds have up to 3 micrometres export residual; new rail seam heights use exact distinct native planes.',
            'New buried bearing and ties are a geometric load path, with excavation/soil/structural capacity pending.',
            'New 0.3m hall faces and framed ladle holes are explicit design solids; original roller holes and blocked baseline are retained.',
            'Apertures qualify only this measured 58-mesh source car with the declared clearance; generic fleet geometry is not admitted.',
            'Old z-80/y4 parking trunk is unrelated. Solid CAST output is never liquid ingress.',
            'Empty reverse edges prove rail geometry only; native CAST unloading and return are separate local evidence.'))
    if station_clearance is None:
        return result
    return apply_station_clearance(world, root, result, station_clearance, caster)
