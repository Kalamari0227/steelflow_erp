"""Strict acceptance wire records and read-only projections of hash-bound sources."""
from typing import Annotated, ClassVar, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field

from tools.qa.coverage_models import FileProof, STRICT_BOOL, STRICT_INT

Text = Annotated[str, Field(min_length=1, pattern=r'\S')]
Ids = tuple[Text, ...]


class Record(BaseModel):
    model_config: ClassVar[ConfigDict] = ConfigDict(frozen=True, strict=True, extra='forbid')


class Pending(Record):
    status: Literal['pending']
    evidence: Annotated[Ids, Field(max_length=0)]


class SourceStage(Record):
    id: Text
    category: Text
    requirement_ids: Ids
    compiled_step_ids: Ids
    motion_recipe_ids: Ids
    original_step_sha256: Text


class RequirementChain(Record):
    requirement_id: Text
    source_ids: Ids
    compiled_step_ids: Ids
    variant_ids: Ids
    placement_ids: Ids
    motion_recipe_ids: Ids
    upstream_qa_ids: Ids
    planned_entity_ids: Ids
    unresolved: tuple[Literal['compiled_mapping_pending', 'asset_binding_pending'], ...]


class QaRow(Pending):
    id: Text
    target_type: Text
    target_id: Text
    profile: Literal['physical_asset','spatial','flow','traceability','causal_scenario','continuous','release_inspection']
    checks: Ids
    upstream_qa_ids: Ids
    owner_tasks: Ids


class LegacyRow(Pending):
    old_id: Text
    old_anchor: Text
    new_tasks: Ids
    historical_status: Literal['historical_complete','historical_held','historical_pending']
    original_section: Text
    original_section_sha256: Text


class ReleaseModel(Pending):
    id: Text
    manifest_path: Text
    asset_id: Text
    semantic_variant: Text
    placement_ids: Ids
    inventory_role: Literal['observed_generated_model_not_delivery']


class SourceDiagram(Record):
    id: Text
    source_id: Text
    capture_paths: Ids


class AcceptanceRegistry(Record):
    schema_version: Annotated[Literal[1], BeforeValidator(STRICT_INT.validate_python)]
    completion: Literal['pending_new_evidence']
    generic_fallback_allowed: Annotated[Literal[False], BeforeValidator(STRICT_BOOL.validate_python)]
    inputs: tuple[FileProof, ...]
    products: Ids
    source_diagrams: tuple[SourceDiagram, ...]
    source_stages: tuple[SourceStage, ...]
    requirement_chains: tuple[RequirementChain, ...]
    legacy_crosswalk: tuple[LegacyRow, ...]
    release_models: tuple[ReleaseModel, ...]
    qa_rows: tuple[QaRow, ...]


class Projection(BaseModel):
    """Read only needed fields of independently hash-verified source documents."""
    model_config: ClassVar[ConfigDict] = ConfigDict(frozen=True, extra='ignore')


class Binding(Projection):
    category: str
    kind: str
    variant: str
    placement_ids: tuple[str, ...]
    requirement_ids: tuple[str, ...]
    qa_row_ids: tuple[str, ...]


class Bindings(Projection):
    existing_bindings: tuple[Binding, ...]
    planned_bindings: tuple[Binding, ...]


class MotionLink(Projection):
    kind: str
    reference_id: str
    recipe_ids: tuple[str, ...]


class MotionRecipe(Projection):
    id: str
    requirement_ids: tuple[str, ...]
    compiled_step_ids: tuple[str, ...]
    binding_status: Literal['pending_delivery']


class MotionInput(Projection):
    recipes: tuple[MotionRecipe, ...]
    applicability: tuple[MotionLink, ...]


class Hall(Projection):
    id: str


class Campus(Projection):
    halls: tuple[Hall, ...]


class Asset(Projection):
    id: str
    variant: str
    placement_ids: tuple[str, ...]


class Manifest(Projection):
    assets: tuple[Asset, ...]


