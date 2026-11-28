from dataclasses import dataclass, replace
from collections import Counter, defaultdict
from pathlib import Path

from app.operations.world_contract import FactoryWorld
from app.operations.world_types import require
from tools.factory_world.builder import Builder
from tools.factory_world.design import FLEET, SIZES
from app.operations.world_layout_paths import reachable
from tools.factory_world.production import HallLine, lines, make_hall
from tools.factory_world.miniature_infrastructure import (
    facilities, mode_corridors, parking, raw_conveyor, roads, service_routes)
from tools.factory_world.miniature_bindings import add_equipment_policy_coverage
from tools.factory_world.crossings import register_crossings


@dataclass(frozen=True, slots=True)
class LayoutProfile:
    id: str
    halls: tuple[HallLine, ...]
    west_service_x: float
    east_service_x: float
    north_receiving_z: float
    south_dispatch_z: float


def hall_length(line: HallLine) -> float:
    return sum(SIZES[machine.kind][0] + 24 for machine in line.machines) + 80


def miniature_profile() -> LayoutProfile:
    source = {line.zone: line for line in lines()}
    ribbons = (
        ('carbon-upstream', 'casting-slab', 'casting-bloom', 'casting-billet'),
        ('hr', 'plate', 'hot-rolling-reserve'),
        ('wire', 'cr'), ('gi', 'ga'), ('hgi', 'eg'), ('go', 'ngo'),
        ('sts-hr', 'sts-plate'), ('sts-cr', 'ti-hr', 'ti-cr'), ('ti-sheet', 'ti-plate'),
    )
    placements = []
    z = 0.0
    east = 0.0
    for index, ribbon in enumerate(ribbons):
        x = (0, 80, 140, 0, 100, 0, 60, 0, 180)[index]
        for offset, name in enumerate(ribbon):
            line = source[name]
            stagger = 60.0 if len(ribbon) == 2 and offset % 2 else 0.0
            placements.append(replace(line, origin=(x, 0, z + stagger)))
            x += hall_length(line) + 160
            east = max(east, x - 160)
        z += 300 if index in (0, 1, 2) else 280
    require({line.zone for line in placements} == set(source), 'profile_hall_coverage', 'production')
    return LayoutProfile('miniature-world-v1', tuple(placements), -160, east + 160, -480, z + 280)


def production_draft() -> Builder:
    b = Builder()
    for line in miniature_profile().halls:
        make_hall(b, line, handling=False, electrical_turn=False)
    return b


def draft_miniature(root: Path) -> Builder:
    profile = miniature_profile()
    b = production_draft()
    facilities(b, profile.south_dispatch_z)
    parking(b, profile.east_service_x, profile.south_dispatch_z)
    targets = mode_corridors(b, profile.east_service_x, profile.south_dispatch_z)
    raw_conveyor(b)
    roads(b, profile.west_service_x, profile.east_service_x)
    service_routes(b, targets)
    add_equipment_policy_coverage(b, root)
    register_crossings(b)
    return b


def validate_service_bays(world: FactoryWorld) -> None:
    require(world.spatial is not None, 'spatial_required', 'world')
    spatial = world.spatial
    profiles = {p.id: p for p in spatial.profiles}
    slots = {s.id: s for s in world.slots}
    policies = {p.segment_id: p for p in spatial.segment_policies}
    require(Counter(profiles[p.profile_id].kind for p in spatial.parking) == Counter(FLEET),
            'parking_capacity', 'miniature exact fleet')
    services = {'road': ('WAREHOUSE', 'dock'), 'rail': ('transfer:rail', 'load'),
                'hot_metal': ('transfer:hot_metal', 'load'), 'ladle': ('transfer:ladle', 'load')}
    for bay in spatial.parking:
        profile = profiles[bay.profile_id]
        start = slots[bay.slot_id].node_id
        owner, socket_id = services.get(profile.mode, (
            'RAW-SHIP' if bay.id.endswith(('ship:01', 'ship:02')) else 'SHIP', 'hold'))
        target = next(p.node_id for p in world.ports if p.owner_id == owner and p.socket_id == socket_id)
        adjacency = defaultdict(set)
        for segment in world.segments:
            if profile.id in policies[segment.id].profile_ids:
                adjacency[segment.from_node_id].add(segment.to_node_id)
        require(target in reachable(adjacency, start) and start in reachable(adjacency, target),
                'parking_service_path', bay.id)
        routes = [r for r in spatial.routes if r.profile_id == profile.id]
        require(any(r.kind == 'loaded' and r.from_node_id == start and r.to_node_id == target for r in routes)
                and any(r.kind == 'empty_return' and r.from_node_id == target and r.to_node_id == start for r in routes)
                and any(r.kind == 'holding' and r.to_node_id == start for r in routes),
                'parking_route', bay.id)


def assemble_miniature(root: Path) -> FactoryWorld:
    b = draft_miniature(root)
    world = b.finish()
    validate_service_bays(world)
    pending = [port.id for port in b.ports if port.socket_id == 'work'
               and not any(port.id in crane.pick_port_ids and port.id in crane.drop_port_ids
                           for crane in b.cranes)]
    require(not pending, 'hardware_contact_pending', pending[0] if pending else '')
    return world
