import ast
from hashlib import sha256
from pathlib import Path
from typing import ClassVar, Literal, NotRequired, TypedDict

from pydantic import BaseModel, ConfigDict, PositiveInt

from app.operations.catalog import OperationRoute, load_catalog
from app.operations.layout import load_factory_layout
from app.operations.motion_bindings import FORM_FAMILIES
from app.operations.route_entry_policy import StockPolicy
from tools.qa.coverage import file_proof, parse_registry
from tools.qa.coverage_expectations import require
from tools.qa.coverage_inventory import LiveInventory


class Source(TypedDict):
    path: str
    sha256: str


class SourceRef(Source):
    pointer: str


class Parcel(TypedDict):
    id: str
    net_kg: int
    form: str


class NominalFormMatch(TypedDict):
    material_form: str
    canonical_families: list[str]
    matched_source_form: str
    method: Literal['literal', 'canonical_family']
    scope: Literal['nominal_rating_lookup_only']
    source_refs: list[SourceRef]


class Rating(TypedDict):
    kind: Literal['source_socket_limit_kg', 'fleet_payload_limit_kg',
                  'equipment_process_limit_kg', 'source_fixture_net_kg']
    value_kg: int
    owner_id: str
    role: str
    forms: list[str]
    source_refs: list[SourceRef]
    asset_id: NotRequired[str]
    variant_id: NotRequired[str]
    socket_id: NotRequired[str]
    node_id: NotRequired[str]
    source_material_version_id: NotRequired[str]
    form_match: NotRequired[NominalFormMatch]
    source_binding_status: NotRequired[Literal['NOMINAL_ONLY_RUNTIME_UNVERIFIED']]


class ConnectionLoad(TypedDict):
    connection_id: str
    product_id: str
    from_equipment_id: str
    to_equipment_id: str
    from_step_id: str | None
    to_step_id: str | None
    ordinal: int
    status: Literal['PENDING']
    planned_net_per_piece_kg: int | None
    piece_count: int
    parcels: list[Parcel]
    mass_basis: Literal['compiled_lineage', 'recipe_initial', 'unknown']
    source_refs: list[SourceRef]
    ratings: list[Rating]
    lifted_gross_kg: None
    support_reaction_kg: None
    pending_reasons: list[str]


class RouteLoads(TypedDict):
    schema_version: Literal[1]
    status: Literal['PENDING']
    sources: list[Source]
    connections: dict[str, ConnectionLoad]


class Projection(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(frozen=True, extra='ignore')


class Node(Projection):
    id: str


class Lod(Projection):
    level: int
    nodes: tuple[Node, ...]


class Socket(Projection):
    id: str
    node_id: str
    role: str
    forms: tuple[str, ...]
    max_load_kg: PositiveInt


class Asset(Projection):
    id: str
    kind: str
    variant: str
    placement_ids: tuple[str, ...]
    sockets: tuple[Socket, ...]
    lods: tuple[Lod, ...]


class Manifest(Projection):
    assets: tuple[Asset, ...]


class Sources:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.raw: dict[str, bytes] = {}

    def read(self, path: str) -> bytes:
        if path not in self.raw:
            self.raw[path] = (self.root / path).read_bytes()
        return self.raw[path]

    def ref(self, path: str, pointer: str) -> SourceRef:
        return {'path': path, 'sha256': sha256(self.read(path)).hexdigest(), 'pointer': pointer}

    def finish(self) -> list[Source]:
        for path, raw in self.raw.items():
            require((self.root / path).read_bytes() == raw, 'source_changed_during_build', path)
        return [{'path': path, 'sha256': sha256(raw).hexdigest()} for path, raw in sorted(self.raw.items())]


REGISTRY = 'shared/coverage-registry.json'
RECIPE = 'backend/app/data/operations_routes.json'
LAYOUT = 'shared/factory-layout.json'
MANIFESTS = ('public/assets/steelworks/steelmaking/manifest.json',
             'public/assets/steelworks/hot-rolling/manifest.json',
             'public/assets/steelworks/stainless/manifest.json')
POLICY = 'backend/app/data/factory_stock_policy_v1.json'
FIXTURE = 'assets/source/transport/miniature/ladle_transfer.py'


def _parcels(route: OperationRoute) -> dict[str | None, list[Parcel]]:
    parcels: list[Parcel] = [{'id': f'planned:{route.product_id}:1',
                            'net_kg': route.initial_kg, 'form': route.input_form}]
    result = {None: parcels}
    for step in route.steps:
        outputs: list[Parcel] = []
        for parcel in parcels:
            net = parcel['net_kg'] + step.additions_kg - step.loss_kg
            require(net > 0 and net % step.split_count == 0, 'invalid_output_mass', step.key)
            suffixes = ('',) if step.split_count == 1 else (':A', ':B')
            outputs.extend({'id': parcel['id'] + suffix, 'net_kg': net // step.split_count,
                            'form': step.output_form} for suffix in suffixes)
        result[step.key] = outputs
        parcels = outputs
    return result


def _fixture_rating(sources: Sources) -> Rating:
    tree = ast.parse(sources.read(FIXTURE))
    vessel = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'vessel')
    values: dict[str, str | int] = {}
    lines: dict[str, int] = {}
    load_node = None
    for node in vessel.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            target = node.targets[0]
            if (isinstance(target, ast.Name) and target.id == 'load'
                    and isinstance(node.value, ast.Call) and node.value.args
                    and isinstance(node.value.args[0], ast.Constant)):
                load_node = node.value.args[0].value
            if (isinstance(target, ast.Subscript) and isinstance(target.value, ast.Name)
                    and target.value.id == 'load' and isinstance(target.slice, ast.Constant)
                    and isinstance(target.slice.value, str) and isinstance(node.value, ast.Constant)
                    and type(node.value.value) in (int, str)):
                values[target.slice.value] = node.value.value
                lines[target.slice.value] = node.lineno
    mass = values.get('mass_kg')
    require(load_node == 'contained_load' and type(mass) is int and mass > 0
            and values.get('material_form') == 'LIQUID_STEEL'
            and values.get('material_version_id') == 'source-only:liquid-steel:1',
            'fixture_identity_changed', FIXTURE)
    if not isinstance(mass, int):
        raise TypeError('fixture mass must be an integer')
    return {'kind': 'source_fixture_net_kg', 'value_kg': mass,
            'owner_id': 'miniature-ladle-transfer', 'node_id': 'contained_load',
            'role': 'contained_load', 'forms': ['LIQUID_STEEL'],
            'source_material_version_id': 'source-only:liquid-steel:1',
            'source_refs': [sources.ref(FIXTURE, f'python:vessel/load.mass_kg@L{lines["mass_kg"]}')]}


def _nominal_form_match(sources: Sources, material_form: str, declared_forms: tuple[str, ...]) -> NominalFormMatch | None:
    families = FORM_FAMILIES[material_form]
    matched = material_form if material_form in declared_forms else next(
        (family for family in families if family in declared_forms), None)
    if matched is None:
        return None
    return {'material_form': material_form, 'canonical_families': list(families),
            'matched_source_form': matched, 'method': 'literal' if matched == material_form else 'canonical_family',
            'scope': 'nominal_rating_lookup_only',
            'source_refs': [sources.ref('backend/app/operations/motion_bindings.py', f'python:FORM_FAMILIES/{material_form}'),
                            sources.ref('backend/app/operations/motion_validation.py', 'python:validate_anchor/form_family_membership')]}


def _socket_ratings(sources: Sources, manifest_path: str, manifest: Manifest, owner: str, variant: str,
                    form: str, roles: tuple[str, ...]) -> list[Rating]:
    ratings: list[Rating] = []
    for index, asset in enumerate(manifest.assets):
        if asset.variant != variant or f'equipment:{owner}' not in asset.placement_ids:
            continue
        nodes = {node.id for lod in asset.lods if lod.level == 0 for node in lod.nodes}
        for socket_index, socket in enumerate(asset.sockets):
            if socket.role not in roles or socket.node_id not in nodes:
                continue
            form_match = _nominal_form_match(sources, form, socket.forms)
            if form_match is not None:
                ratings.append({'kind': 'source_socket_limit_kg', 'value_kg': socket.max_load_kg,
                                'owner_id': owner, 'asset_id': asset.id, 'variant_id': asset.variant,
                                'socket_id': socket.id, 'node_id': socket.node_id,
                                'role': socket.role, 'forms': list(socket.forms),
                                'form_match': form_match, 'source_binding_status': 'NOMINAL_ONLY_RUNTIME_UNVERIFIED',
                                'source_refs': [sources.ref(manifest_path, f'/assets/{index}/sockets/{socket_index}')]})
    return ratings


def build_route_loads(root: Path) -> RouteLoads:
    """Project one planned recipe unit per source connection, never runtime load admission."""
    sources = Sources(root)
    sources.read(REGISTRY)
    registry = parse_registry(root / REGISTRY)
    for proof in registry.observed_inventory.source_files:
        file_proof(proof, root)
        sources.read(proof.path)
    require(root.resolve() == Path(__file__).resolve().parents[2], 'source_root_mismatch', str(root))
    catalog = load_catalog(root / RECIPE)
    layout = load_factory_layout(root / LAYOUT)
    LiveInventory(catalog, layout).compare(registry)
    manifests = [(path, Manifest.model_validate_json(sources.read(path))) for path in MANIFESTS]
    policy = StockPolicy.model_validate_json(sources.read(POLICY))
    fixture = _fixture_rating(sources)
    sources.read('backend/app/operations/lineage.py')
    sources.read('tools/factory_world/miniature_route_loads.py')
    routes = {route.product_id: route for route in catalog.routes}
    snapshots = {route.product_id: _parcels(route) for route in catalog.routes}
    steps = {route.product_id: {step.equipment_id: step for step in route.steps} for route in catalog.routes}
    paths = {path.id: (index, path) for index, path in enumerate(layout.paths)}
    vehicles = {vehicle.id: (index, vehicle) for index, vehicle in enumerate(layout.vehicles)}
    variants = {row.native_id: row.semantic_variant_id for row in registry.observed_inventory.equipment}
    equipment = {row.id: (index, row) for index, row in enumerate(policy.equipment)}
    recipe_indices = {route.product_id: index for index, route in enumerate(catalog.routes)}
    rows: dict[str, ConnectionLoad] = {}
    for index, connection in enumerate(registry.observed_inventory.compiled_connections):
        route = routes[connection.product_id]
        by_owner = steps[connection.product_id]
        before = by_owner.get(connection.from_equipment_id)
        after = by_owner.get(connection.to_equipment_id)
        if before is None:
            key = None if connection.ordinal == 0 else route.steps[-1].key
        else:
            key = before.key
        parcels = snapshots[connection.product_id][key]
        form = parcels[0]['form']
        path_index, path = paths[connection.path_id]
        ratings: list[Rating] = []
        for owner, step, roles in ((connection.from_equipment_id, before, ('work', 'exit')),
                                   (connection.to_equipment_id, after, ('entry',))):
            for manifest_path, manifest in manifests:
                ratings.extend(_socket_ratings(sources, manifest_path, manifest, owner, variants[owner], form, roles))
            rule = equipment.get(owner)
            if rule is not None and step is not None and step.input_form in rule[1].forms:
                policy_index, declaration = rule
                ratings.append({'kind': 'equipment_process_limit_kg', 'value_kg': declaration.capacity_kg,
                                'owner_id': owner, 'role': 'process_input', 'forms': list(declaration.forms),
                                'source_refs': [sources.ref(POLICY, f'/equipment/{policy_index}')]})
        if path.vehicle_id is not None:
            vehicle_index, vehicle = vehicles[path.vehicle_id]
            ratings.append({'kind': 'fleet_payload_limit_kg', 'value_kg': vehicle.capacity_kg,
                            'owner_id': vehicle.id, 'role': 'original_layout_vehicle_payload', 'forms': [],
                            'source_refs': [sources.ref(LAYOUT, f'/vehicles/{vehicle_index}'),
                                            sources.ref(LAYOUT, f'/paths/{path_index}/vehicle_id')]})
        if connection.from_equipment_id == 'LF-A' and connection.to_equipment_id in ('CAST-SLAB', 'CAST-BLOOM', 'CAST-BILLET'):
            ratings.append(fixture)
        masses = {parcel['net_kg'] for parcel in parcels}
        rows[connection.id] = {
            'connection_id': connection.id, 'product_id': connection.product_id,
            'from_equipment_id': connection.from_equipment_id, 'to_equipment_id': connection.to_equipment_id,
            'from_step_id': before.key if before is not None else None,
            'to_step_id': after.key if after is not None else None, 'ordinal': connection.ordinal,
            'status': 'PENDING', 'planned_net_per_piece_kg': next(iter(masses)) if len(masses) == 1 else None,
            'piece_count': len(parcels), 'parcels': parcels,
            'mass_basis': 'recipe_initial' if key is None else 'compiled_lineage',
            'source_refs': [sources.ref(REGISTRY, f'/observed_inventory/compiled_connections/{index}'),
                            sources.ref(RECIPE, f'/recipes/{recipe_indices[route.product_id]}'),
                            sources.ref(LAYOUT, f'/paths/{path_index}'),
                            sources.ref('backend/app/operations/catalog.py', 'python:load_catalog'),
                            sources.ref('backend/app/operations/lineage.py', 'python:transform_material/split_material')],
            'ratings': ratings, 'lifted_gross_kg': None, 'support_reaction_kg': None,
            'pending_reasons': ['planned_recipe_unit_has_no_runtime_material_version_or_custody',
                                'vessel_container_and_rigging_tare_and_lifted_gross_unverified',
                                'exact_hook_stand_yoke_hoist_WLL_unverified',
                                'vehicle_tare_axle_distribution_and_support_reactions_unverified',
                                'nominal_source_ratings_do_not_admit_the_route_or_original_reach'],
        }
    return {'schema_version': 1, 'status': 'PENDING', 'sources': sources.finish(), 'connections': rows}
