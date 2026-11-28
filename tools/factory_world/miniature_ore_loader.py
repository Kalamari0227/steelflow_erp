from dataclasses import dataclass
from hashlib import sha256
from math import dist
from pathlib import Path
from typing import Final

from pydantic import JsonValue

from app.operations.world_types import Footprint, Pose, require
from .charge_bypass_geometry import footprint_bounds
from .charge_bypass_models import ChargeBypass, HistoricalSource, Sample, Source
from .miniature_caster_geometry import array, integer, json_object, object_value
from .miniature_charge_bypass import BASELINE_PATH, BASELINE_SHA, Context, context
from .ore_loader_design import build_geometry, build_phases
from .ore_loader_models import OreLoader, Ratings, Receiver, Stockpile
from .ore_loader_source import external_source, read_source, registered_stockpile, verified_sources
from .ore_loader_validation import inspect_loader

CHARGE_PATH: Final = 'shared/miniature-charge-bypass.json'
CHARGE_SHA: Final = '654d93a9f891b881134b14259113cf12b7debde7cec98b84e958e6410c06619e'
IMPLEMENTATION: Final = ('ore_loader_models.py', 'ore_loader_source.py', 'ore_loader_material.py', 'ore_loader_design.py',
    'ore_loader_validation.py', 'miniature_ore_loader.py')


@dataclass(frozen=True, slots=True)
class LoaderContext:
    base: Context
    frozen: ChargeBypass
    sources: tuple[Source, ...]
    external_sources: tuple[HistoricalSource, ...]
    stockpile: Stockpile
    receiver: Receiver
    ratings: Ratings


def loader_context(root: Path) -> LoaderContext:
    for path, expected in ((BASELINE_PATH, BASELINE_SHA), (CHARGE_PATH, CHARGE_SHA)):
        require(sha256(read_source(root, path)).hexdigest() == expected, 'ore_frozen_baseline_hash', path)
    sources = list(verified_sources(root))
    external = (external_source(root),)
    frozen = ChargeBypass.model_validate_json(read_source(root, CHARGE_PATH))
    for source in frozen.sources:
        require(sha256(read_source(root, source.path)).hexdigest() == source.sha256, 'ore_frozen_source_hash', source.path)
    for source in frozen.historical_sources:
        path = Path(source.resolved_path)
        require(not any(p.is_symlink() for p in (path, *path.parents))
            and sha256(path.read_bytes()).hexdigest() == source.sha256, 'ore_historical_source_hash', source.source_path)
    base = context(root)
    require(base.source_ids == frozen.source_connection_ids and base.occurrences == frozen.occurrences,
        'ore_source_occurrences', 'original13x2')
    sources.extend(Source(path=p, sha256=sha256(read_source(root, p)).hexdigest()) for p in (BASELINE_PATH, CHARGE_PATH))
    for name in IMPLEMENTATION:
        path = 'tools/factory_world/' + name
        sources.append(Source(path=path, sha256=sha256(read_source(root, path)).hexdigest()))
    path = 'tools/build_miniature_ore_loader.py'
    sources.append(Source(path=path, sha256=sha256(read_source(root, path)).hexdigest()))
    stockpile = registered_stockpile(root)
    run = base.runs[0]
    deck = next(p for p in base.original if p.id in run.geometry_ids and p.role == 'belt_deck')
    bounds = footprint_bounds(Footprint(id='ore-receiver', owner_id='ore-receiver',
        pose=Pose(position=deck.position_m, yaw_rad=deck.yaw_rad), size_m=deck.size_m))
    require(run.edge_id == 'miniature:conveyor:0:out' and run.deck_start_m == (82.5, 12., -520.)
        and run.deck_end_m == (-198.5, 12., -520.) and run.belt_width_m == 1.4 and bounds.max[1] == 12.,
        'ore_first_belt_registration', run.id)
    handoff, end = (80.5, 12.01, -520.), (76.5, 12.01, -520.)
    receiver = Receiver(edge_id=run.edge_id, deck_id=deck.id, entry_m=run.deck_start_m,
        direction_m=(-1., 0., 0.), deck_bounds_m=bounds, handoff_m=handoff, downstream_m=end,
        downstream_distance_m=dist(handoff, end), release_height_m=.05)
    original = json_object(read_source(root, 'shared/factory-layout.json'))
    ore = next(object_value(v) for v in array(original['equipment']) if object_value(v)['id'] == 'ORE-SOURCE')
    recipes = json_object(read_source(root, 'backend/app/data/operations_routes.json'))
    source_recipes = tuple(object_value(v) for v in array(recipes['recipes']) if object_value(v)['source_equipment_id'] == 'ORE-SOURCE')
    require(len(source_recipes) == 13 and {str(v['product_id']) for v in source_recipes}
        == {v.split(':')[1] for v in base.source_ids} and all(v['initial_kg'] == 20000 and v['input_form'] == 'ORE'
        for v in source_recipes), 'ore_tracked_mass', 'actual source recipes')
    ports = tuple(p for p in base.world.ports if p.owner_id == 'ORE-SOURCE')
    require(len(ports) == 3 and all(p.capacity_kg == 500000 for p in ports), 'ore_original_ports', 'nominal generic')
    raw = object_value(json_object(read_source(root, BASELINE_PATH))['raw_corridor'])
    measurement = object_value(raw['source_measurement'])
    ratings = Ratings(planned_tracked_metal_kg=integer(source_recipes[0]['initial_kg']),
        original_stock_capacity_kg=integer(ore['capacity_kg']), generic_port_capacity_kg=ports[0].capacity_kg,
        conveyor_socket_rating_kg=integer(measurement['socket_declared_max_load_kg']))
    return LoaderContext(base, frozen, tuple(sources), external, stockpile, receiver, ratings)


def candidate(ctx: LoaderContext) -> OreLoader:
    geometry = build_geometry(ctx.stockpile)
    phases = build_phases(geometry)
    proof = inspect_loader(ctx, geometry, phases)
    return OreLoader(baseline_sha256=BASELINE_SHA, charge_bypass_sha256=CHARGE_SHA,
        world_sha256=ctx.frozen.world_sha256, sources=ctx.sources, external_sources=ctx.external_sources,
        source_connection_ids=ctx.base.source_ids, occurrences=ctx.base.occurrences,
        source=ctx.stockpile, sample=Sample(), geometry=geometry, phases=phases,
        receiver=ctx.receiver, ratings=ctx.ratings, proof=proof,
        limitations=('Original source gap stays PENDING in immutable3528; this is a separate new project mechanism.',
            'Synthetic unweighed20mm surface grain; original bulk is not discretized or certified, and bounded material preparation is PENDING.',
            'Finite source-derived prepared ridge supports the grain before actual disengaged twin forks insert and acquire it.',
            'Source scene geometry is registered in XZ only; only the two exact planning proxies become an explicitly open source yard.',
            'Foundations, long gantry spans, hoist, collection force, gross payload, WLL, industrial throughput and custody remain PENDING.',
            'Old stock/reclaimer/stacker/socket figures refer to their own roles; planned20000kg is tracked metal, not this sample mass or ore gross.'))


def build_ore_loader(root: Path) -> OreLoader:
    ctx = loader_context(root)
    result = candidate(ctx)
    require(all(sha256(read_source(root, s.path)).hexdigest() == s.sha256 for s in result.sources),
        'ore_source_changed', 'during source and geometry proof')
    require((external_source(root),) == result.external_sources, 'ore_external_source_changed', 'primitive source')
    return result


def validate_ore_loader(value: OreLoader | JsonValue | bytes, root: Path) -> OreLoader:
    match value:
        case str() | bytes():
            parsed = OreLoader.model_validate_json(value)
        case _:
            parsed = OreLoader.model_validate(value)
    expected = candidate(loader_context(root))
    require(parsed == expected, 'ore_descriptor', 'deterministic source-bound loader design')
    return parsed
