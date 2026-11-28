from typing import Annotated, Literal
from hashlib import sha256

from pydantic import BaseModel, ConfigDict, Field
from app.operations.world_types import Number, Point, Pose, Record, require

Digest = Annotated[str, Field(strict=True, pattern=r'^[0-9a-f]{64}$')]


class PinnedDocument(Record):
    raw: Annotated[bytes, Field(strict=True)]
    expected_sha256: Digest

    def verified(self, identity: str) -> bytes:
        require(sha256(self.raw).hexdigest() == self.expected_sha256, 'receiver_input_hash', identity)
        return self.raw


class ReceiverDocuments(Record):
    draft: PinnedDocument
    registry: PinnedDocument
    report: PinnedDocument
    manifest: PinnedDocument
    approval: PinnedDocument
    legacy: PinnedDocument


class ReceiverAlignment(Record):
    owner_id: str
    receiver_id: str
    asset_sha256: Digest
    owner_from_receiver_root: Pose
    units: Literal['m'] = 'm'
    physical_scale: Annotated[float, Field(strict=True, ge=1, le=1)] = 1.0
    role: Literal['liquid_receiver'] = 'liquid_receiver'
    source_approach_points: tuple[Point, ...] = ()


class Projection(BaseModel):
    model_config = ConfigDict(frozen=True, extra='ignore', strict=True, allow_inf_nan=False)


class Contact(Projection):
    upper: str
    lower: str
    upper_normal: Point
    lower_normal: Point
    gap_m: Number


class SourceState(Projection):
    frame: Number
    vessel_position_m: Point
    supports: tuple[Contact, ...]
    gate_opening_m: Number


class SourceJoint(Projection):
    name: str
    lower_m: Point
    upper_m: Point
    axis: Point


class SurfaceBounds(Projection):
    lower: Point
    upper: Point


class SourceSurface(Projection):
    name: str
    bounds_relative_to_vessel_m: SurfaceBounds


class Aperture(Projection):
    center_x: Number
    center_z: Number
    lip_y: Number
    outlet_above_lip_m: Number


class NativeReceiver(Projection):
    receiver: str
    receiver_sha256: Digest
    receiver_root_position_m: Point
    target_vessel_root_receiver_local_m: Point
    receiver_aperture: Aperture
    support_states: tuple[SourceState, ...]
    joint_ranges: tuple[SourceJoint, ...]
    vessel_local_surfaces: tuple[SourceSurface, ...]


class NativeReport(Projection):
    scope: Literal['source_geometry_only']
    coordinate_frame: Literal['metres, Y up, +X forward, physical scale 1']
    receivers: dict[str, NativeReceiver]
    external_inputs_sha256: dict[str, Digest]
    source_hashes: dict[str, Digest]


class SourceFile(Projection):
    path: str
    after_sha256: Digest


class FrozenManifest(Projection):
    source_changes: tuple[SourceFile, ...]
    raw_inputs_sha256: dict[str, Digest]


class Proof(Projection):
    path: str
    sha256: Digest


class ApprovalRelease(Projection):
    manifest_sha256: Digest


class ApprovalProofs(Projection):
    artifactRefs: tuple[Proof, ...]


class SourceApproval(Projection):
    kind: Literal['Task11R4IndependentSourceUnit']
    verdict: Literal['confirmed']
    release: ApprovalRelease
    manualQa: ApprovalProofs


class LegacyRequest(Projection):
    reach_id: str
    owner_id: str
    status: Literal['PENDING']


class LegacyMatrix(Projection):
    rows: tuple[LegacyRequest, ...]
    reach_count: int
    world_sha256: Digest
    input_raw_sha256: Digest
    source_sha256: dict[str, Digest]


class LiquidConnection(Record):
    id: str
    product_id: str
    source_step_id: str
    receiver_step_id: str
    source_owner_id: Literal['LF-A']
    receiver_owner_id: str
    source_output_form: Literal['LIQUID_STEEL']
    receiver_input_form: Literal['LIQUID_STEEL']


class PhysicalIssue(Record):
    code: str
    reference: str
    segment_id: str
    footprint_id: str | None
    interference_witness_m: Point | None
    interference_witness_basis: Literal['trajectory_reference_point_inside_original_footprint',
        'conservative_envelope_hit_no_verified_inside_point', 'not_a_footprint_hit'] = 'not_a_footprint_hit'
    profile_id: str
    mode: Literal['ladle'] = 'ladle'


class MappedSurface(Record):
    name: str
    world_corners_m: tuple[Point, ...]


class MappedState(Record):
    frame: Number
    vessel_world_m: Point
    support_pairs: tuple[tuple[str, str], ...]
    upper_normals_world: tuple[Point, ...]
    lower_normals_world: tuple[Point, ...]
    surfaces: tuple[MappedSurface, ...]


class ReceiverDiagnostic(Record):
    receiver_id: str
    source_asset_sha256: Digest
    legacy_receiver_request_id: str
    connections: tuple[LiquidConnection, ...]
    source_from_receiver_root: Pose
    owner_from_receiver_root: Pose
    world_from_source: Pose
    source_from_world: Pose
    world_lip_m: Point
    world_target_vessel_m: Point
    world_car_vessel_m: Point
    world_track_datum_m: Point
    roller_work_m: Point
    mapped_states: tuple[MappedState, ...]
    local_joint_ranges: tuple[SourceJoint, ...]
    joint_axes_world: tuple[Point, ...]
    physical_issue: PhysicalIssue | None
    approach_start_connected: bool
    root_binding_status: Literal['CANDIDATE'] = 'CANDIDATE'
    pending_reasons: tuple[str, ...]


class ReceiverDiagnostics(Record):
    receivers: tuple[ReceiverDiagnostic, ...]
    input_sha256: tuple[tuple[str, Digest], ...]
    legacy_reach_count: int
    legacy_raw_world_sha256: Digest
    legacy_parsed_world_sha256: Digest
    legacy_source_paths: tuple[str, ...]
    current_contact_source_paths: tuple[str, ...]
    draft_reach_count: int
    world_publications: Literal[0] = 0
    path_admitted: Literal[False] = False
