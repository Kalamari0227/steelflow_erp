from dataclasses import dataclass
from hashlib import sha256
import json
from math import dist
from pathlib import Path

from app.operations.world_contract import FactoryWorld
from app.operations.world_types import require
from .charge_bypass_design import build_design
from .charge_bypass_models import Baseline, ChargeBypass, Equipment, HistoricalSource, Occurrence, Sample, Source
from .miniature_charge_intake import GLB, MANIFEST, PINS, ChargeSource, build_charge_intake, measure_source, verified_sources
from .miniature_layout import draft_miniature
from .miniature_raw_corridor import HISTORY, Primitive, RawRun, verified_sources as verified_raw_sources

BASELINE_PATH = 'shared/miniature-route-topology.json'
BASELINE_SHA = '3528d27d9c75ff50b9968b37f141d7d88ffc5963a7b7fdedeb5c03efdc0c65f6'
WORLD_SHA = '109c5721235b740c50bb548bd8d0600643c39db2b64d00e0d4b4aa4f24c654fc'
IMPLEMENTATION = ('charge_bypass_models.py', 'charge_bypass_geometry.py', 'charge_bypass_design.py',
    'charge_bypass_validation.py', 'miniature_charge_bypass.py')


@dataclass(frozen=True, slots=True)
class Context:
    world: FactoryWorld
    source: ChargeSource
    runs: tuple[RawRun, ...]
    original: tuple[Primitive, ...]
    sources: tuple[Source, ...]
    historical_sources: tuple[HistoricalSource, ...]
    occurrences: tuple[Occurrence, ...]
    source_ids: tuple[str, ...]
    landing_y: float
    landing_residual: float
    baseline: Baseline


def context(root: Path) -> Context:
    def read(relative: str) -> bytes:
        path = root / relative
        require(not any(p.is_symlink() for p in (path, *path.parents)), 'bypass_symlink', relative)
        return path.read_bytes()
    raw = read(BASELINE_PATH)
    require(sha256(raw).hexdigest() == BASELINE_SHA, 'bypass_baseline_hash', BASELINE_PATH)
    baseline = json.loads(raw)
    charge_sources = verified_sources(root)
    world = draft_miniature(root).finish()
    require(sha256(world.model_dump_json().encode()).hexdigest() == WORLD_SHA == baseline['world_sha256'],
        'bypass_world_hash', 'original world')
    intake = build_charge_intake(world, root)
    source = measure_source(read(MANIFEST), read(GLB))
    sources = [Source(path=BASELINE_PATH, sha256=BASELINE_SHA)]
    sources.extend(Source(path=s.path, sha256=s.sha256) for s in charge_sources)
    historical = []
    for s in verified_raw_sources(root):
        if s.path.startswith(HISTORY + '/'):
            path = Path(s.resolved_path)
            require(not any(p.is_symlink() for p in (path, *path.parents)), 'bypass_historical_symlink', str(path))
            historical.append(HistoricalSource(source_path=s.path, resolved_path=s.resolved_path, sha256=s.sha256))
            continue
        value = Source(path=s.path, sha256=s.sha256)
        if value not in sources:
            sources.append(value)
    for filename in IMPLEMENTATION:
        relative = 'tools/factory_world/' + filename
        sources.append(Source(path=relative, sha256=sha256(read(relative)).hexdigest()))
    relative = 'tools/build_miniature_charge_bypass.py'
    sources.append(Source(path=relative, sha256=sha256(read(relative)).hexdigest()))
    registry = json.loads(read('shared/coverage-registry.json'))
    refs = {r['product_id']: r for r in registry['observed_inventory']['compiled_connections']
        if (r['from_equipment_id'], r['to_equipment_id']) == ('ORE-SOURCE', 'CHARGE-A')}
    require(len(refs) == 13, 'bypass_source_roster', 'original ORE references')
    occurrences = []
    for route in baseline['routes']:
        stages = {s['id']: s for s in route['stages']}
        transitions = {s['id']: s for s in route['transitions']}
        kinds = []
        for branch in route['branches']:
            for i, tid in enumerate(branch['transition_ids']):
                t = transitions[tid]
                a, b = stages[t['from_stage_id']], stages[t['to_stage_id']]
                if (a['equipment_id'], b['equipment_id']) != ('ORE-SOURCE', 'CHARGE-A'):
                    continue
                p = route['product_id']
                require(p in refs and t['branch_id'] == branch['id']
                    and branch['stage_ids'][i:i + 2] == [a['id'], b['id']]
                    and t['mode'] == 'conveyor' and t['cargo'] == 'material'
                    and a['output_form'] == b['input_form'] == t['material_form'] == 'ORE'
                    and t['status'] == 'gap' and t['to_port_id'] is None
                    and t['from_port_id'] == 'v2:p:ORE-SOURCE:work', 'bypass_occurrence', tid)
                if branch['kind'] == 'process':
                    require(t['source_ids'][:2] == [refs[p]['id'], refs[p]['path_id']]
                        and a['role'] == 'boundary' and b['source_step_id'] == 'cs-charge', 'bypass_process', tid)
                else:
                    require(branch['kind'] == 'raw_receipt' and branch['id'] == p + ':raw-sea'
                        and a['source_ids'] == ['scope:raw-sea:yard-store']
                        and b['source_ids'] == ['scope:raw-sea:process-feed']
                        and t['source_ids'] == a['source_ids'] + b['source_ids'], 'bypass_sea_twin', tid)
                kinds.append(branch['kind'])
                occurrences.append(Occurrence(id=tid, product_id=p, branch_id=branch['id'],
                    source_connection_id=refs[p]['id'], from_stage_id=a['id'], to_stage_id=b['id']))
        require(sorted(kinds) == (['process', 'raw_receipt'] if route['product_id'] in refs else []),
            'bypass_twin_count', route['id'])
    require(len(occurrences) == len({o.id for o in occurrences}) == 26, 'bypass_occurrences', '13x2')
    runs = tuple(RawRun.model_validate(r) for r in baseline['raw_corridor']['runs'])
    original = tuple(Primitive.model_validate(p) for p in baseline['raw_corridor']['geometry'])
    mesh = next(m for m in source.meshes if m.name == 'feed_chute')
    vertices = tuple(mesh.vertices[i] for i in mesh.triangles[184])
    a, b, c = vertices
    u, v = tuple(b[i] - a[i] for i in range(3)), tuple(c[i] - a[i] for i in range(3))
    normal = (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    require(normal[1] > 0., 'bypass_landing_face', 'feed_chute:184')
    heights = tuple(a[1] - (normal[0] * (x - 54. - a[0]) + normal[2] * (z - 10. - a[2])) / normal[1]
        for x in (53.94, 53.96) for z in (10.10, 10.12))
    landing_y = max(heights)
    comparison = Baseline(terminal_gap_m=intake.final_gap.horizontal_m,
        corner_gaps_m=tuple(dist(a.deck_end_m, b.deck_start_m) for a, b in zip(runs, runs[1:])),
        blockers=tuple(b.reference_id for b in intake.final_gap.blockers),
        detail='Original straight transfer rejected: actual raw-belt footprint, ladle sweep and intact north wall. Original corner gaps retained.')
    return Context(world, source, runs, original, tuple(sources), tuple(historical), tuple(occurrences),
        tuple(sorted(r['id'] for r in refs.values())), landing_y, max(heights) - min(heights), comparison)


def candidate(ctx: Context) -> ChargeBypass:
    from .charge_bypass_validation import inspect_design
    geometry, mechanisms, apertures, gates = build_design(ctx.runs, ctx.landing_y)
    sample = Sample()
    proof = inspect_design(ctx, geometry, mechanisms, apertures, gates, sample)
    return ChargeBypass(baseline_sha256=BASELINE_SHA, world_sha256=WORLD_SHA, sources=ctx.sources,
        historical_sources=ctx.historical_sources,
        source_connection_ids=ctx.source_ids, occurrences=ctx.occurrences,
        source_equipment=Equipment(source_glb_path=GLB, source_glb_sha256=PINS[GLB], position_m=(54., 0., 10.)),
        sample=sample, baseline=ctx.baseline, geometry=geometry, mechanisms=mechanisms,
        apertures=apertures, gate_scenarios=gates, proof=proof,
        limitations=('20mm kinematic design sample only; no mass, loose-ore behaviour, parcel custody, WLL or throughput certified.',
            'New wall opening, framing, foundations, long-span girders and powered lifting require structural engineering approval.',
            'Original CHARGE pose is held at source1.5s throughout release; native animation looping is not authorised.',
            '13 original references and26 occurrences remain operationally PENDING; original route fixture is immutable.'))


def build_charge_bypass(root: Path) -> ChargeBypass:
    ctx = context(root)
    result = candidate(ctx)
    require(ctx.sources == context(root).sources, 'bypass_source_changed', 'during build')
    return result


def validate_charge_bypass(value: ChargeBypass | dict | str | bytes, root: Path) -> ChargeBypass:
    parsed = ChargeBypass.model_validate_json(value) if isinstance(value, (str, bytes)) else ChargeBypass.model_validate(value)
    ctx = context(root)
    require(parsed == candidate(ctx), 'bypass_descriptor', 'deterministic source-bound design')
    return parsed
