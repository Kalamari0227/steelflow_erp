from typing import Annotated, Literal

from pydantic import Field

from app.operations.world_types import Id, Modes, Point, Pose, Record
from .miniature_receiver_models import Digest, PhysicalIssue, Projection, ReceiverAlignment


class LegacyHardwareRequest(Projection):
    reach_id: Id
    owner_id: Id
    status: Literal['PENDING']
    pick_port_ids: Annotated[tuple[Id, ...], Field(min_length=1)]
    drop_port_ids: Annotated[tuple[Id, ...], Field(min_length=1)]
    product_ids: tuple[Id, ...]
    requirement_ids: tuple[Id, ...]
    transported_forms: tuple[str, ...]
    compiled_step_ids: tuple[Id, ...]


class LegacyHardwareMatrix(Projection):
    rows: tuple[LegacyHardwareRequest, ...]
    reach_count: int
    input_raw_sha256: Digest
    world_sha256: Digest


class EndpointGeometry(Record):
    port_id: Id
    owner_id: Id
    socket_id: Id
    node_id: Id
    owner_pose: Pose
    local_pose: Pose
    world_position_m: Point
    modes: Modes
    incident_segment_ids: tuple[Id, ...]


class PresentEndpoint(Record):
    status: Literal['present'] = 'present'
    legacy_port_id: Id
    legacy: EndpointGeometry
    candidate: EndpointGeometry
    missing_reason: None = None


class MissingEndpoint(Record):
    status: Literal['missing'] = 'missing'
    legacy_port_id: Id
    legacy: EndpointGeometry
    candidate: None = None
    missing_reason: Literal['exact_port_id_absent'] = 'exact_port_id_absent'


EndpointMapping = Annotated[PresentEndpoint | MissingEndpoint, Field(discriminator='status')]
EndpointDisposition = Literal['all_present', 'partly_present', 'absent']


class ReceiverSourceRole(Record):
    scope: Literal['source_receiver_only'] = 'source_receiver_only'
    receiver_id: Id
    asset_sha256: Digest
    connection_ids: tuple[Id, ...]
    physical_issue: PhysicalIssue | None
    approach_start_connected: bool
    root_binding_status: Literal['CANDIDATE'] = 'CANDIDATE'


class HardwareRequestDisposition(Record):
    reach_id: Id
    legacy_owner_id: Id
    status: Literal['PENDING'] = 'PENDING'
    endpoint_disposition: EndpointDisposition
    candidate_crane_owner_present: bool
    candidate_reach_present: bool
    pick: tuple[EndpointMapping, ...]
    drop: tuple[EndpointMapping, ...]
    product_ids: tuple[Id, ...]
    requirement_ids: tuple[Id, ...]
    transported_forms: tuple[str, ...]
    receiver_source_role: ReceiverSourceRole | None
    pending_reasons: tuple[str, ...]


class HardwareReconciliation(Record):
    schema_version: Literal[1] = 1
    status: Literal['PENDING_HARDWARE_CONTACTS'] = 'PENDING_HARDWARE_CONTACTS'
    input_sha256: tuple[tuple[str, Digest], ...]
    receiver_alignments: tuple[ReceiverAlignment, ...]
    legacy_parsed_world_sha256: Digest
    rows: tuple[HardwareRequestDisposition, ...]
    legacy_endpoint_count: int
    candidate_endpoint_count: int
    candidate_crane_owner_count: int
    candidate_reach_count: int
    path_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
