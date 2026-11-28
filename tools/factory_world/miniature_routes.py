"""Project retained route identities onto actual metre-based draft graph segments."""
from collections import defaultdict
from dataclasses import dataclass, field
from hashlib import sha256
from itertools import product
from pathlib import Path
from typing import Final, Literal, assert_never

from app.operations.catalog import OperationRoute, load_catalog
from app.operations.layout import FactoryLayout, load_factory_layout
from app.operations.miniature_route_topology import (
    AggregateSourceBinding, Bounds, DirectedTopology, MiniatureRouteTopology, SourceIdentity, SourceProvider, TopologyAdmission,
    TopologyArea, TopologyBranch, TopologyEdge, TopologyFootprint, TopologyGap,
    TopologyNode, TopologyOwner, TopologyPort, TopologyRoute, TopologyStage,
    TopologySummary, TopologyTransition, Traversal, parse_route_topology,
)
from app.operations.route_entry_policy import StockPolicy, load_stock_policy
from app.operations.motion_bindings import FORM_FAMILIES
from app.operations.world_contract import FactoryWorld, parse_world
from app.operations.world_geometry import transform_point
from app.operations.world_layout_policy import (
    OPTIONAL_EXIT_BRANCHES, RECEIPT_ENTRIES, REQUIRED_CONNECTION_MODES,
)
from app.operations.world_types import Mode, Point, Pose, require
from tools.factory_world.miniature_layout import draft_miniature, miniature_profile
from tools.factory_world.miniature_roller_links import RollerLinks, build_roller_links
from tools.factory_world.miniature_route_loads import build_route_loads
from tools.factory_world.miniature_raw_corridor import RawCorridor, build_raw_corridor
from tools.factory_world.miniature_route_sources import bind_source_inputs, source_coverage
from tools.factory_world.miniature_road_stations import RoadStations, build_road_stations
from tools.factory_world.miniature_east_route import EastRoute, build_east_route
from tools.factory_world.miniature_ladle_corridor import LadleCorridor, build_ladle_corridor
from tools.factory_world.miniature_ladle_station_clearance import qualify_ladle_station_clearance
from tools.factory_world.miniature_route_physical import build_physical_decks
from tools.factory_world.scope_paths import SCOPE_OWNER
from tools.qa.coverage import parse_registry
from tools.qa.coverage_models import Registry

MODE_FROM_PATH: Final[dict[str, Mode]] = {
    'flatbed': 'road', 'hot_metal_car': 'hot_metal', 'ladle_car': 'ladle',
    'roller': 'roller', 'ship': 'sea',
}
PROFILE_FOR_MODE: Final[dict[Mode, str]] = {
    'road': 'truck', 'rail': 'railcar', 'hot_metal': 'torpedo', 'ladle': 'ladle-car',
    'roller': 'roller', 'conveyor': 'conveyor', 'sea': 'ship',
}
PROJECTION_ROOT: Final = Path(__file__).resolve().parents[2]
PENDING_CHECKS: Final = ('source_hardware_contact', 'rated_load', 'clearance', 'dynamic_reservation')
SOURCE_FILES: Final = (
    'shared/factory-world-v2.json', 'shared/factory-layout.json', 'shared/coverage-registry.json',
    'shared/asset-requirements.json', 'backend/app/data/journey_products.json',
    'backend/app/data/operations_routes.json', 'backend/app/data/factory_stock_policy_v1.json',
    'backend/app/operations/catalog.py', 'backend/app/operations/layout.py',
    'backend/app/operations/route_entry_policy.py', 'backend/app/operations/world_layout_policy.py',
    'backend/app/operations/miniature_route_topology.py',
    'tools/factory_world/miniature_routes.py', 'tools/factory_world/miniature_layout.py',
    'tools/factory_world/miniature_infrastructure.py', 'tools/factory_world/miniature_bindings.py',
    'tools/factory_world/builder.py', 'tools/factory_world/design.py', 'tools/factory_world/production.py',
    'tools/factory_world/networks.py', 'tools/factory_world/road_topology.py',
    'tools/factory_world/crossings.py', 'tools/factory_world/scope_paths.py',
    'tools/factory_world/miniature_roller_links.py', 'tools/factory_world/miniature_route_loads.py',
    'tools/build_miniature_route_topology.py',
    'tools/factory_world/miniature_raw_corridor.py',
    'tools/factory_world/miniature_route_sources.py',
    'tools/factory_world/miniature_road_stations.py', 'tools/factory_world/miniature_east_route.py',
    'backend/app/operations/motion_bindings.py', 'backend/app/operations/transport.py',
    'tools/factory_world/miniature_ladle_corridor.py',
    'tools/factory_world/miniature_ladle_station_clearance.py',
    'tools/factory_world/miniature_charge_intake.py',
    'tools/factory_world/miniature_caster_registration.py',
    'tools/factory_world/miniature_reconciliation_io.py', 'tools/factory_world/miniature_receiver_models.py',
    'tools/factory_world/miniature_route_physical.py',
    'tools/factory_world/miniature_caster_geometry.py', 'tools/factory_world/logistics.py',
    'backend/app/operations/world_contract.py', 'backend/app/operations/world_types.py',
    'backend/app/operations/world_spatial_types.py', 'backend/app/operations/world_geometry.py',
    'backend/app/operations/world_clearance.py', 'backend/app/operations/world_trajectory.py',
    'backend/app/operations/world_layout_paths.py', 'backend/app/operations/lineage.py',
    'backend/app/operations/fleet.py',
)
DESTINATIONS: Final = {
    'destination:rail:4300': 'miniature:destination:rail',
    'destination:sea:-1100': 'miniature:destination:sea-raw',
    'destination:sea:3550': 'miniature:destination:sea-product',
}


def bounds(points: tuple[Point, ...]) -> Bounds:
    require(bool(points), 'route_bounds', 'empty geometry')
    return Bounds(min=tuple(min(p[i] for p in points) for i in range(3)),
                  max=tuple(max(p[i] for p in points) for i in range(3)))


def footprint_corners(world: FactoryWorld, owner_ids: tuple[str, ...]) -> tuple[Point, ...]:
    return tuple(transform_point(tuple(sign * size / 2 for sign, size in zip(signs, box.size_m)), box.pose)
                 for box in world.footprints if box.owner_id in owner_ids
                 for signs in product((-1, 1), repeat=3))


@dataclass(slots=True)
class RouteProjection:
    """Mutable per-product accumulator; only its frozen result crosses the JSON boundary."""
    world: FactoryWorld
    registry: Registry
    layout: FactoryLayout
    recipe: OperationRoute
    stock: StockPolicy
    graph: DirectedTopology
    roller_links: RollerLinks
    raw_corridor: RawCorridor
    road_stations: RoadStations
    east_route: EastRoute
    ladle_corridor: LadleCorridor
    physical_deck_paths: tuple[Traversal, ...]
    stages: dict[str, TopologyStage] = field(default_factory=dict)
    transitions: list[TopologyTransition] = field(default_factory=list)
    branches: list[TopologyBranch] = field(default_factory=list)
    _ports: dict[str, tuple[TopologyPort, ...]] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        ports: dict[str, list[TopologyPort]] = defaultdict(list)
        for port in self.graph.ports.values():
            ports[port.owner_id].append(port)
        self._ports = {key: tuple(value) for key, value in ports.items()}

    def port(self, owner: str, socket: str) -> TopologyPort | None:
        return next((p for p in self._ports.get(owner, ()) if p.socket_id == socket), None)

    def work(self, owner: str, form: str | None = None, mode: Mode | None = None,
             sources: tuple[str, ...] = (), road_branch: Literal['receipt', 'dispatch'] | None = None) -> TopologyPort | None:
        service = next((row for row in self.road_stations.endpoint_overrides
                        if row.owner_id == owner and row.source_id in sources
                        and row.branch_kind == road_branch and row.mode == mode
                        and PROFILE_FOR_MODE['road'] in row.profile_ids), None)
        if service is not None:
            return self.graph.ports[service.port_id]
        override = next((row for row in self.roller_links.endpoint_overrides
                         if (row.owner_id, row.form, row.mode) == (owner, form, mode)), None)
        if override is not None:
            return next(row for row in self._ports[owner] if row.id == override.port_id)
        for socket in ('work', 'hold', 'load', 'unload'):
            port = self.port(owner, socket)
            if port is not None and (mode not in ('hot_metal', 'ladle') or mode in port.modes):
                return port
        return None

    def transport(self, owner: str, mode: Mode) -> TopologyPort | None:
        match mode:
            case 'road':
                sockets = ('dock', 'road')
            case 'roller':
                sockets = ('transfer', 'work')
            case 'sea':
                sockets = ('hold', 'unload')
            case 'rail' | 'hot_metal' | 'ladle':
                sockets = ('load', 'unload')
            case 'conveyor':
                sockets = ('belt',)
            case unreachable:
                assert_never(unreachable)
        for socket in sockets:
            port = self.port(owner, socket)
            if port is not None and mode in port.modes:
                return port
        return None

    def stage(self, identity: str, owner: str, source_ids: tuple[str, ...], role: str,
              form: str | None = None) -> TopologyStage:
        if identity not in self.stages:
            self.stages[identity] = TopologyStage(
                id=identity, ordinal=len(self.stages), equipment_id=owner,
                source_step_id=None, source_ids=source_ids, name=owner, role=role,
                input_form=form, output_form=form,
                port_ids=tuple(p.id for p in self._ports.get(owner, ())))
        return self.stages[identity]

    def transition(self, branch: str, start: TopologyStage, end: TopologyStage,
                   mode: Mode | None, sources: tuple[str, ...],
                   transport_owners: tuple[str, str] | None = None,
                   forbidden: tuple[str, ...] = (),
                   extra_gaps: tuple[TopologyGap, ...] = (),
                   road_branch: Literal['receipt', 'dispatch'] | None = None) -> TopologyTransition:
        a = self.work(start.equipment_id, start.output_form, mode, start.source_ids, road_branch)
        b = self.work(end.equipment_id, end.input_form, mode, end.source_ids, road_branch)
        intake = self.raw_corridor.charge_intake
        charge_reference = intake is not None and (start.equipment_id, end.equipment_id) == ('ORE-SOURCE', 'CHARGE-A')
        if charge_reference:
            b = None
        gaps = list(extra_gaps)
        legs: list[Traversal] = []
        first = last = None
        full = None
        geometric_qualification = None
        qualification_sha256 = None
        pending_checks = PENDING_CHECKS
        profile = PROFILE_FOR_MODE[mode] if mode is not None else None
        form = None if end.id.endswith(':empty-return') else start.output_form
        families = set(FORM_FAMILIES.get(form, ())) if form is not None else set()
        required = {'HOT_METAL': 'hot_metal', 'LIQUID_STEEL': 'ladle'}.get(form) if form is not None else None
        if ((mode == 'roller' and families & {'ORE', 'SCRAP', 'LIQUID_IRON', 'LIQUID_STEEL'})
                or (required is not None and mode != required)
                or (form in ('HOT_STRIP', 'STRIP', 'THIN_STRIP', 'COATED_STRIP', 'WIRE') and mode != 'roller')):
            gaps.append(TopologyGap(code='cargo_support_pending', reference=f'{start.id}:{form}:{mode}',
                detail='Source material/carrier constraints do not support this inferred mode as a usable material path.'))
        if mode == 'road' and form is not None:
            supported = {family for rating in self.road_stations.source_vehicle.ratings for family in rating.forms}
            if not families & supported:
                gaps.append(TopologyGap(code='cargo_support_pending', reference=f'{start.id}:{form}:truck',
                    detail='The source truck socket has no matching material family; no container/cradle is inferred.'))
        if a is None or b is None:
            gaps.append(TopologyGap(code='missing_port', reference=start.id + '->' + end.id,
                                    detail='True working port is absent; no owner/socket fallback is permitted.'))
        if mode is None:
            gaps.append(TopologyGap(code='source_policy_pending', reference=start.id + '->' + end.id,
                                    detail='This source boundary needs a hardware transfer, not an invented mode edge.'))
        else:
            profile = PROFILE_FOR_MODE[mode]
            if a is not None and b is not None:
                direct = self.graph.resolve(a.id, b.id, mode, profile, forbidden)
                if isinstance(direct, Traversal):
                    if direct.edge_ids:
                        full = direct
                        legs.append(direct)
                    else:
                        gaps.append(TopologyGap(code='source_operation_pending', reference=start.id + '->' + end.id,
                            detail='A shared port locates these phases; it proves neither travel nor the named operation.'))
            if full is None:
                owners = transport_owners or (start.equipment_id, end.equipment_id)
                first, last = (self.transport(owner, mode) for owner in owners)
                if charge_reference:
                    first = self.graph.ports[self.physical_deck_paths[0].from_port_id]
                    last = self.graph.ports[self.physical_deck_paths[-1].to_port_id]
                if a is not None and a.socket_id == 'vehicle-stop':
                    first = a
                if b is not None and b.socket_id == 'vehicle-stop':
                    last = b
                for work, transport, outgoing in ((a, first, True), (b, last, False)):
                    if transport is None:
                        gaps.append(TopologyGap(code='missing_port', reference=(start.id if outgoing else end.id),
                            detail=f'No source-bound {mode} transport port exists at this endpoint.'))
                    elif work is not None and work.id != transport.id:
                        source, target = (work, transport) if outgoing else (transport, work)
                        contact = self.graph.resolve(source.id, target.id, mode, profile, forbidden)
                        if isinstance(contact, TopologyGap):
                            gaps.append(TopologyGap(code='hardware_contact_pending',
                                reference=source.id + '->' + target.id,
                                detail='Work and transport sockets are distinct; no directed source contact path exists.'))
                if first is not None and last is not None:
                    path = self.graph.resolve(first.id, last.id, mode, profile, forbidden)
                    match path:
                        case Traversal():
                            if path.edge_ids:
                                legs.append(path)
                        case TopologyGap():
                            gaps.append(path)
        if mode == 'conveyor':
            if (start.equipment_id, end.equipment_id) == ('ORE-SOURCE', 'CHARGE-A'):
                legs = list(self.physical_deck_paths)
            used = {leg.source_edge_id for leg in legs if leg.source_edge_id is not None}
            for pending in self.raw_corridor.transitions:
                if ((pending.incoming_edge_id is None or pending.incoming_edge_id in used)
                        and (pending.outgoing_edge_id is None or pending.outgoing_edge_id in used)):
                    gaps.append(TopologyGap(code='source_operation_pending', reference=pending.id, detail=pending.reason))
            for run in self.raw_corridor.runs:
                if run.edge_id in used and abs(run.deck_top_m - run.start_m[1]) > 1e-6:
                    gaps.append(TopologyGap(code='source_binding_pending', reference=run.id + ':route-height',
                        detail=f'New deck top {run.deck_top_m:g}m differs from retained graph {run.start_m[1]:g}m; route/policy revision is pending.'))
        if charge_reference and intake is not None:
            final = intake.final_gap
            gaps.append(TopologyGap(code='source_binding_pending', reference='charge-intake:CHARGE-A:receptor',
                detail=f'Original hopper receptor {intake.receptor_m} differs from nominal draft {intake.nominal_draft_work_m}; no graph work port is invented.'))
            gaps.append(TopologyGap(code='disconnected_path', reference='charge-intake:CHARGE-A:final-gap',
                detail=f'Actual final gap {final.horizontal_m:g}m horizontally and {final.drop_m:g}m drop remains BLOCKED; no feeder edge or geometry.'))
            for blocker in final.blockers:
                gaps.append(TopologyGap(code='obstructed_path', reference=blocker.reference_id, detail=blocker.detail))
        if set(sources) & set(self.ladle_corridor.source_connection_ids):
            selected = self.ladle_corridor.endpoint_overrides
            first = self.graph.ports[next(row.port_id for row in selected if row.owner_id == start.equipment_id)]
            last = self.graph.ports[next(row.port_id for row in selected if row.owner_id == end.equipment_id)]
            preview = self.graph.resolve(first.id, last.id, 'ladle', 'ladle-car', allow_blocked_geometry=True)
            match preview:
                case Traversal():
                    legs = [preview]
                case TopologyGap():
                    gaps.append(preview)
            for finding in self.ladle_corridor.clearance:
                gaps.append(TopologyGap(code='obstructed_path' if finding.status == 'BLOCKED' else 'source_operation_pending',
                    reference=finding.reference_id, detail=finding.detail))
            for gate in self.ladle_corridor.pending_gates:
                gaps.append(TopologyGap(code='source_operation_pending', reference=gate,
                    detail='Source ladle rail preview retains this separate unadmitted operational gate.'))
            pending_checks = tuple(dict.fromkeys((*PENDING_CHECKS, *self.ladle_corridor.pending_gates)))
            qualification = self.ladle_corridor.station_qualification
            if qualification is not None and qualification.geometric_path_connected:
                geometric_qualification = 'continuous_geometric_path_proven'
                qualification_sha256 = qualification.station_evidence_sha256
                legs = [leg.model_copy(update={'qualification_sha256': qualification_sha256}) for leg in legs]
        is_delivery = (start.equipment_id, end.equipment_id) == ('SHIP', 'CUSTOMER')
        if is_delivery:
            legs = [Traversal(mode=row.mode, profile_id=row.profile_id, from_port_id=row.from_port_id,
                to_port_id=row.to_port_id, node_ids=row.node_ids, edge_ids=row.edge_ids, length_m=row.length_m)
                for row in self.east_route.legs if row.cargo == 'material']
        east_edges = {sid for leg in legs for sid in leg.edge_ids}
        for pending in self.east_route.handoffs:
            relevant = is_delivery or (
                pending.id.endswith(('home-hold', 'destination-hold'))
                and any(sid.startswith('miniature:sea:product:') for sid in east_edges)) or (
                pending.id.endswith(('destination', 'customer'))
                and set(self.east_route.legs[2].edge_ids) <= east_edges)
            if relevant:
                gaps.append(TopologyGap(code='hardware_contact_pending', reference=pending.id, detail=pending.reason))
        if start.equipment_id == end.equipment_id and not any(g.code == 'source_operation_pending' for g in gaps):
            gaps.append(TopologyGap(code='source_operation_pending', reference=start.id + '->' + end.id,
                detail='A located phase is not evidence that the source operation has occurred.'))
        row = TopologyTransition(
            id=f'{branch}:transition:{len(self.transitions):03}', branch_id=branch,
            kind='operation' if start.equipment_id == end.equipment_id else 'movement',
            cargo='empty_vehicle' if end.id.endswith(':empty-return') else 'material',
            material_form=form,
            from_stage_id=start.id, to_stage_id=end.id, source_ids=sources, mode=mode, profile_id=profile,
            from_port_id=a.id if a else None, to_port_id=b.id if b else None,
            transport_from_port_id=first.id if first else (a.id if a else None),
            transport_to_port_id=last.id if last else (b.id if b else None),
            status='gap' if gaps or full is None else 'connected',
            node_ids=full.node_ids if full is not None and not gaps else (),
            edge_ids=full.edge_ids if full is not None and not gaps else (),
            length_m=full.length_m if full is not None and not gaps else 0,
            legs=tuple(legs), gaps=tuple(gaps), pending_checks=pending_checks,
            geometric_qualification=geometric_qualification, qualification_sha256=qualification_sha256)
        self.transitions.append(row)
        return row

    def branch(self, identity: str, kind: Literal['process', 'receipt', 'dispatch', 'raw_receipt', 'optional_exit'], mode: Mode | None,
               stages: tuple[TopologyStage, ...], transitions: tuple[TopologyTransition, ...],
               sources: tuple[str, ...]) -> None:
        self.branches.append(TopologyBranch(
            id=identity, kind=kind, mode=mode, stage_ids=tuple(row.id for row in stages),
            transition_ids=tuple(row.id for row in transitions), source_ids=sources,
            status='gap' if any(row.status == 'gap' for row in transitions) else 'connected',
            gap_count=sum(len(row.gaps) for row in transitions)))

    def process(self) -> None:
        identity = self.recipe.product_id + ':process'
        compiled = {row.equipment_id: row for row in self.recipe.steps}
        source_route = next(row for row in self.layout.routes if row.product_id == self.recipe.product_id)
        requirements = {row.id for row in self.registry.source_requirements}
        for owner in source_route.equipment_ids:
            step = compiled.get(owner)
            if step is None:
                self.stage(self.recipe.product_id + ':boundary:' + owner, owner,
                    (self.recipe.id,), 'boundary',
                    self.recipe.input_form if owner == self.recipe.source_equipment_id else self.recipe.output_form)
            else:
                source_ids = ('step:' + step.key, step.source_step_id)
                if 'src:' + step.source_step_id in requirements:
                    source_ids = (*source_ids, 'src:' + step.source_step_id)
                self.stages[step.key] = TopologyStage(
                    id=step.key, ordinal=step.ordinal, equipment_id=owner,
                    source_step_id=step.source_step_id, source_ids=source_ids,
                    name=step.name, role=step.role, input_form=step.input_form,
                    output_form=step.output_form, port_ids=tuple(p.id for p in self._ports.get(owner, ())))
        stage_by_owner = {row.equipment_id: row for row in self.stages.values()}
        paths = {row.id: row for row in self.layout.paths}
        require(self.world.spatial is not None, 'spatial_required', 'process projection')
        functions = {row.owner_id: row for row in self.world.spatial.coverage if row.kind == 'source_function'}
        successors: dict[str, tuple[str, ...]] = {}
        for hall in miniature_profile().halls:
            for index, machine in enumerate(hall.machines):
                following = []
                for candidate in hall.machines[index + 1:]:
                    if candidate.id not in functions:
                        break
                    following.append(candidate.id)
                successors[machine.id] = tuple(following)
        node_owner = {row.node_id: row.owner_id for row in self.world.ports}
        ordered = [stage_by_owner[source_route.equipment_ids[0]]]
        transitions = []
        connections = sorted((row for row in self.registry.observed_inventory.compiled_connections
                              if row.product_id == self.recipe.product_id), key=lambda row: row.ordinal)
        for connection in connections:
            left, right = stage_by_owner[connection.from_equipment_id], stage_by_owner[connection.to_equipment_id]
            mode = REQUIRED_CONNECTION_MODES.get((left.equipment_id, right.equipment_id),
                                                MODE_FROM_PATH[paths[connection.path_id].mode])
            via = []
            for owner_id in successors.get(left.equipment_id, ()):
                binding = functions[owner_id]
                via.append(self.stage(self.recipe.product_id + ':' + binding.owner_id,
                    binding.owner_id, (binding.source_id,), 'source_function'))
            chain = (left, *via, right)
            transport_owners = None
            if mode == 'conveyor':
                raw = next(row for row in self.world.spatial.routes if row.id == 'raw:loaded')
                transport_owners = (node_owner[raw.from_node_id], node_owner[raw.to_node_id])
            if (left.equipment_id, right.equipment_id) == ('SHIP', 'CUSTOMER'):
                transport_owners = ('SHIP', 'miniature:destination:sea-product')
            for start, end in zip(chain, chain[1:]):
                leg_mode = 'roller' if end in via else mode
                transitions.append(self.transition(identity, start, end, leg_mode,
                    (connection.id, connection.path_id, *connection.requirement_ids, *(
                        end.source_ids if end in via else ())), transport_owners))
                ordered.append(end)
        self.branch(identity, 'process', None, tuple(ordered), tuple(transitions), (self.recipe.id,))

    def receipts(self) -> None:
        product_id = self.recipe.product_id
        compiled = {row.equipment_id: row for row in self.recipe.steps}
        entries = [(row.input_form, row.mode, row.entry_step_key) for row in self.stock.entries
                   if row.target_product == product_id]
        for form, targets in RECEIPT_ENTRIES.items():
            for target in targets:
                step = compiled.get(target)
                if step is not None and not any(f == form and key == step.key for f, _, key in entries):
                    entries.append((form, 'scope_only', step.key))
        requirements = {row.id: row for row in self.registry.approved_scope_requirements}
        for form, allocation, key in entries:
            identity = f'{product_id}:receipt:{form}:{allocation}'
            source = 'scope:receipt:' + form
            require(source in requirements, 'route_receipt_source', source)
            stages = []
            for phase in ('arrival', 'weigh', 'inspection', 'unload'):
                requirement = 'scope:receiving:' + phase
                stages.append(self.stage(identity + ':' + phase, SCOPE_OWNER['receiving'][phase],
                    (requirement,), 'receiving', form))
            stages.append(self.stage(identity + ':store', 'receipt:' + form, (source,), 'receipt_store', form))
            stages.append(self.stages[key])
            rows = []
            for index, (a, b) in enumerate(zip(stages, stages[1:])):
                gaps = ()
                if allocation == 'scope_only' and index == len(stages) - 2:
                    gaps = (TopologyGap(code='source_policy_pending', reference=source + ':' + product_id,
                        detail='Scope feed exists; retained stock policy has no executable form/product entry.'),)
                rows.append(self.transition(identity, a, b, 'road', (source, *a.source_ids, *b.source_ids),
                                            extra_gaps=gaps, road_branch='receipt'))
            sources = (source,)
            if allocation != 'scope_only':
                sources = (*sources, f'stock-entry:{form}:{product_id}:{allocation}:{key}')
            self.branch(identity, 'receipt', 'road', tuple(stages), tuple(rows), sources)

    def scope_chain(self, group: str, kind: Literal['dispatch', 'raw_receipt'], names: tuple[str, ...],
                    modes: tuple[Mode | None, ...], warehouse: bool = False) -> None:
        identity = self.recipe.product_id + ':' + group
        stages = []
        if warehouse:
            stages.append(next(row for row in self.stages.values() if row.equipment_id == 'WAREHOUSE'))
        for name in names:
            source = 'scope:' + group + ':' + name
            owner = DESTINATIONS.get(SCOPE_OWNER[group][name], SCOPE_OWNER[group][name])
            material = self.recipe.input_form if group == 'raw-sea' else self.recipe.output_form
            form = None if name == 'empty-return' else material
            stages.append(self.stage(identity + ':' + name, owner, (source,), group, form))
        rows = []
        for a, b, mode in zip(stages, stages[1:], modes, strict=False):
            transport_owners = None
            if b.id.endswith(':empty-return') and group in ('rail', 'sea'):
                destination = 'miniature:destination:rail' if group == 'rail' else 'miniature:destination:sea-product'
                transport_owners = (destination, b.equipment_id)
            rows.append(self.transition(identity, a, b, mode,
                tuple(dict.fromkeys((*a.source_ids, *b.source_ids))), transport_owners,
                road_branch='dispatch' if group == 'road' else None))
        require(len(rows) == len(stages) - 1, 'route_scope_order', group)
        self.branch(identity, kind, None, tuple(stages), tuple(rows),
                    tuple('scope:' + group + ':' + name for name in names))

    def project(self) -> TopologyRoute:
        self.process()
        self.receipts()
        self.scope_chain('road', 'dispatch', tuple(SCOPE_OWNER['road']), ('road',) * 10, warehouse=True)
        self.scope_chain('rail', 'dispatch', tuple(SCOPE_OWNER['rail']),
                         ('road', 'rail', 'rail', 'rail', 'rail', 'rail', 'road', 'road', 'rail'), warehouse=True)
        self.scope_chain('sea', 'dispatch', tuple(SCOPE_OWNER['sea']),
                         ('road', None, 'sea', 'sea', 'sea', 'sea', 'road', 'road', 'sea'), warehouse=True)
        self.scope_chain('quality', 'dispatch', tuple(SCOPE_OWNER['quality']), ('road',) * 6, warehouse=True)
        if self.recipe.source_equipment_id == 'ORE-SOURCE':
            self.scope_chain('raw-sea', 'raw_receipt', tuple(SCOPE_OWNER['raw-sea']),
                             ('sea', None, 'road', 'road', 'conveyor'))
        for source, product_id, forbidden in OPTIONAL_EXIT_BRANCHES:
            if product_id != self.recipe.product_id:
                continue
            require(self.world.spatial is not None, 'spatial_required', 'optional exit')
            binding = next(row for row in self.world.spatial.coverage
                           if row.source_id == source and row.product_ids == (product_id,))
            a = self.stage(product_id + ':' + binding.owner_id, binding.owner_id, (source,), 'source_function')
            b = next(row for row in self.stages.values() if row.equipment_id == 'WAREHOUSE')
            identity = product_id + ':optional:' + source
            row = self.transition(identity, a, b, 'road', (source,), forbidden=forbidden)
            self.branch(identity, 'optional_exit', 'road', (a, b), (row,), (source,))
        gaps = sum(len(row.gaps) for row in self.transitions)
        return TopologyRoute(id=self.recipe.id, product_id=self.recipe.product_id, source_route_id=self.recipe.id,
            stages=tuple(self.stages.values()), transitions=tuple(self.transitions), branches=tuple(self.branches),
            status='gap' if gaps else 'connected', gap_count=gaps)


def build_route_topology(root: Path) -> MiniatureRouteTopology:
    require(root.is_absolute() and root.resolve() == PROJECTION_ROOT, 'route_source_root', str(root))
    source_hashes = {path: sha256((root / path).read_bytes()).hexdigest() for path in SOURCE_FILES}
    world = draft_miniature(root).finish()
    roller = build_roller_links(world, root)
    loads = build_route_loads(root)
    raw = build_raw_corridor(world, root)
    require(raw.charge_intake is not None, 'route_charge_intake_missing', 'final original CHARGE-A receipt')
    physical = build_physical_decks(raw)
    road = build_road_stations(world, root)
    east = build_east_route(world, root)
    station = qualify_ladle_station_clearance(world, root)
    ladle = build_ladle_corridor(world, root, station_clearance=station)
    extra_nodes = (*tuple(TopologyNode(id=row.id, position_m=row.position_m, modes=row.modes)
                        for row in (*roller.nodes, *ladle.nodes)), *physical.nodes)
    extra_ports = (*tuple(TopologyPort(id=row.id, owner_id=row.owner_id, socket_id=row.socket_id,
        node_id=row.node_id, modes=row.modes, capacity_kg=row.declared_max_load_kg) for row in roller.ports),
        *tuple(TopologyPort(id=row.id, owner_id=row.owner_id, socket_id=row.socket_id,
            node_id=row.node_id, modes=row.modes, capacity_kg=None) for row in road.ports),
        *tuple(TopologyPort(id=row.id, owner_id=row.owner_id, socket_id=row.socket_id,
            node_id=row.node_id, modes=row.modes, capacity_kg=row.declared_max_load_kg) for row in ladle.ports),
        *physical.ports)
    extra_edges = (*tuple(TopologyEdge(id=row.id, from_node_id=row.from_node_id, to_node_id=row.to_node_id,
        mode=row.mode, points_m=row.points_m, length_m=row.length_m, profile_ids=('roller',)) for row in roller.edges),
        *tuple(TopologyEdge(id=row.id, from_node_id=row.from_node_id, to_node_id=row.to_node_id,
            mode=row.mode, points_m=row.points_m, length_m=row.length_m, profile_ids=row.profile_ids,
            geometry_status='blocked_geometry' if row.geometric_status == 'blocked' else 'geometry_only',
            obstruction_ids=row.obstruction_ids) for row in ladle.edges), *physical.edges)
    nominal_raw = tuple(row.id for row in world.segments if row.mode == 'conveyor')
    graph = DirectedTopology(world, extra_nodes, extra_ports, extra_edges, nominal_raw)
    registry, layout, stock = parse_registry(root / 'shared/coverage-registry.json'), load_factory_layout(), load_stock_policy()
    routes = tuple(RouteProjection(world, registry, layout, recipe, stock, graph, roller, raw, road, east, ladle, physical.paths).project()
                   for recipe in load_catalog().routes)
    require(world.spatial is not None, 'spatial_required', 'route projection')
    old = parse_world((root / 'shared/factory-world-v2.json').read_bytes())
    require(old.spatial is not None, 'spatial_required', 'legacy reach inventory')
    areas = [TopologyArea(id=row.id, kind='zone', owner_ids=row.owner_ids,
                         bounds_m=bounds(footprint_corners(world, row.owner_ids))) for row in world.spatial.zones]
    for hall in world.spatial.halls:
        owner = next(row.owner_id for row in world.footprints if row.id == hall.footprint_id)
        areas.append(TopologyArea(id=hall.id, kind='hall', owner_ids=(owner,),
                                  bounds_m=bounds(footprint_corners(world, (owner,)))))
    transitions = tuple(row for route in routes for row in route.transitions)
    branches = tuple(row for route in routes for row in route.branches)
    all_ports = graph.ports
    preview_points = tuple(transform_point(tuple(sign * size / 2 for sign, size in zip(signs, primitive.size_m)),
        Pose(position=primitive.position_m, yaw_rad=primitive.yaw_rad))
        for primitive in (*roller.geometry, *raw.geometry, *road.geometry, *ladle.geometry)
        for signs in product((-1, 1), repeat=3))
    for path, expected in source_hashes.items():
        require(sha256((root / path).read_bytes()).hexdigest() == expected, 'route_source_changed', path)
    def binding(provider: SourceProvider, path: str, digest: str, resolved: Path) -> AggregateSourceBinding:
        return AggregateSourceBinding(provider_id=provider, path=path, sha256=digest, resolved_path=str(resolved),
            provenance='current_worktree' if resolved.is_relative_to(root) else 'retained_source')

    initial = tuple(SourceIdentity(path=path, sha256=digest) for path, digest in sorted(source_hashes.items()))
    bindings = [binding('generator', row.path, row.sha256, root / row.path) for row in initial]
    bindings.extend(binding('roller_links', row.path, row.sha256, root / row.path) for row in roller.sources)
    bindings.extend(binding('route_loads', row['path'], row['sha256'], root / row['path']) for row in loads['sources'])
    bindings.extend(binding('charge_intake', row.path, row.sha256, root / row.path) for row in raw.charge_intake.sources)
    for provider, proofs in (('raw_corridor', raw.sources), ('road_stations', road.sources), ('east_route', east.sources),
                             ('ladle_corridor', ladle.sources), ('ladle_station_clearance', station.sources)):
        bindings.extend(binding(provider, row.path, row.sha256, Path(row.resolved_path)) for row in proofs)
    aggregate_sources, aggregate_bindings = bind_source_inputs(root, initial, tuple(bindings))
    result = MiniatureRouteTopology(
        sources=aggregate_sources, source_bindings=aggregate_bindings,
        world_sha256=sha256(world.model_dump_json().encode()).hexdigest(),
        bounds_m=bounds((*tuple(row.position for row in world.nodes), *tuple(row.position_m for row in extra_nodes),
                        *footprint_corners(world, tuple(o.id for o in world.owners)), *preview_points)),
        areas=tuple(areas),
        owners=(*tuple(TopologyOwner(id=row.id, kind=row.kind, position_m=row.pose.position, yaw_rad=row.pose.yaw_rad)
                     for row in world.owners), *physical.owners),
        footprints=tuple(TopologyFootprint(id=row.id, owner_id=row.owner_id, position_m=row.pose.position,
                         yaw_rad=row.pose.yaw_rad, size_m=row.size_m) for row in world.footprints),
        nodes=(*tuple(TopologyNode(id=row.id, position_m=row.position, modes=row.modes) for row in world.nodes), *extra_nodes),
        edges=tuple(graph.edges.values()),
        ports=tuple(graph.ports.values()),
        profiles=world.spatial.profiles,
        routes=routes,
        source_coverage=source_coverage(world, registry, routes),
        admission=TopologyAdmission(legacy_reach_count=len(old.spatial.crane_reaches),
            draft_reach_count=len(world.spatial.crane_reaches), pending_checks=PENDING_CHECKS,
            detail='Draft segment connectivity only. Original hardware, rated-load, clearance and full world gates remain required.'),
        summary=TopologySummary(route_count=len(routes), branch_count=len(branches), transition_count=len(transitions),
            connected_transition_count=sum(row.status == 'connected' for row in transitions),
            gap_count=sum(len(row.gaps) for row in transitions),
            traversal_count=sum(leg.geometry_status == 'geometry_only' for row in transitions for leg in row.legs),
            complete_route_count=sum(row.status == 'connected' for row in routes),
            complete_branch_count=sum(row.status == 'connected' for row in branches),
            covered_connection_count=len({s for row in transitions for s in row.source_ids if s.startswith('connection:')}),
            receipt_entry_count=sum(row.kind == 'receipt' for row in branches),
            source_function_count=len({row.equipment_id for route in routes for row in route.stages if row.role == 'source_function'}),
            connected_work_to_work_count=sum(row.status == 'connected'
                and row.from_port_id in all_ports and row.to_port_id in all_ports
                and all_ports[row.from_port_id].socket_id == all_ports[row.to_port_id].socket_id == 'work'
                for row in transitions),
            pending_operation_count=sum(row.kind == 'operation' and row.status == 'gap' for row in transitions),
            partial_transport_count=sum(row.status == 'gap' and any(leg.geometry_status == 'geometry_only' for leg in row.legs)
                                        for row in transitions),
            blocked_geometry_leg_count=sum(leg.geometry_status == 'blocked_geometry' for row in transitions for leg in row.legs),
            qualified_geometric_transition_count=sum(row.geometric_qualification is not None for row in transitions)),
        roller_links=roller, route_loads=loads, raw_corridor=raw, road_stations=road, east_route=east,
        ladle_corridor=ladle, ladle_station_clearance=station)
    return parse_route_topology(result.model_dump_json().encode())
