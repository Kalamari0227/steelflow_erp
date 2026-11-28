from hashlib import sha256
import json

from app.operations.world_contract import FactoryWorld, parse_world
from app.operations.world_types import Id, require
from tools.qa.coverage_models import Registry
from .miniature_contacts import receiver_diagnostics
from .miniature_receiver_models import PinnedDocument, ReceiverAlignment, ReceiverDocuments
from .miniature_reconciliation_models import (
    EndpointDisposition, EndpointGeometry, EndpointMapping, HardwareReconciliation,
    HardwareRequestDisposition, LegacyHardwareMatrix, MissingEndpoint,
    PresentEndpoint, ReceiverSourceRole,
)
from .miniature_reconciliation_validation import (
    validate_connection_identity, validate_receiver_membership, validate_request_metadata,
)


def endpoint_geometry(world: FactoryWorld, identity: Id) -> EndpointGeometry:
    port = next(port for port in world.ports if port.id == identity)
    owner = next(owner for owner in world.owners if owner.id == port.owner_id)
    socket = next(socket for socket in owner.sockets if socket.id == port.socket_id)
    node = next(node for node in world.nodes if node.id == port.node_id)
    return EndpointGeometry(port_id=port.id, owner_id=owner.id, socket_id=socket.id,
        node_id=node.id, owner_pose=owner.pose, local_pose=socket.pose,
        world_position_m=node.position, modes=port.modes,
        incident_segment_ids=tuple(segment.id for segment in world.segments
            if node.id in (segment.from_node_id, segment.to_node_id)))


def legacy_requests(document: PinnedDocument, world_document: PinnedDocument) -> tuple[LegacyHardwareMatrix, FactoryWorld]:
    matrix = LegacyHardwareMatrix.model_validate_json(document.verified('legacy'))
    raw = world_document.verified('legacy_world')
    require(matrix.input_raw_sha256 == world_document.expected_sha256,
        'reconciliation_legacy_world', 'raw and parsed world hashes')
    world = parse_world(raw)
    require(matrix.world_sha256 == sha256(world.model_dump_json().encode()).hexdigest(),
        'reconciliation_legacy_world', 'raw and parsed world hashes')
    require(world.spatial is not None, 'spatial_required', 'legacy')
    expected = {reach.id: reach for reach in world.spatial.crane_reaches}
    require(len(matrix.rows) == matrix.reach_count == len(expected) == 230 and
        len({row.reach_id for row in matrix.rows}) == len(matrix.rows) and
        {row.reach_id for row in matrix.rows} == set(expected),
        'reconciliation_legacy_coverage', '230 original requests')
    for row in matrix.rows:
        reach = expected[row.reach_id]
        require(row.owner_id == reach.owner_id and row.pick_port_ids == reach.pick_port_ids and
            row.drop_port_ids == reach.drop_port_ids, 'reconciliation_legacy_request', row.reach_id)
    return matrix, world


def disposition(endpoints: tuple[EndpointMapping, ...]) -> EndpointDisposition:
    present = sum(endpoint.candidate is not None for endpoint in endpoints)
    if present == 0:
        return 'absent'
    if present == len(endpoints):
        return 'all_present'
    return 'partly_present'


def reconcile_hardware_requests(documents: ReceiverDocuments, alignments: tuple[ReceiverAlignment, ...],
        legacy_world: PinnedDocument) -> HardwareReconciliation:
    """Preserve every old hardware request without admitting a new custody edge."""
    matrix, old = legacy_requests(documents.legacy, legacy_world)
    registry = Registry.model_validate_json(documents.registry.verified('registry'))
    validate_receiver_membership(old, registry)
    validate_request_metadata(matrix, old, registry)
    receivers = receiver_diagnostics(documents, alignments)
    validate_connection_identity(old, registry, receivers)
    require(receivers.legacy_raw_world_sha256 == matrix.input_raw_sha256 and
        receivers.legacy_parsed_world_sha256 == matrix.world_sha256 and
        dict(receivers.input_sha256) == {name: getattr(documents, name).expected_sha256
            for name in ('draft', 'registry', 'report', 'manifest', 'approval', 'legacy')},
        'reconciliation_receiver_inputs', 'exact receiver documents')
    draft = parse_world(documents.draft.verified('draft'))
    require(draft.spatial is not None, 'spatial_required', 'draft')
    ports = {port.id: port for port in draft.ports}
    owners = {owner.id for owner in draft.owners}
    reaches = {reach.id for reach in draft.spatial.crane_reaches}
    roles = {}
    for receiver in receivers.receivers:
        identity = 'reach:station-crane:ladle:' + receiver.receiver_id
        require(receiver.legacy_receiver_request_id == identity,
            'reconciliation_receiver_role', receiver.receiver_id)
        request = next(request for request in matrix.rows if request.reach_id == identity)
        require({connection.product_id for connection in receiver.connections} == set(request.product_ids)
            and len(receiver.connections) == len(request.product_ids),
            'reconciliation_receiver_coverage', receiver.receiver_id)
        roles[identity] = ReceiverSourceRole(receiver_id=receiver.receiver_id,
            asset_sha256=receiver.source_asset_sha256,
            connection_ids=tuple(connection.id for connection in receiver.connections),
            physical_issue=receiver.physical_issue,
            approach_start_connected=receiver.approach_start_connected)
    rows = []
    old_endpoints = set()
    present_endpoints = set()
    for request in matrix.rows:
        def mapped(identities: tuple[Id, ...]) -> tuple[EndpointMapping, ...]:
            result: list[EndpointMapping] = []
            for identity in identities:
                original = endpoint_geometry(old, identity)
                old_endpoints.add(identity)
                if identity not in ports:
                    result.append(MissingEndpoint(legacy_port_id=identity, legacy=original))
                    continue
                current = endpoint_geometry(draft, identity)
                require((current.owner_id, current.socket_id) == (original.owner_id, original.socket_id),
                    'reconciliation_endpoint_identity', identity)
                present_endpoints.add(identity)
                result.append(PresentEndpoint(legacy_port_id=identity, legacy=original, candidate=current))
            return tuple(result)
        pick, drop = mapped(request.pick_port_ids), mapped(request.drop_port_ids)
        reasons = ['continuous_source_contact_and_world_path_unqualified']
        if request.owner_id not in owners:
            reasons.append('legacy_crane_owner_absent')
        if request.reach_id not in reaches:
            reasons.append('candidate_reach_absent')
        if any(endpoint.candidate is None for endpoint in (*pick, *drop)):
            reasons.append('original_endpoint_missing')
        role = roles.get(request.reach_id)
        if role is not None:
            reasons.append('receiver_source_only_not_LF_or_world_admission')
        rows.append(HardwareRequestDisposition(reach_id=request.reach_id,
            legacy_owner_id=request.owner_id, endpoint_disposition=disposition((*pick, *drop)),
            candidate_crane_owner_present=request.owner_id in owners,
            candidate_reach_present=request.reach_id in reaches,
            pick=pick, drop=drop, product_ids=request.product_ids,
            requirement_ids=request.requirement_ids, transported_forms=request.transported_forms,
            receiver_source_role=role, pending_reasons=tuple(reasons)))
    alignment_raw = json.dumps([alignment.model_dump(mode='json') for alignment in alignments],
        sort_keys=True, separators=(',', ':')).encode()
    return HardwareReconciliation(
        input_sha256=(*receivers.input_sha256, ('legacy_world', legacy_world.expected_sha256),
            ('alignments', sha256(alignment_raw).hexdigest())), receiver_alignments=alignments,
        legacy_parsed_world_sha256=matrix.world_sha256, rows=tuple(rows),
        legacy_endpoint_count=len(old_endpoints), candidate_endpoint_count=len(present_endpoints),
        candidate_crane_owner_count=sum(row.candidate_crane_owner_present for row in rows),
        candidate_reach_count=len(reaches))
