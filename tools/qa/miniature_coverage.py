# /// script
# requires-python = ">=3.12"
# dependencies = ["pydantic>=2.10,<3"]
# ///
# Run: PYTHONDONTWRITEBYTECODE=1 backend/.venv/bin/python tools/qa/miniature_coverage.py
"""Read-only acceptance linkage gate; registration is never runtime or visual approval."""
from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
from typing import Final
from types import MappingProxyType

from pydantic import ValidationError

ROOT: Final = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'backend')]
from tools.qa.coverage import parse_registry, reject_constant, unique_pairs, validate_registry  # noqa: E402
from tools.qa.coverage_expectations import PRODUCTS  # noqa: E402
from tools.qa.coverage_models import CoverageError, Registry  # noqa: E402

from tools.qa.miniature_coverage_models import AcceptanceRegistry, Binding, Bindings, Campus, Manifest, MotionInput  # noqa: E402

DIAGRAM_VARIANTS: Final = (('M0z','hot-rolled'),('M10','plate plate-line'),('M11','wire-rod'),('M12','cold-rolled'),
 ('M13','coated'),('M13','electrogalvanized'),('M14','electrical'),('M14','electrical-non-oriented'),
 ('M15','stainless'),('M15','stainless-cold'),('M15','stainless-plate'),('M16','titanium'),('M16','titanium-cold'),('M16','titanium-plate'))
OLD_PLAN: Final = '.omo/plans/steelflow-uniform-fidelity-factory.md'
MANIFESTS: Final = ('public/assets/steelworks/manifest.json', 'public/assets/steelworks/steelmaking/manifest.json',
                    'public/assets/steelworks/hot-rolling/manifest.json', 'public/assets/steelworks/stainless/manifest.json')
INPUTS: Final = frozenset((OLD_PLAN, 'shared/coverage-registry.json', 'shared/asset-requirements.json',
    'shared/motion-recipes.json', 'shared/factory-campus.json', 'docs/ASSET_STANDARD.md',
    'backend/app/data/journey_products.json', 'backend/app/data/operations_routes.json', *MANIFESTS))
# Independently transcribed responsibility column of the approved new plan's old71 crosswalk.
OWNER_COLUMNS: Final = ('1,30','4,27','3,7','3,8,9,10,11,21','3,17,21,29','3,9,17','2,6,27',
 '7,19,27','13,26','14,26','16,19','8,9,10,11,21','19,28','5,26,27','16,27','11,16,17,27',
 '13,17,27','14,17,26','8,19,27','8,19,27','9,14,17,19,27','16,27','16,27','13,16,27',
 '15,26,27','10,19,27','10,19,27','11,16,19,27','7,11,19,27','19,27','17,18,19,27',
 '9,11,16,18,27','16,19,27','20,26','22,26','24,26','25,28','23,29','19,28','4,17,19,21',
 '21,30','23,29','26','27','27','28','22,29','29','30','12,29','12,29','21,30','29','1,29',
 '3,5,9','7,27','3,7','3,9,17','13,18','19,29','8,9,10','8,9,10,18','3,8,17','3,9,14',
 '9,14,17','11,16,27','14,17,18')
OLD_OWNERS: Final = MappingProxyType({**{str(i): tuple(f'T{n}' for n in column.split(',')) for i, column in enumerate(OWNER_COLUMNS, 1)},
                    **{f'F{i}': (f'F{i}',) for i in range(1, 5)}})
PHYSICAL_CHECKS: Final = ('front', 'side', 'rear', 'close', 'full_cycle', 'contact', 'selection',
                         'normal', 'waiting', 'blocked', 'paused', 'resumed', 'lod_identity')
CHECKS: Final = MappingProxyType({'physical_asset': PHYSICAL_CHECKS,
 'spatial': ('overview', 'stage', 'detail', 'same_world', 'safe_area', 'selection'),
 'flow': ('ordered_boundaries', 'motion', 'support', 'custody', 'lineage', 'selection', 'normal', 'blocked', 'recovery'),
 'traceability': ('source_semantics', 'explicit_mapping', 'no_generic_fallback', 'new_evidence'),
 'causal_scenario': ('cause', 'queue', 'due_risk', 'recovery_action', 'delivery_custody'),
 'continuous': ('all_route_boundaries', 'same_lineage', 'actual_4x_play', 'step0', 'reset0', 'customer_acceptance'),
 'release_inspection': ('source_export_identity', 'glb_bytes', 'lod_binding', 'no_completion_from_manifest')})
DESIGNS: Final = ('fleet:truck:dump','fleet:truck:flatbed','fleet:railcar:coil','fleet:railcar:slab',
 'fleet:railcar:bulk','fleet:ship:bulk','fleet:ship:product','fleet:crane:overhead','fleet:crane:yard',
 'fleet:crane:port','campus:berth:raw','campus:berth:product','campus:hall:receiving','campus:hall:production',
 'campus:hall:warehouse','campus:customer-dock:road','campus:customer-dock:rail','campus:customer-dock:sea')


class AcceptanceError(ValueError):
    def __init__(self, code: str, reference: str) -> None:
        self.code, self.reference = code, reference
        super().__init__(f'{code}: {reference}')


@dataclass(frozen=True, slots=True)
class OriginalSection:
    old_id: str
    line: int
    status: str
    body: str


def original_sections(root: Path = ROOT) -> tuple[OriginalSection, ...]:
    """Keep complete original What/Acceptance/QA text, including supplemental constraints."""
    raw = (root / OLD_PLAN).read_text()
    starts = tuple(re.finditer(r'^- \[([x~ ])\] (\d+|F[1-4])\. .*$', raw, re.M))
    rows = []
    for i, start in enumerate(starts):
        end = starts[i + 1].start() if i + 1 < len(starts) else len(raw)
        heading = re.search(r'^## ', raw[start.end():end], re.M)
        end = start.end() + heading.start() if heading else end
        rows.append(OriginalSection(start[2], raw[:start.start()].count('\n') + 1, start[1], raw[start.start():end]))
    return tuple(rows)


def require(condition: bool, reference: str, code: str = 'coverage_missing') -> None:
    if not condition:
        raise AcceptanceError(code, reference)


def exact(actual: tuple[str, ...], expected: tuple[str, ...] | frozenset[str], reference: str) -> None:
    require(len(actual) == len(set(actual)) and set(actual) == set(expected), reference)


def parse_acceptance_bytes(raw: bytes) -> AcceptanceRegistry:
    """No duplicate keys, nonfinite constants, coercion or historical completion payloads."""
    try:
        json.loads(raw, object_pairs_hook=unique_pairs, parse_constant=reject_constant)
        return AcceptanceRegistry.model_validate_json(raw)
    except (CoverageError, ValidationError, json.JSONDecodeError, UnicodeError) as error:
        raise AcceptanceError('invalid_evidence', str(error)) from error


def source_inputs(root: Path) -> tuple[Registry, tuple[Binding, ...], MotionInput]:
    registry = parse_registry(root / 'shared/coverage-registry.json')
    validate_registry(registry)
    bindings = Bindings.model_validate_json((root / 'shared/asset-requirements.json').read_bytes())
    motion = MotionInput.model_validate_json((root / 'shared/motion-recipes.json').read_bytes())
    return registry, (*bindings.existing_bindings, *bindings.planned_bindings), motion


def validate_acceptance(document: AcceptanceRegistry, root: Path = ROOT) -> AcceptanceRegistry:
    """Validate source-to-QA joins against preserved source/scope, not a scene or producer PASS."""
    document = parse_acceptance_bytes(document.model_dump_json().encode())
    exact(tuple(proof.path for proof in document.inputs), INPUTS, 'input inventory')
    for proof in document.inputs:
        path = (root / proof.path).resolve()
        require(not Path(proof.path).is_absolute() and path.is_relative_to(root.resolve()), proof.path, 'invalid_evidence')
        require(sha256(path.read_bytes()).hexdigest() == proof.sha256, proof.path, 'source_hash_drift')
    coverage, bindings, motion = source_inputs(root)
    exact(document.products, PRODUCTS, 'approved20 products')
    recipe_ids = tuple(recipe.id for recipe in motion.recipes)
    require(len(recipe_ids) == len(set(recipe_ids)), 'duplicate motion recipe')
    require(all(set(link.recipe_ids) <= set(recipe_ids) for link in motion.applicability), 'dangling motion applicability')
    requirement_ids = {row.id for row in coverage.requirements()}
    step_ids = {row.id for row in coverage.observed_inventory.compiled_steps}
    require(all(set(recipe.requirement_ids) <= requirement_ids and set(recipe.compiled_step_ids) <= step_ids for recipe in motion.recipes), 'motion requirement/compiled joins')
    by_motion = {(row.kind, row.reference_id): row.recipe_ids for row in motion.applicability}
    expected_diagrams = {f'diagram:{key}:{names.split()[0]}': (f'showroom:{key}', tuple(f'docs/evidence/posco-reference/{name}.png' for name in names.split())) for key, names in DIAGRAM_VARIANTS}
    exact(tuple(row.id for row in document.source_diagrams), tuple(expected_diagrams), '14 source diagrams / 15 captures')
    for row in document.source_diagrams:
        source_id, captures = expected_diagrams[row.id]
        require(row.source_id == source_id, row.id)
        exact(row.capture_paths, captures, row.id)
    stages = {row.id: row for row in coverage.source_step_dispositions}
    exact(tuple(row.id for row in document.source_stages), tuple(stages), 'source187 dispositions')
    for row in document.source_stages:
        source = stages[row.id]
        expected_steps = tuple(step.id for step in coverage.observed_inventory.compiled_steps if step.source_step_id == source.source_step_id)
        require(row.category == source.category, row.id)
        exact(row.requirement_ids, source.requirement_ids, row.id)
        exact(row.compiled_step_ids, expected_steps, row.id)
        exact(row.motion_recipe_ids, by_motion[('disposition', row.id)], row.id)
        require(row.original_step_sha256 == sha256(json.dumps(source.original_step.model_dump(), sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest(), row.id)
    requirements = {row.id: row for row in coverage.requirements()}
    exact(tuple(row.requirement_id for row in document.requirement_chains), tuple(requirements), 'all source and scope requirements')
    for row in document.requirement_chains:
        source = requirements[row.requirement_id]
        matching = tuple(binding for binding in bindings if source.id in binding.requirement_ids)
        steps = tuple(step.id for step in coverage.observed_inventory.compiled_steps if source.id in step.requirement_ids)
        for actual, expected in ((row.source_ids, source.source_ids), (row.compiled_step_ids, steps),
            (row.variant_ids, tuple(binding.variant for binding in matching)),
            (row.placement_ids, tuple(sorted({p for binding in matching for p in binding.placement_ids}))),
            (row.motion_recipe_ids, by_motion[('requirement', source.id)]), (row.upstream_qa_ids, source.qa_row_ids),
            (row.planned_entity_ids, source.implementation_mapping.planned_entity_ids)):
            exact(actual, expected, source.id)
        exact(row.unresolved, tuple(label for label, present in (('compiled_mapping_pending', bool(steps)), ('asset_binding_pending', bool(matching))) if not present), source.id)
    sections = {row.old_id: row for row in original_sections(root)}
    exact(tuple(row.old_id for row in document.legacy_crosswalk), tuple(OLD_OWNERS), 'old1..67+F1..F4')
    for row in document.legacy_crosswalk:
        source = sections[row.old_id]
        exact(row.new_tasks, OLD_OWNERS[row.old_id], row.old_id)
        require(row.old_anchor == f'Old:{source.line}' and row.original_section == source.body and row.original_section_sha256 == sha256(source.body.encode()).hexdigest(), row.old_id)
        require(row.historical_status == {'x': 'historical_complete', '~': 'historical_held', ' ': 'historical_pending'}[source.status], row.old_id)
    releases = tuple((path, asset) for path in MANIFESTS for asset in Manifest.model_validate_json((root / path).read_bytes()).assets)
    registered_variants = {binding.variant for binding in bindings}
    registered_placements = {placement for binding in bindings for placement in binding.placement_ids}
    require(all(asset.variant in registered_variants and set(asset.placement_ids) <= registered_placements for _, asset in releases), 'unregistered release variant/placement')
    expected_release_ids = tuple(f'release:{path}:{asset.id}' for path, asset in releases)
    exact(tuple(row.id for row in document.release_models), expected_release_ids, 'separate generated model inventory')
    by_release = {f'release:{path}:{asset.id}': (path, asset) for path, asset in releases}
    for row in document.release_models:
        path, asset = by_release[row.id]
        require((row.manifest_path, row.asset_id, row.semantic_variant) == (path, asset.id, asset.variant), row.id)
        exact(row.placement_ids, asset.placement_ids, row.id)
    validate_qa_rows(document, coverage, bindings, root)
    require(all(sha256((root / proof.path).read_bytes()).hexdigest() == proof.sha256 for proof in document.inputs),
            'inputs changed during validation', 'source_hash_drift')
    return document


def validate_qa_rows(document: AcceptanceRegistry, coverage: Registry, bindings: tuple[Binding, ...], root: Path) -> None:
    """Expected identities are independent source/scope registrations and full original acceptance."""
    expected: dict[str, tuple[str, str, str, tuple[str, ...]]] = {}
    for qa in coverage.qa_rows:
        is_leg = qa.target_id.startswith(tuple(f'scope:{prefix}:' for prefix in ('raw-sea','receiving','road','rail','sea','internal','quality','receipt','fleet'))) or qa.target_id in {'scope:receiving','scope:inspection','scope:packaging','scope:dispatch'}
        profile = 'physical_asset' if qa.target_type in {'equipment','kinds','semantic_variants','cranes','vehicles'} or qa.target_id.startswith('src:') else 'spatial' if qa.target_type == 'stages' else 'flow' if is_leg or qa.target_type in {'products','compiled_steps','compiled_connections','paths'} else 'traceability'
        target_type = 'registered_variant' if qa.target_type == 'semantic_variants' else qa.target_type
        expected[f'acceptance:{qa.id}'] = (target_type, qa.target_id, profile, (qa.id,))
    semantic = {row.target_id for row in coverage.qa_rows if row.target_type == 'semantic_variants'}
    for binding in bindings:
        if binding.variant not in semantic:
            expected[f'acceptance:variant:{binding.variant}'] = ('registered_variant', binding.variant, 'physical_asset', binding.qa_row_ids)
        for placement in binding.placement_ids:
            if not any(qa.target_id == placement for qa in coverage.qa_rows):
                expected[f'acceptance:placement:{placement}'] = ('planned_placement', placement, 'physical_asset', binding.qa_row_ids)
    for hall in Campus.model_validate_json((root / 'shared/factory-campus.json').read_bytes()).halls:
        expected[f'acceptance:hall:{hall.id}'] = ('hall_placement', hall.id, 'spatial', ())
    for design in DESIGNS:
        expected[f'acceptance:design:{design}'] = ('planned_design_variant', f'proposed-variant:{design}', 'physical_asset', ())
    for product in PRODUCTS:
        expected[f'acceptance:continuous:{product}'] = ('continuous_product', product, 'continuous', (f'qa:approved-product:{product}',))
        for scenario in ('NORMAL','DELAY','RECOVERY'):
            expected[f'acceptance:scenario:{product}:{scenario}'] = ('product_scenario', f'{product}:{scenario}', 'causal_scenario', (f'qa:approved-product:{product}',))
    for release in document.release_models:
        expected[f'acceptance:{release.id}'] = ('release_model', release.id, 'release_inspection', ())
    exact(tuple(row.id for row in document.qa_rows), tuple(expected), 'all QA targets including every variant/placement/mode/leg')
    for row in document.qa_rows:
        target_type, target_id, profile, upstream = expected[row.id]
        require((row.target_type, row.target_id, row.profile) == (target_type, target_id, profile), row.id)
        exact(row.checks, CHECKS[profile], row.id)
        exact(row.upstream_qa_ids, upstream, row.id)
        require(bool(row.owner_tasks) and set(row.owner_tasks) <= {*(f'T{i}' for i in range(1,31)), *(f'F{i}' for i in range(1,5))}, row.id)


def main(arguments: list[str]) -> int:
    """Read-only gate suitable for later audit callers; does not write completion receipts."""
    try:
        require(len(arguments) <= 1 and not any(arg.startswith('-') for arg in arguments), 'expected zero or one JSON path', 'invalid_evidence')
        document = validate_acceptance(parse_acceptance_bytes((Path(arguments[0]) if arguments else ROOT / 'shared/miniature-acceptance-registry.json').read_bytes()))
    except (AcceptanceError, CoverageError, OSError, ValidationError) as error:
        print(f'miniature-coverage: FAIL {error}', file=sys.stderr)
        return 1
    print(json.dumps({'status': document.completion, 'products': len(document.products), 'source_stages': len(document.source_stages),
                      'old_acceptance_rows': len(document.legacy_crosswalk), 'required_qa_rows': len(document.qa_rows), 'runtime_or_visual_pass': False}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
