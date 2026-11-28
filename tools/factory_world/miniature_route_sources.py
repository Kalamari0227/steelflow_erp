from collections import defaultdict
from hashlib import sha256
from pathlib import Path

from app.operations.miniature_route_topology import (
    AggregateSourceBinding, RequirementDisposition, SourceCoverage, SourceIdentity,
    SourceStageDisposition, TopologyGap, TopologyRoute,
)
from app.operations.world_contract import FactoryWorld
from app.operations.world_types import require
from tools.qa.coverage_models import Registry


def bind_source_inputs(root: Path, initial: tuple[SourceIdentity, ...],
                       bindings: tuple[AggregateSourceBinding, ...]) -> tuple[tuple[SourceIdentity, ...], tuple[AggregateSourceBinding, ...]]:
    current = {source.path: source for source in initial}
    unique: dict[tuple[str, str, str], AggregateSourceBinding] = {}
    for source in bindings:
        resolved = Path(source.resolved_path)
        require(resolved.is_absolute() and resolved.is_file() and resolved.resolve() == resolved,
                'route_source_path', source.resolved_path)
        require(sha256(resolved.read_bytes()).hexdigest() == source.sha256,
                'route_source_changed', source.resolved_path)
        local = resolved.is_relative_to(root)
        require((source.provenance == 'current_worktree') == local, 'route_source_provenance', source.path)
        key = (source.provider_id, source.path, source.resolved_path)
        require(key not in unique or unique[key] == source, 'route_source_duplicate', source.path)
        unique[key] = source
        if local:
            relative = resolved.relative_to(root).as_posix()
            identity = SourceIdentity(path=relative, sha256=source.sha256)
            require(relative not in current or current[relative] == identity, 'route_source_changed', relative)
            current[relative] = identity
    return tuple(current[key] for key in sorted(current)), tuple(unique[key] for key in sorted(unique))


def source_coverage(world: FactoryWorld, registry: Registry, routes: tuple[TopologyRoute, ...]) -> SourceCoverage:
    stages = {row.id: row for route in routes for row in route.stages}
    transitions = {row.id: row for route in routes for row in route.transitions}
    by_source: dict[str, set[str]] = defaultdict(set)
    by_owner: dict[str, set[str]] = defaultdict(set)
    movements: dict[str, set[str]] = defaultdict(set)
    for stage in stages.values():
        by_owner[stage.equipment_id].add(stage.id)
        for source in stage.source_ids:
            by_source[source].add(stage.id)
    for row in registry.observed_inventory.equipment:
        by_source[row.id].update(by_owner[row.native_id])
        by_source[row.semantic_variant_id].update(by_owner[row.native_id])
    for row in registry.observed_inventory.source_bindings:
        by_source[row.id].update(by_owner[row.equipment_id])
    for row in transitions.values():
        for source in row.source_ids:
            movements[source].add(row.id)
    if world.spatial is not None:
        for row in registry.observed_inventory.stages:
            zone = next((zone for zone in world.spatial.zones if zone.id == row.native_id), None)
            if zone is not None:
                by_source[row.id].update(sid for owner in zone.owner_ids for sid in by_owner[owner])
    rows = []
    for requirement in registry.requirements():
        identities = (requirement.id, *requirement.implementation_mapping.observed_entity_ids)
        stage_ids = tuple(sorted({sid for identity in identities for sid in by_source[identity]}))
        transition_ids = tuple(sorted({tid for identity in identities for tid in movements[identity]}))
        owner_ids = tuple(sorted({stages[sid].equipment_id for sid in stage_ids}))
        port_ids = tuple(sorted({pid for sid in stage_ids for pid in stages[sid].port_ids} | {
            pid for tid in transition_ids for pid in (
                transitions[tid].from_port_id, transitions[tid].to_port_id) if pid is not None}))
        mapped = bool(port_ids)
        status = 'geometry_mapped' if mapped else (
            'trace_only' if requirement.implementation_mapping.observed_entity_ids else 'missing')
        gaps = () if mapped else (TopologyGap(code='source_binding_pending', reference=requirement.id,
            detail='The source requirement is retained; no matching stage/transition port geometry is mapped.'),)
        rows.append(RequirementDisposition(id=requirement.id, product_ids=requirement.products,
            source_ids=requirement.source_ids, status=status, stage_ids=stage_ids, transition_ids=transition_ids,
            owner_ids=owner_ids, port_ids=port_ids, gaps=gaps))
    by_requirement = {row.id: row for row in rows}
    dispositions = []
    for disposition in registry.source_step_dispositions:
        linked = tuple(by_requirement[identity] for identity in disposition.replaced_by if identity in by_requirement)
        stage_ids = tuple(sorted({sid for row in linked for sid in row.stage_ids}))
        transition_ids = tuple(sorted({tid for row in linked for tid in row.transition_ids}))
        status = 'geometry_mapped' if any(row.status == 'geometry_mapped' for row in linked) else (
            'trace_only' if linked else 'missing')
        dispositions.append(SourceStageDisposition(id=disposition.id, product_id=disposition.product_id,
            source_step_id=disposition.source_step_id, category=disposition.category,
            replaced_by=disposition.replaced_by, condition=disposition.condition, status=status,
            stage_ids=stage_ids, transition_ids=transition_ids))
    return SourceCoverage(requirements=tuple(rows), source_stages=tuple(dispositions))
