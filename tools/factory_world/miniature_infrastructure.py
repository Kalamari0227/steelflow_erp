from collections import defaultdict

from app.operations.world_spatial_types import RailBlock, SpatialBerth, SpatialParking, SpatialStop, SpatialZone
from app.operations.world_types import Slot
from app.operations.world_types import require
from app.operations.world_clearance import swept_hits
from app.operations.world_trajectory import fillet_trajectory
from tools.factory_world.builder import Builder, socket
from tools.factory_world.design import FLEET, Placement
from tools.factory_world.logistics import RECEIPTS
from tools.factory_world.networks import shortest
from tools.factory_world.production import HallLine, Machine, make_hall
from tools.factory_world.road_topology import RoadPlan, Span


def facilities(b: Builder, south: float) -> None:
    for row, definitions, z in (
        ('sources', (('ORE-SOURCE', 'stock'), ('SCRAP-SOURCE', 'stock'), ('TI-SOURCE', 'stock')), -400),
        ('logistics', (('FINAL-INSPECTION', 'inspection'), ('PACKAGING', 'packaging'),
                       ('WAREHOUSE', 'stock'), ('PORT', 'port'), ('SHIP-TERMINAL', 'stock')), south),
        ('outer-customer', (('CUSTOMER', 'delivery'),), south + 1200),
    ):
        x = -900.0 if row == 'outer-customer' else 0.0
        for identity, kind in definitions:
            line = HallLine('facility-' + identity.lower(), row, (x, 0, z), (Machine(identity, kind),))
            make_hall(b, line, handling=False, electrical_turn=False)
            from tools.factory_world.miniature_layout import hall_length
            x += hall_length(line) + 120
    stations = []
    for index, form in enumerate(RECEIPTS):
        stations.append(('receipt:' + form, 'receiving', (index % 7) * 130, -700 - (index // 7) * 160))
    for index, name in enumerate(('arrival-gate', 'weighbridge', 'receiving-inspection', 'unload', 'quarantine', 'reinspect')):
        stations.append(('receiving:' + name, 'receiving', index * 170, -1080))
    for group, names, z in (
        ('quality', ('inspect', 'quarantine', 'reinspect', 'package', 'store', 'custody'), south + 310),
        ('road-dispatch', ('dispatch', 'wait', 'load', 'secure', 'weigh', 'gate-out', 'customer-unload', 'customer-accept'), south + 480),
    ):
        stations.extend((group + ':' + name, group, index * 150, z) for index, name in enumerate(names))
    stations.extend((('raw:unloader', 'receiving', 1200, -700), ('raw:stacker', 'receiving', 1380, -700)))
    for identity, zone, x, z in stations:
        b.owner(Placement(identity, identity.split(':')[-1], zone, (x, 0, z), (24, 12, 20)),
                (socket('work', (0, 2, 0)), socket('dock', (0, 2, 40))))
        b.owners[-1] = b.owners[-1].model_copy(update={'modes': ('roller', 'road')})
        b.port(identity, b.owners[-1].sockets[0], 'roller')
        b.port(identity, b.owners[-1].sockets[1], 'road')
    merged = defaultdict(list)
    for zone in b.zones:
        merged[zone.id].extend(zone.owner_ids)
    for identity, zone, _, _ in stations:
        merged[zone].append(identity)
    b.zones[:] = [SpatialZone(id=key, name=key, owner_ids=tuple(value)) for key, value in merged.items()]


def parking(b: Builder, east: float, south: float) -> None:
    road_index = rail_index = 0
    ids = []
    for kind, count in FLEET.items():
        profile = next(p for p in b.profiles if p.id == kind)
        for index in range(count):
            match profile.mode:
                case 'road':
                    group, ordinal = divmod(road_index, 36)
                    point = ((ordinal % 18) * 40, 2,
                             -1320 - (ordinal // 18) * 90 if group == 0 else south + 700 + (ordinal // 18) * 90)
                    road_index += 1
                case 'rail':
                    point = (rail_index * 110, 3, south + 1000)
                    rail_index += 1
                case 'hot_metal': point = (index * 100, 4, -180)
                case 'ladle': point = (index * 100, 4, -80)
                case 'sea': point = (east + 800 + (index % 2) * 500, 15, -400 if index < 2 else south)
                case _: raise ValueError(profile.mode)
            identity = f'bay:{kind}:{index + 1:02}'
            b.owner(Placement(identity, 'parking', 'fleet', (point[0], -.2, point[2]),
                (profile.size_m[0] + 4, .2, profile.size_m[2] + 4), profile.mode),
                (socket('park', (0, point[1] + .2, 0)),))
            port = b.port(identity, b.owners[-1].sockets[0], profile.mode)
            slot = Slot(id='v2:s:' + identity, owner_id=identity, socket_id='park', node_id=port.node_id, capacity_kg=500000)
            b.slots.append(slot)
            b.parking.append(SpatialParking(id='parking:' + identity, slot_id=slot.id, profile_id=kind, capacity_positions=1))
            b.stops.append(SpatialStop(id='staging:' + identity, node_id=port.node_id, kind='staging', profile_ids=(kind,)))
            ids.append(identity)
    b.zones.append(SpatialZone(id='fleet', name='Receiving and dispatch service bays', owner_ids=tuple(ids)))


def transfer_station(b: Builder, mode: str, x: float, y: float, z: float) -> str:
    identity = 'transfer:' + mode
    dock_z = {'rail': -100, 'hot_metal': -140, 'ladle': -40}[mode]
    b.owner(Placement(identity, 'transfer', 'service-' + mode, (x, 0, z - 60), (24, 12, 20), mode),
            (socket('load', (0, y, 60)), socket('dock', (0, 2, dock_z))))
    b.owners[-1] = b.owners[-1].model_copy(update={'modes': (mode, 'road')})
    load = b.port(identity, b.owners[-1].sockets[0], mode)
    b.port(identity, b.owners[-1].sockets[1], 'road')
    return load.node_id


def mode_corridors(b: Builder, east: float, south: float) -> dict[str, str]:
    targets = {}
    for mode, y, z in (('rail', 3, south + 1000), ('hot_metal', 4, -180), ('ladle', 4, -80)):
        target = transfer_station(b, mode, -500, y, z)
        targets[mode] = target
        nodes = sorted((n for n in b.nodes if n.modes == (mode,)), key=lambda n: n.position[0])
        lead = b.node('miniature:' + mode + ':lead', (-700, y, z), mode)
        tail_x = max(n.position[0] for n in nodes) + 300
        tail = b.node('miniature:' + mode + ':tail', (tail_x, y, z), mode)
        if mode == 'rail':
            destination_station(b, 'rail', (tail_x, y, z))
        ids = [lead, *(n.id for n in nodes), tail]
        if mode == 'rail':
            tail_x += 300
            ids.append(b.node('miniature:rail:destination-buffer', (tail_x, y, z), mode))
        segments = []
        for index, pair in enumerate(zip(ids, ids[1:])):
            segments.extend(b.both(f'miniature:{mode}:{index}', pair, mode))
        block = 'block:miniature:' + mode
        b.blocks.append(RailBlock(id=block, segment_ids=tuple(segments), usable_length_m=tail_x + 700,
                                  clearance_m=5, reverse_allowed=True))
        b.policies[:] = [p.model_copy(update={'rail_block_ids': (block,)}) if p.segment_id in segments else p for p in b.policies]
    hubs = []
    for name, z in (('raw', -400), ('product', south)):
        quay = 'quay:' + name
        b.owner(Placement(quay, 'berth', 'berth-' + name, (east + 50, 0, z), (100, 20, 30), 'road'),
                (socket('work', (0, 2, 0)), socket('dock', (0, 2, 160))))
        b.owners[-1] = b.owners[-1].model_copy(update={'modes': ('roller', 'road')})
        b.port(quay, b.owners[-1].sockets[0], 'roller')
        b.port(quay, b.owners[-1].sockets[1], 'road')
        vessel = 'RAW-SHIP' if name == 'raw' else 'SHIP'
        b.owner(Placement(vessel, 'ship', 'berth-' + name, (east + 300, 0, z), (150, 25, 30), 'sea'),
                (socket('hold', (0, 15, 0)),))
        b.owners[-1] = b.owners[-1].model_copy(update={'kind': 'ship'})
        hold = b.port(vessel, b.owners[-1].sockets[0], 'sea')
        targets['sea:' + name] = hold.node_id
        nodes = sorted((n for n in b.nodes if n.modes == ('sea',) and n.position[2] == z), key=lambda n: n.position[0])
        hub = b.node('miniature:sea:coast:' + name, (east + 1900, 15, z), 'sea')
        hubs.append(hub)
        destination = destination_station(b, 'sea-' + name, (east + 2500, 15, z))
        segments = []
        ids = [*(n.id for n in nodes), hub, destination]
        for index, pair in enumerate(zip(ids, ids[1:])):
            segments.extend(b.both(f'miniature:sea:{name}:{index}', pair, 'sea'))
        berth = 'berth:' + name
        b.berths.append(SpatialBerth(id=berth, segment_ids=tuple(segments), port_ids=(hold.id,), usable_length_m=300, depth_m=30))
        b.policies[:] = [p.model_copy(update={'berth_ids': (berth,)}) if p.segment_id in segments else p for p in b.policies]
    channel = b.both('miniature:sea:coastal-channel', tuple(hubs), 'sea')
    b.berths[:] = [row.model_copy(update={'segment_ids': row.segment_ids + channel}) for row in b.berths]
    b.policies[:] = [p.model_copy(update={'berth_ids': tuple(row.id for row in b.berths)})
                    if p.segment_id in channel else p for p in b.policies]
    return targets


def destination_station(b: Builder, name: str, point: tuple[float, float, float]) -> str:
    mode = 'rail' if name == 'rail' else 'sea'
    x, y, z = point
    identity = 'miniature:destination:' + name
    b.owner(Placement(identity, 'customer', 'outer-customer', (x + 200, 0, z + 120),
                      (100, 20, 40), mode),
            (socket('unload', (-200, y, -120)), socket('road', (0, 2, 80))))
    b.owners[-1] = b.owners[-1].model_copy(update={'kind': 'customer', 'modes': (mode, 'road')})
    if mode == 'rail':
        node = next(n for n in b.nodes if n.position == point and n.modes == ('rail',))
        from app.operations.world_types import Port
        port = Port(id='v2:p:' + identity + ':unload', owner_id=identity, socket_id='unload',
                    node_id=node.id, capacity_kg=500000, modes=('rail',))
        b.ports.append(port)
    else:
        port = b.port(identity, b.owners[-1].sockets[0], mode)
    b.port(identity, b.owners[-1].sockets[1], 'road')
    return port.node_id


def roads(b: Builder, west: float, east: float) -> None:
    plan = RoadPlan(b)
    nodes = [n for n in b.nodes if n.modes == ('road',)]
    north = min(n.position[2] for n in nodes)
    south = max(n.position[2] for n in nodes)
    west = min(west, min(n.position[0] for n in nodes) - 120)
    east = max(east, max(n.position[0] for n in nodes) + 120)
    plan.add(Span((west, 2, north), (west, 2, south)))
    plan.add(Span((east, 2, north), (east, 2, south)))
    plan.add(Span((west, 2, north), (east, 2, north)))
    plan.add(Span((west, 2, south), (east, 2, south)))
    grouped = defaultdict(list)
    for node in nodes:
        grouped[node.position[2]].append(node.position)
    for z, points in sorted(grouped.items()):
        preferred = west if sum(point[0] for point in points) / len(points) < (west + east) / 2 else east
        candidates = (preferred, east if preferred == west else west)
        clear = None
        for spine in candidates:
            span = Span((min(spine, min(point[0] for point in points)), 2, z),
                        (max(spine, max(point[0] for point in points)), 2, z))
            trajectory = fillet_trajectory((span.start, span.end), 0)
            if not any(swept_hits(trajectory, box, profile) for box in b.footprints
                       for profile in b.profiles if profile.mode == 'road'):
                clear = span
                break
        require(clear is not None, 'road_apron_obstructed', str(z))
        plan.add(clear)
    plan.finish()


def raw_conveyor(b: Builder) -> None:
    node_positions = {node.id: node.position for node in b.nodes}
    ore = node_positions[next(p.node_id for p in b.ports if p.owner_id == 'ORE-SOURCE' and p.socket_id == 'work')]
    charge = node_positions[next(p.node_id for p in b.ports if p.owner_id == 'CHARGE-A' and p.socket_id == 'work')]
    points = ((ore[0], 12, -520), (-200, 12, -520), (-200, 12, -100), (charge[0], 12, -100))
    nodes = []
    for index, point in enumerate(points):
        identity = 'raw-belt:' + str(index)
        b.owner(Placement(identity, 'conveyor', 'raw-yard', (point[0], 0, point[2] + 40),
                          (4, 10, 4), 'conveyor'), (socket('belt', (0, 12, -40)),))
        nodes.append(b.port(identity, b.owners[-1].sockets[0], 'conveyor').node_id)
    segments = []
    for index, pair in enumerate(zip(nodes, nodes[1:])):
        segments.extend(b.both('miniature:conveyor:' + str(index), pair, 'conveyor'))
    forward = tuple(s for s in segments if s.endswith(':out'))
    back = tuple(s for s in reversed(segments) if s.endswith(':back'))
    b.route('raw:loaded', 'conveyor', forward, 'loaded')
    b.route('raw:empty', 'conveyor', back, 'empty_return')
    b.route('raw:holding', 'conveyor', (forward[0],), 'holding')
    b.zones.append(SpatialZone(id='raw-yard', name='Source-derived elevated raw corridor',
                              owner_ids=tuple('raw-belt:' + str(i) for i in range(len(points)))))


def service_routes(b: Builder, targets: dict[str, str]) -> None:
    slots = {s.id: s for s in b.slots}
    targets['road'] = next(p.node_id for p in b.ports if p.owner_id == 'WAREHOUSE' and p.socket_id == 'dock')
    for bay in b.parking:
        profile = next(p for p in b.profiles if p.id == bay.profile_id)
        start = slots[bay.slot_id].node_id
        key = profile.mode
        if key == 'sea':
            key += ':raw' if bay.id.endswith(('ship:01', 'ship:02')) else ':product'
        target = targets[key]
        out = shortest(b, (start, target), profile.id)
        back = shortest(b, (target, start), profile.id)
        b.route('loaded:' + bay.id, profile.id, out, 'loaded')
        b.route('empty:' + bay.id, profile.id, back, 'empty_return')
        b.route('holding:' + bay.id, profile.id, (back[-1],), 'holding')
