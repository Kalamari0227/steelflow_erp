from app.operations.world_contract import FactoryWorld
from app.operations.world_types import require
from tools.qa.coverage_models import Registry
from .miniature_receiver_models import ReceiverDiagnostics
from .miniature_reconciliation_models import LegacyHardwareMatrix


def validate_connection_identity(world: FactoryWorld, registry: Registry,
        receivers: ReceiverDiagnostics) -> None:
    require(world.spatial is not None, 'spatial_required', 'legacy connection identity')
    for receiver in receivers.receivers:
        for connection in receiver.connections:
            code, reference = 'reconciliation_connection_identity', connection.id
            coverage = [row for row in world.spatial.coverage
                if row.kind == 'connection' and row.source_id == connection.id]
            require(len(coverage) == 1, code, reference)
            original = coverage[0]
            source_ports = [port for port in world.ports
                if port.owner_id == connection.source_owner_id and port.socket_id == 'work']
            receiver_ports = [port for port in world.ports
                if port.owner_id == connection.receiver_owner_id and port.socket_id == 'work']
            require(len(source_ports) == len(receiver_ports) == 1, code, reference)
            source_port, receiver_port = source_ports[0], receiver_ports[0]
            require(original.product_ids == (connection.product_id,) and original.owner_id == 'LF-A'
                and original.socket_id == 'work' and connection.source_owner_id == 'LF-A'
                and original.port_ids == (source_port.id, receiver_port.id), code, reference)
            for port in (source_port, receiver_port):
                owners = [owner for owner in world.owners if owner.id == port.owner_id]
                require(len(owners) == 1 and any(socket.id == port.socket_id
                    for socket in owners[0].sockets), code, reference)
            edges = [edge for edge in registry.observed_inventory.compiled_connections
                if edge.id == connection.id]
            require(len(edges) == 1, code, reference)
            edge = edges[0]
            require(edge.product_id == connection.product_id
                and edge.from_equipment_id == source_port.owner_id
                and edge.to_equipment_id == receiver_port.owner_id, code, reference)
            sources = [step for step in registry.observed_inventory.compiled_steps
                if step.product_id == connection.product_id and step.ordinal == edge.ordinal - 1]
            destinations = [step for step in registry.observed_inventory.compiled_steps
                if step.product_id == connection.product_id and step.ordinal == edge.ordinal]
            require(len(sources) == len(destinations) == 1, code, reference)
            source, destination = sources[0], destinations[0]
            require(source.id == connection.source_step_id and destination.id == connection.receiver_step_id
                and source.equipment_id == source_port.owner_id
                and destination.equipment_id == receiver_port.owner_id, code, reference)
            for step, port in ((source, source_port), (destination, receiver_port)):
                provenance = [row for row in world.spatial.coverage
                    if row.kind == 'compiled_step' and row.source_id == step.id]
                require(len(provenance) == 1, code, reference)
                original_step = provenance[0]
                require(original_step.product_ids == (connection.product_id,)
                    and original_step.owner_id == port.owner_id and original_step.socket_id == 'work'
                    and original_step.port_ids == (port.id,), code, reference)


def validate_receiver_membership(world: FactoryWorld, registry: Registry) -> None:
    require(world.spatial is not None, 'spatial_required', 'legacy receiver membership')
    for identity in ('CAST-SLAB', 'CAST-BLOOM', 'CAST-BILLET'):
        expected = [row for row in world.spatial.coverage
            if row.owner_id == identity and row.kind == 'compiled_step']
        actual = [row for row in registry.observed_inventory.compiled_steps if row.equipment_id == identity]
        require({row.source_id for row in expected} == {row.id for row in actual}
            and len(actual) == len(expected)
            and {product for row in expected for product in row.product_ids} == {row.product_id for row in actual},
            'reconciliation_receiver_coverage', identity)


def validate_request_metadata(matrix: LegacyHardwareMatrix, world: FactoryWorld, registry: Registry) -> None:
    require(world.spatial is not None, 'spatial_required', 'legacy request metadata')
    ports = {port.id: port for port in world.ports}
    for request in matrix.rows:
        owners = {ports[identity].owner_id for identity in (*request.pick_port_ids, *request.drop_port_ids)}
        bindings = [row for row in world.spatial.coverage if row.owner_id in owners and row.kind != 'asset_kind']
        steps = [row for row in registry.observed_inventory.compiled_steps if row.equipment_id in owners]
        products = tuple(sorted({row.product_id for row in steps} | {product for row in bindings for product in row.product_ids}))
        forms = tuple(sorted({form for row in steps for form in (row.input_form, row.output_form)}))
        requirements = tuple(sorted({row.source_id for row in bindings}))
        code = 'reconciliation_receiver_role' if request.reach_id.startswith('reach:station-crane:ladle:CAST-') else 'reconciliation_legacy_metadata'
        require(request.product_ids == products and request.transported_forms == forms and
            request.requirement_ids == requirements and len(request.compiled_step_ids) == len(steps) and
            set(request.compiled_step_ids) == {row.id for row in steps}, code, request.reach_id)
