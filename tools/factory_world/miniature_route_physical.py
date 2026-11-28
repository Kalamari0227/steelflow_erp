from dataclasses import dataclass
from math import dist

from app.operations.miniature_route_topology import (
    TopologyEdge, TopologyNode, TopologyOwner, TopologyPort, Traversal,
)
from app.operations.world_types import require
from tools.factory_world.miniature_raw_corridor import RawCorridor


@dataclass(frozen=True, slots=True)
class PhysicalDeckGraph:
    nodes: tuple[TopologyNode, ...]
    ports: tuple[TopologyPort, ...]
    edges: tuple[TopologyEdge, ...]
    owners: tuple[TopologyOwner, ...]
    paths: tuple[Traversal, ...]


def build_physical_decks(raw: RawCorridor) -> PhysicalDeckGraph:
    nodes, ports, edges, owners, paths = [], [], [], [], []
    for index, run in enumerate(raw.runs):
        start = TopologyNode(id=f'v2:t7:raw:deck:{index}:start', position_m=run.deck_start_m, modes=('conveyor',))
        end = TopologyNode(id=f'v2:t7:raw:deck:{index}:end', position_m=run.deck_end_m, modes=('conveyor',))
        entry = TopologyPort(id=start.id + ':port', owner_id=run.id, socket_id='physical-deck-start',
                             node_id=start.id, modes=('conveyor',), capacity_kg=None)
        exit_port = TopologyPort(id=end.id + ':port', owner_id=run.id, socket_id='physical-deck-end',
                                 node_id=end.id, modes=('conveyor',), capacity_kg=None)
        length = dist(start.position_m, end.position_m)
        require(length > 0 and abs(length - run.deck_length_m) <= 1e-6,
                'route_physical_deck_length', run.id)
        edge = TopologyEdge(id=run.id + ':physical-deck:edge', from_node_id=start.id, to_node_id=end.id,
            mode='conveyor', points_m=(start.position_m, end.position_m), length_m=length,
            profile_ids=('conveyor',), geometry_basis='source_physical_deck', source_edge_id=run.edge_id)
        path = Traversal(id=run.id + ':physical-deck', mode='conveyor', profile_id='conveyor',
            from_port_id=entry.id, to_port_id=exit_port.id, node_ids=(start.id, end.id),
            edge_ids=(edge.id,), length_m=length, geometry_basis='source_physical_deck', source_edge_id=run.edge_id)
        nodes.extend((start, end))
        ports.extend((entry, exit_port))
        edges.append(edge)
        owners.append(TopologyOwner(id=run.id, kind='equipment',
            position_m=tuple((a + b) / 2 for a, b in zip(start.position_m, end.position_m)), yaw_rad=run.yaw_rad))
        paths.append(path)
    return PhysicalDeckGraph(tuple(nodes), tuple(ports), tuple(edges), tuple(owners), tuple(paths))
