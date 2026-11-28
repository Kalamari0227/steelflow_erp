"""Inspectable directed draft paths; never a factory admission certificate."""
from collections import defaultdict
from dataclasses import dataclass, field
from heapq import heappop, heappush
from math import dist
from collections.abc import Mapping
from pathlib import Path
from hashlib import sha256
from typing import get_args
from typing import Annotated, Literal

from pydantic import Field

from .contracts_v3_core import ProductId
from .world_contract import FactoryWorld, read_json, unique
from .world_types import Mode, Point, Record, require
from .world_spatial_types import DesignProfile
from tools.factory_world.miniature_roller_links import RollerLinks
from tools.factory_world.miniature_route_loads import RouteLoads
from tools.factory_world.miniature_raw_corridor import RawCorridor
from tools.factory_world.miniature_road_stations import RoadStations
from tools.factory_world.miniature_east_route import EastRoute
from tools.factory_world.miniature_ladle_corridor import LadleCorridor
from tools.factory_world.miniature_ladle_station_clearance import StationClearance


class SourceIdentity(Record):
    path: str
    sha256: Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')]


SourceProvider = Literal['generator', 'roller_links', 'route_loads', 'raw_corridor', 'road_stations',
                         'east_route', 'ladle_corridor', 'ladle_station_clearance', 'charge_intake']


class AggregateSourceBinding(SourceIdentity):
    provider_id: SourceProvider
    resolved_path: str
    provenance: Literal['current_worktree', 'retained_source']


class Bounds(Record):
    min: Point
    max: Point


class TopologyArea(Record):
    id: str
    kind: Literal['zone', 'hall']
    owner_ids: tuple[str, ...]
    bounds_m: Bounds


class TopologyOwner(Record):
    id: str
    kind: str
    position_m: Point
    yaw_rad: float


class TopologyFootprint(Record):
    id: str
    owner_id: str
    position_m: Point
    yaw_rad: float
    size_m: Point


class TopologyNode(Record):
    id: str
    position_m: Point
    modes: tuple[Mode, ...]


class TopologyEdge(Record):
    id: str
    from_node_id: str
    to_node_id: str
    mode: Mode
    points_m: tuple[Point, ...]
    length_m: float
    profile_ids: tuple[str, ...]
    geometry_status: Literal['geometry_only', 'blocked_geometry'] = 'geometry_only'
    obstruction_ids: tuple[str, ...] = ()
    geometry_basis: Literal['draft_world', 'source_preview', 'source_physical_deck', 'nominal_reference'] = 'draft_world'
    source_edge_id: str | None = None


class TopologyPort(Record):
    id: str
    owner_id: str
    socket_id: str
    node_id: str
    modes: tuple[Mode, ...]
    capacity_kg: int | None


GapCode = Literal['missing_owner', 'missing_port', 'disconnected_path',
                  'hardware_contact_pending', 'source_binding_pending',
                  'source_policy_pending', 'source_operation_pending', 'cargo_support_pending', 'obstructed_path']


class TopologyGap(Record):
    code: GapCode
    reference: str
    detail: str


class Traversal(Record):
    mode: Mode
    profile_id: str
    from_port_id: str
    to_port_id: str
    node_ids: tuple[str, ...]
    edge_ids: tuple[str, ...]
    length_m: float
    material_admission: Literal['PENDING'] = 'PENDING'
    geometry_status: Literal['geometry_only', 'blocked_geometry'] = 'geometry_only'
    blocked_edge_ids: tuple[str, ...] = ()
    qualification_sha256: str | None = None
    id: str | None = None
    geometry_basis: Literal['draft_world', 'source_preview', 'source_physical_deck'] = 'draft_world'
    source_edge_id: str | None = None


class TopologyStage(Record):
    id: str
    ordinal: int
    equipment_id: str
    source_step_id: str | None
    source_ids: tuple[str, ...]
    name: str
    role: str
    input_form: str | None
    output_form: str | None
    port_ids: tuple[str, ...]


class TopologyTransition(Record):
    id: str
    branch_id: str
    kind: Literal['movement', 'operation']
    cargo: Literal['material', 'empty_vehicle'] = 'material'
    material_form: str | None
    from_stage_id: str
    to_stage_id: str
    source_ids: tuple[str, ...]
    mode: Mode | None
    profile_id: str | None
    from_port_id: str | None
    to_port_id: str | None
    transport_from_port_id: str | None
    transport_to_port_id: str | None
    status: Literal['connected', 'gap']
    node_ids: tuple[str, ...]
    edge_ids: tuple[str, ...]
    length_m: float
    legs: tuple[Traversal, ...]
    gaps: tuple[TopologyGap, ...]
    pending_checks: tuple[str, ...]
    geometric_qualification: Literal['continuous_geometric_path_proven'] | None = None
    qualification_sha256: str | None = None


class TopologyBranch(Record):
    id: str
    kind: Literal['process', 'receipt', 'dispatch', 'raw_receipt', 'optional_exit']
    mode: Mode | None
    stage_ids: tuple[str, ...]
    transition_ids: tuple[str, ...]
    source_ids: tuple[str, ...]
    status: Literal['connected', 'gap']
    gap_count: int


class TopologyRoute(Record):
    id: str
    product_id: str
    source_route_id: str
    stages: tuple[TopologyStage, ...]
    transitions: tuple[TopologyTransition, ...]
    branches: tuple[TopologyBranch, ...]
    status: Literal['connected', 'gap']
    gap_count: int


class TopologyAdmission(Record):
    path_admitted: Literal[False] = False
    physical_admitted: Literal[False] = False
    world_publications: Literal[0] = 0
    legacy_reach_count: int
    draft_reach_count: int
    pending_checks: tuple[str, ...]
    detail: str


class TopologySummary(Record):
    route_count: int
    branch_count: int
    transition_count: int
    connected_transition_count: int
    gap_count: int
    traversal_count: int
    complete_route_count: int
    complete_branch_count: int
    covered_connection_count: int
    receipt_entry_count: int
    source_function_count: int
    connected_work_to_work_count: int
    pending_operation_count: int
    partial_transport_count: int
    blocked_geometry_leg_count: int
    qualified_geometric_transition_count: int = 0


class RequirementDisposition(Record):
    id: str
    product_ids: tuple[str, ...]
    source_ids: tuple[str, ...]
    status: Literal['geometry_mapped', 'trace_only', 'missing']
    stage_ids: tuple[str, ...]
    transition_ids: tuple[str, ...]
    owner_ids: tuple[str, ...]
    port_ids: tuple[str, ...]
    physical_status: Literal['PENDING'] = 'PENDING'
    gaps: tuple[TopologyGap, ...]


class SourceStageDisposition(Record):
    id: str
    product_id: str
    source_step_id: str
    category: str
    replaced_by: tuple[str, ...]
    condition: str
    status: Literal['geometry_mapped', 'trace_only', 'missing']
    stage_ids: tuple[str, ...]
    transition_ids: tuple[str, ...]
    physical_status: Literal['PENDING'] = 'PENDING'


class SourceCoverage(Record):
    requirements: tuple[RequirementDisposition, ...]
    source_stages: tuple[SourceStageDisposition, ...]


class MiniatureRouteTopology(Record):
    schema_version: Literal[1] = 1
    units: Literal['m'] = 'm'
    up_axis: Literal['Y'] = 'Y'
    status: Literal['draft_unadmitted'] = 'draft_unadmitted'
    world_publications: Literal[0] = 0
    sources: tuple[SourceIdentity, ...]
    source_bindings: tuple[AggregateSourceBinding, ...] = ()
    world_sha256: Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')]
    bounds_m: Bounds
    areas: tuple[TopologyArea, ...]
    owners: tuple[TopologyOwner, ...]
    footprints: tuple[TopologyFootprint, ...]
    nodes: tuple[TopologyNode, ...]
    edges: tuple[TopologyEdge, ...]
    ports: tuple[TopologyPort, ...]
    profiles: tuple[DesignProfile, ...]
    routes: tuple[TopologyRoute, ...]
    admission: TopologyAdmission
    summary: TopologySummary
    source_coverage: SourceCoverage
    roller_links: RollerLinks | None = None
    route_loads: RouteLoads | None = None
    raw_corridor: RawCorridor | None = None
    road_stations: RoadStations | None = None
    east_route: EastRoute | None = None
    ladle_corridor: LadleCorridor | None = None
    ladle_station_clearance: StationClearance | None = None


@dataclass(frozen=True, slots=True)
class DirectedTopology:
    """Search actual segment/policy edges only, without implicit contact joins."""
    world: FactoryWorld
    extra_nodes: tuple[TopologyNode, ...] = ()
    extra_ports: tuple[TopologyPort, ...] = ()
    extra_edges: tuple[TopologyEdge, ...] = ()
    nominal_edge_ids: tuple[str, ...] = ()
    ports: Mapping[str, TopologyPort] = field(init=False, repr=False)
    edges: Mapping[str, TopologyEdge] = field(init=False, repr=False)
    _adjacent: Mapping[str, tuple[TopologyEdge, ...]] = field(init=False, repr=False)
    _profiles: Mapping[str, tuple[str, ...]] = field(init=False, repr=False)
    _profile_modes: Mapping[str, Mode] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        require(self.world.spatial is not None, 'spatial_required', 'route topology')
        policies = {row.segment_id: row.profile_ids for row in self.world.spatial.segment_policies}
        edges = (*tuple(TopologyEdge(id=row.id, from_node_id=row.from_node_id, to_node_id=row.to_node_id,
            mode=row.mode, points_m=row.points, length_m=sum(dist(a, b) for a, b in zip(row.points, row.points[1:])),
            profile_ids=policies[row.id], geometry_basis='nominal_reference' if row.id in self.nominal_edge_ids else 'draft_world')
            for row in self.world.segments), *self.extra_edges)
        ports = (*tuple(TopologyPort(id=row.id, owner_id=row.owner_id, socket_id=row.socket_id,
            node_id=row.node_id, modes=row.modes, capacity_kg=row.capacity_kg) for row in self.world.ports), *self.extra_ports)
        nodes = (*tuple(TopologyNode(id=row.id, position_m=row.position, modes=row.modes)
                        for row in self.world.nodes), *self.extra_nodes)
        validate_graph(nodes, edges, ports)
        adjacent: dict[str, list[TopologyEdge]] = defaultdict(list)
        for segment in sorted(edges, key=lambda row: row.id):
            adjacent[segment.from_node_id].append(segment)
        object.__setattr__(self, 'ports', {row.id: row for row in ports})
        object.__setattr__(self, 'edges', {row.id: row for row in edges})
        object.__setattr__(self, '_adjacent', {key: tuple(rows) for key, rows in adjacent.items()})
        object.__setattr__(self, '_profiles', {
            row.id: row.profile_ids for row in edges})
        object.__setattr__(self, '_profile_modes', {row.id: row.mode for row in self.world.spatial.profiles})

    def resolve(self, from_port_id: str, to_port_id: str, mode: Mode,
                profile_id: str, forbidden_owner_ids: tuple[str, ...] = (), *,
                allow_blocked_geometry: bool = False) -> Traversal | TopologyGap:
        reference = from_port_id + '->' + to_port_id
        if self._profile_modes.get(profile_id) != mode:
            return TopologyGap(code='source_policy_pending', reference=profile_id,
                               detail='The selected profile is not declared for this transport mode.')
        start, end = self.ports.get(from_port_id), self.ports.get(to_port_id)
        if start is None or end is None:
            return TopologyGap(code='missing_port', reference=reference, detail='Named source port is absent.')
        if mode not in start.modes or mode not in end.modes:
            return TopologyGap(code='missing_port', reference=reference,
                               detail='Named ports do not both support the selected transport mode.')
        blocked = {port.node_id for port in self.ports.values() if port.owner_id in forbidden_owner_ids
                   and not (port.socket_id == 'dock' and port.modes == ('road',))}
        queue: list[tuple[float, tuple[str, ...], str, tuple[str, ...]]] = [
            (0, (), start.node_id, (start.node_id,))]
        best: dict[str, tuple[float, tuple[str, ...]]] = {start.node_id: (0, ())}
        blocked_edges = {edge.id for rows in self._adjacent.values() for edge in rows
                         if edge.geometry_status == 'blocked_geometry'}
        while queue:
            length, edges, node, nodes = heappop(queue)
            if best[node] != (length, edges) or node in blocked:
                continue
            if node == end.node_id:
                return Traversal(mode=mode, profile_id=profile_id, from_port_id=start.id, to_port_id=end.id,
                    node_ids=nodes, edge_ids=edges, length_m=length,
                    geometry_status='blocked_geometry' if blocked_edges & set(edges) else 'geometry_only',
                    blocked_edge_ids=tuple(sid for sid in edges if sid in blocked_edges))
            for segment in self._adjacent.get(node, ()):
                if (segment.mode != mode or profile_id not in self._profiles[segment.id]
                        or segment.to_node_id in blocked
                        or segment.geometry_basis == 'nominal_reference'
                        or (segment.id in blocked_edges and not allow_blocked_geometry)):
                    continue
                distance = segment.length_m
                candidate = (length + distance, (*edges, segment.id))
                previous = best.get(segment.to_node_id)
                if previous is None or candidate < previous:
                    best[segment.to_node_id] = candidate
                    heappush(queue, (*candidate, segment.to_node_id, (*nodes, segment.to_node_id)))
        return TopologyGap(code='disconnected_path', reference=reference,
                           detail='No directed segment traversal for the selected mode/profile.')


def validate_graph(nodes: tuple[TopologyNode, ...], edges: tuple[TopologyEdge, ...],
                   ports: tuple[TopologyPort, ...]) -> None:
    for rows in (nodes, edges, ports):
        unique(tuple(row.id for row in rows), 'route graph identity')
    by_node = {row.id: row for row in nodes}
    for edge in edges:
        require(edge.from_node_id in by_node and edge.to_node_id in by_node, 'route_edge_node', edge.id)
        a, b = by_node[edge.from_node_id], by_node[edge.to_node_id]
        require(len(edge.points_m) >= 2 and edge.mode in a.modes and edge.mode in b.modes,
                'route_edge_mode', edge.id)
        require(dist(edge.points_m[0], a.position_m) <= 1e-6 and dist(edge.points_m[-1], b.position_m) <= 1e-6,
                'route_edge_contact', edge.id)
        length = sum(dist(a, b) for a, b in zip(edge.points_m, edge.points_m[1:]))
        require(length > 0 and abs(length - edge.length_m) <= 1e-6 and bool(edge.profile_ids),
                'route_edge_length', edge.id)
    for port in ports:
        require(port.node_id in by_node and set(port.modes) <= set(by_node[port.node_id].modes),
                'route_port_node', port.id)


def parse_route_topology(raw: bytes, root: Path | None = None) -> MiniatureRouteTopology:
    document = MiniatureRouteTopology.model_validate(read_json(raw))
    validate_graph(document.nodes, document.edges, document.ports)
    require(len(document.routes) == 20 and {r.product_id for r in document.routes} == set(get_args(ProductId)),
            'route_products', 'expected twenty source products')
    ports, edges = {p.id: p for p in document.ports}, {e.id: e for e in document.edges}
    nominal_raw_ids = ({run.edge_id for run in document.raw_corridor.runs}
                       if document.raw_corridor is not None else set())
    nominal_raw_ids |= {identity.removesuffix(':out') + ':back' for identity in nominal_raw_ids}
    unique(tuple(row.id for row in document.profiles), 'route profile')
    modes = {row.id: row.mode for row in document.profiles}
    for edge in document.edges:
        require(all(modes.get(identity) == edge.mode for identity in edge.profile_ids),
                'route_edge_profile', edge.id)
    unique(tuple(row.path for row in document.sources), 'route source path')
    from tools.factory_world.miniature_route_physical import build_physical_decks

    require(document.raw_corridor is not None and document.raw_corridor.charge_intake is not None,
            'route_raw_receipt', 'original intake and physical runs required')
    raw_corridor = document.raw_corridor
    physical = build_physical_decks(raw_corridor)
    for actual, expected in ((document.nodes, physical.nodes), (document.ports, physical.ports),
                             (document.edges, physical.edges), (document.owners, physical.owners)):
        inventory = {item.id: item for item in actual}
        require(all(inventory.get(item.id) == item for item in expected),
                'route_physical_deck', 'canonical source span graph differs')
    north_count = 0

    def traversal(row: Traversal) -> None:
        require(modes.get(row.profile_id) == row.mode, 'route_traversal_profile', row.from_port_id)
        require(row.from_port_id in ports and row.to_port_id in ports, 'route_traversal_port', row.from_port_id)
        require(bool(row.node_ids) and len(row.node_ids) == len(row.edge_ids) + 1,
                'route_traversal_order', row.from_port_id)
        require(bool(row.edge_ids) and row.length_m > 0, 'route_zero_travel', row.from_port_id)
        a, b = ports[row.from_port_id], ports[row.to_port_id]
        require(row.node_ids[0] == a.node_id and row.node_ids[-1] == b.node_id
                and row.mode in a.modes and row.mode in b.modes, 'route_traversal_contact', a.id)
        length = 0.0
        blocked = []
        for sid, start, end in zip(row.edge_ids, row.node_ids, row.node_ids[1:]):
            require(sid in edges, 'route_traversal_edge', sid)
            edge = edges[sid]
            require(edge.geometry_basis != 'nominal_reference' and sid not in nominal_raw_ids,
                    'route_nominal_traversal', sid)
            require((edge.from_node_id, edge.to_node_id, edge.mode) == (start, end, row.mode),
                    'route_traversal_order', sid)
            require(row.profile_id in edge.profile_ids, 'route_traversal_profile', sid)
            if edge.geometry_status == 'blocked_geometry':
                blocked.append(sid)
            length += edge.length_m
        require(abs(length - row.length_m) <= 1e-6, 'route_traversal_length', a.id)
        require(tuple(blocked) == row.blocked_edge_ids
                and (row.geometry_status == 'blocked_geometry') == bool(blocked),
                'route_traversal_obstruction', a.id)
        if row.geometry_basis == 'source_physical_deck':
            require(document.raw_corridor is not None, 'route_physical_deck', row.from_port_id)
            run = next((run for run in document.raw_corridor.runs if run.edge_id == row.source_edge_id), None)
            require(run is not None and len(row.edge_ids) == 1 and row.id == run.id + ':physical-deck'
                    and edges[row.edge_ids[0]].points_m == (run.deck_start_m, run.deck_end_m)
                    and abs(row.length_m - run.deck_length_m) <= 1e-6
                    and edges[row.edge_ids[0]].geometry_basis == 'source_physical_deck'
                    and edges[row.edge_ids[0]].source_edge_id == run.edge_id,
                    'route_physical_deck', row.from_port_id)

    for route in document.routes:
        unique(tuple(row.id for row in route.stages), 'route stage')
        unique(tuple(row.id for row in route.transitions), 'route transition')
        unique(tuple(row.id for row in route.branches), 'route branch')
        stages = {row.id: row for row in route.stages}
        transitions = {row.id: row for row in route.transitions}
        for stage in route.stages:
            require(all(p in ports and ports[p].owner_id == stage.equipment_id for p in stage.port_ids),
                    'route_stage_ports', stage.id)
        for row in route.transitions:
            require(row.from_stage_id in stages and row.to_stage_id in stages, 'route_transition_stage', row.id)
            if (stages[row.from_stage_id].equipment_id, stages[row.to_stage_id].equipment_id) == ('ORE-SOURCE', 'CHARGE-A'):
                north_count += 1
                require(row.cargo == 'material' and row.material_form == 'ORE' and row.mode == 'conveyor'
                        and row.status == 'gap' and row.to_port_id is None and row.legs == physical.paths
                        and row.transport_from_port_id == physical.paths[0].from_port_id
                        and row.transport_to_port_id == physical.paths[-1].to_port_id
                        and {pending.id for pending in raw_corridor.transitions}
                            <= {gap.reference for gap in row.gaps}
                        and {'charge-intake:CHARGE-A:final-gap', 'charge-intake:CHARGE-A:receptor'}
                            <= {gap.reference for gap in row.gaps},
                        'route_raw_physical_path', row.id)
            for leg in row.legs:
                traversal(leg)
            if row.geometric_qualification is not None:
                station, corridor = document.ladle_station_clearance, document.ladle_corridor
                require(station is not None and corridor is not None and corridor.station_qualification is not None,
                        'route_station_qualification', row.id)
                digest = sha256(station.model_dump_json().encode()).hexdigest()
                require(station.world_sha256 == station.corridor_world_sha256 == document.world_sha256
                        and row.qualification_sha256 == digest == corridor.station_qualification.station_evidence_sha256
                        and corridor.geometric_status == row.geometric_qualification
                        and set(row.source_ids) & set(corridor.source_connection_ids)
                        and row.mode == 'ladle' and row.material_form == 'LIQUID_STEEL'
                        and row.status == 'gap' and len(row.legs) == 1
                        and row.legs[0].edge_ids == station.proven_forward_edge_ids
                        and row.legs[0].qualification_sha256 == digest
                        and 'operational_clearance_pending' in row.pending_checks,
                        'route_station_qualification', row.id)
            match row.status:
                case 'connected':
                    require(not row.gaps and row.from_port_id is not None and row.to_port_id is not None
                            and row.mode is not None and row.profile_id is not None, 'route_false_contact', row.id)
                    traversal(Traversal(mode=row.mode, profile_id=row.profile_id,
                        from_port_id=row.from_port_id, to_port_id=row.to_port_id,
                        node_ids=row.node_ids, edge_ids=row.edge_ids, length_m=row.length_m))
                case 'gap':
                    require(bool(row.gaps) and not row.node_ids and not row.edge_ids and row.length_m == 0,
                            'route_gap_traversal', row.id)
        for branch in route.branches:
            require(all(s in stages for s in branch.stage_ids) and all(t in transitions for t in branch.transition_ids)
                    and len(branch.stage_ids) == len(branch.transition_ids) + 1, 'route_branch_reference', branch.id)
            for tid, start, end in zip(branch.transition_ids, branch.stage_ids, branch.stage_ids[1:]):
                row = transitions[tid]
                require((row.branch_id, row.from_stage_id, row.to_stage_id) == (branch.id, start, end),
                        'route_branch_order', branch.id)
            selected = tuple(transitions[tid] for tid in branch.transition_ids)
            require(branch.gap_count == sum(len(row.gaps) for row in selected)
                    and (branch.status == 'gap') == any(row.status == 'gap' for row in selected),
                    'route_branch_status', branch.id)
        require(route.gap_count == sum(len(row.gaps) for row in route.transitions)
                and (route.status == 'gap') == any(row.status == 'gap' for row in route.transitions),
                'route_status', route.id)
    require(north_count == 26, 'route_raw_physical_path', 'expected thirteen process and thirteen raw-sea paths')
    rows = tuple(row for route in document.routes for row in route.transitions)
    branches = tuple(row for route in document.routes for row in route.branches)
    require(document.summary == TopologySummary(
        route_count=len(document.routes), branch_count=len(branches), transition_count=len(rows),
        connected_transition_count=sum(row.status == 'connected' for row in rows),
        gap_count=sum(len(row.gaps) for row in rows),
        traversal_count=sum(leg.geometry_status == 'geometry_only' for row in rows for leg in row.legs),
        complete_route_count=sum(row.status == 'connected' for row in document.routes),
        complete_branch_count=sum(row.status == 'connected' for row in branches),
        covered_connection_count=len({s for row in rows for s in row.source_ids if s.startswith('connection:')}),
        receipt_entry_count=sum(row.kind == 'receipt' for row in branches),
        source_function_count=len({row.equipment_id for route in document.routes for row in route.stages
                                   if row.role == 'source_function'}),
        connected_work_to_work_count=sum(row.status == 'connected'
            and row.from_port_id in ports and row.to_port_id in ports
            and ports[row.from_port_id].socket_id == ports[row.to_port_id].socket_id == 'work' for row in rows),
        pending_operation_count=sum(row.kind == 'operation' and row.status == 'gap' for row in rows),
        partial_transport_count=sum(row.status == 'gap' and any(leg.geometry_status == 'geometry_only' for leg in row.legs) for row in rows),
        blocked_geometry_leg_count=sum(leg.geometry_status == 'blocked_geometry' for row in rows for leg in row.legs),
        qualified_geometric_transition_count=sum(row.geometric_qualification is not None for row in rows)),
        'route_summary', 'counts disagree with paths')
    if root is not None:
        from tools.factory_world.miniature_routes import build_route_topology

        expected = build_route_topology(root)
        require(tuple(row.path for row in document.sources) == tuple(row.path for row in expected.sources),
                'route_source_inventory', 'source allowlist differs from current producer inputs')
        for source, actual in zip(document.sources, expected.sources, strict=True):
            path = (root / source.path).resolve()
            require(not Path(source.path).is_absolute() and path.is_relative_to(root.resolve()),
                    'route_source_path', source.path)
            require(source.sha256 == actual.sha256, 'route_source_hash', source.path)
        require(document == expected, 'route_source_binding', 'data differs from deterministic source projection')
    return document
