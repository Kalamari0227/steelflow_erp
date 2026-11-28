import json
from dataclasses import dataclass
from pathlib import Path

from app.operations.world_contract import FactoryWorld
from app.operations.world_spatial_types import SpatialCoverage
from app.operations.world_types import require
from tools.factory_world.builder import Builder
from tools.qa.coverage import parse_registry


@dataclass(frozen=True, slots=True)
class AssetAllocation:
    policy_id: str
    owner_id: str
    variant: str
    placement_id: str
    category: str
    kind: str
    families: tuple[str, ...]
    stage_ids: tuple[str, ...]
    required_functions: tuple[str, ...]
    fixed_functions: tuple[str, ...]


def equipment_allocations(root: Path) -> tuple[AssetAllocation, ...]:
    source = json.loads((root / 'shared/asset-requirements.json').read_bytes())
    policies = {row['id']: row for row in source['policies']}
    require(len(policies) == len(source['policies']), 'asset_policy_duplicate', 'policies')
    registry = parse_registry(root / 'shared/coverage-registry.json')
    equipment = {row.id: row for row in registry.observed_inventory.equipment}
    result = []
    seen = set()
    for binding in source['existing_bindings']:
        require(binding['category'] == 'equipment', 'asset_binding_category', binding['variant'])
        ids = (binding['policy_group_id'], *(
            (binding['extension_policy_id'],) if 'extension_policy_id' in binding else ()))
        for placement in binding['placement_ids']:
            require(placement in equipment, 'asset_binding_placement', placement)
            actual = equipment[placement]
            require(actual.semantic_variant_id == binding['variant']
                    and actual.kind == binding['kind']
                    and actual.stage_id in binding['stage_ids'],
                    'asset_binding_identity', placement)
            for identity in ids:
                require(identity in policies, 'asset_binding_policy', identity)
                policy = policies[identity]
                require(policy['category'] == binding['category']
                        and policy['kind'] == binding['kind']
                        and set(binding['allowed_families']) <= set(policy['families']),
                        'asset_binding_identity', identity + ':' + placement)
                key = (identity, placement)
                require(key not in seen, 'asset_binding_duplicate', ':'.join(key))
                seen.add(key)
                result.append(AssetAllocation(identity, actual.native_id, binding['variant'],
                    placement, binding['category'], binding['kind'],
                    tuple(binding['allowed_families']), tuple(binding['stage_ids']),
                    tuple(policy['required_functions']), tuple(policy['fixed_functions'])))
    expected = {row['id'] for row in source['policies'] if row['category'] == 'equipment'}
    require({row.policy_id for row in result} == expected, 'asset_binding_missing',
            ','.join(sorted(expected - {row.policy_id for row in result})))
    require({row.placement_id for row in result} == set(equipment),
            'asset_binding_placement_missing', 'equipment')
    return tuple(result)


def add_equipment_policy_coverage(b: Builder, root: Path) -> None:
    for allocation in equipment_allocations(root):
        contact = 'hold' if allocation.owner_id == 'SHIP' else 'work'
        work = next((p for p in b.ports if p.owner_id == allocation.owner_id
                     and p.socket_id == contact), None)
        require(work is not None, 'asset_work_contact', allocation.owner_id)
        b.coverage.append(SpatialCoverage(
            id='coverage:' + allocation.policy_id + ':' + allocation.placement_id,
            kind='asset_kind', source_id=allocation.policy_id, product_ids=(),
            owner_id=allocation.owner_id, socket_id=work.socket_id,
            port_ids=(work.id,), segment_ids=()))


def validate_equipment_policy_coverage(world: FactoryWorld, root: Path) -> tuple[AssetAllocation, ...]:
    allocations = equipment_allocations(root)
    require(world.spatial is not None, 'spatial_required', 'world')
    policies = {row.policy_id for row in allocations}
    expected = {(row.policy_id, row.owner_id) for row in allocations}
    bindings = [row for row in world.spatial.coverage
                if row.kind == 'asset_kind' and row.source_id in policies]
    actual = {(row.source_id, row.owner_id) for row in bindings}
    require(actual == expected and len(bindings) == len(expected),
            'asset_binding_identity', 'equipment placements')
    ports = {row.id: row for row in world.ports}
    for row in bindings:
        contact = 'hold' if row.owner_id == 'SHIP' else 'work'
        require(row.socket_id == contact and bool(row.port_ids)
                and all(identity in ports and ports[identity].owner_id == row.owner_id
                        and ports[identity].socket_id == contact for identity in row.port_ids),
                'asset_work_contact', row.id)
    return allocations
