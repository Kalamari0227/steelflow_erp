"""Pure additive wire codec; bundle/capability authentication belongs to the server."""
from dataclasses import dataclass
from functools import lru_cache
from typing import Literal

from pydantic import JsonValue, TypeAdapter, ValidationError
from .contracts_v3 import FactorySnapshot
from .contracts_v3_core import Contract, Digest, Id
from .motion_bindings import AssetBindingValue
from .motion_context import MotionContext
from .motion_json import motion_json
from .motion_structure import SchemaNode, admit_profile, matches
from .motion_types import MotionEnvelope, MotionError, MotionRegistry, SchemaVersion
from .projection_v3 import project_kpis
from .projection_v3_types import FactoryWorld
from .world_contract import FactoryWorld as SpatialFactoryWorld
from .world_types import WorldContractError


@dataclass(slots=True)  # noqa: MUTABLE_OK
class SceneFrameError(ValueError):
    """Traceback fields remain mutable during exception propagation."""
    code: Literal["invalid_contract", "frame_mismatch"]
    reference: str

    def __str__(self) -> str:
        return f"{self.code}: {self.reference}"


class SceneAssetBinding(Contract):
    entity_id: Id
    variant_id: Id
    placement_id: Id
    source_hash: Digest
    bundle_id: Id
    bundle_hash: Digest
    binding: AssetBindingValue


class SceneBlock(Contract):
    owner_id: Id
    execution_id: Id | None
    code: Literal["asset_unqualified", "motion_unqualified", "projection_unavailable"]


class SceneQualification(Contract):
    mode: Literal["canonical", "pre_admission"]
    blocked: tuple[SceneBlock, ...]


class FactorySceneFrame(Contract):
    schema_version: SchemaVersion
    world: FactoryWorld
    layout: SpatialFactoryWorld
    authorizations: tuple[MotionEnvelope, ...]
    asset_bindings: tuple[SceneAssetBinding, ...]
    qualification: SceneQualification


def scene_frame_schema() -> dict[str, JsonValue]:
    """Require complete world wire output without changing legacy constructors."""
    schema = FactorySceneFrame.model_json_schema(mode="validation")
    for definition in schema["$defs"].values():
        properties = definition.get("properties", {})
        if ("kpis" in properties or definition.get("title") in
                {"FactoryRun", "MaterialDimensions", "FactoryKpis"}):
            definition["required"] = list(properties)
    strict_patterns = {
        r"^[0-9a-f]{64}$": r"^[0-9a-f]{64}(?![\s\S])",
        r"^[A-Za-z0-9][A-Za-z0-9_.:-]*$": r"^[A-Za-z0-9][A-Za-z0-9_.:-]*(?![\s\S])",
        r"^v2:[A-Za-z0-9][A-Za-z0-9_.:-]*$": r"^v2:[A-Za-z0-9][A-Za-z0-9_.:-]*(?![\s\S])",
    }
    def strict_wire_patterns(node: JsonValue) -> None:
        match node:
            case dict():
                pattern = node.get("pattern")
                if isinstance(pattern, str) and pattern in strict_patterns:
                    node["pattern"] = strict_patterns[pattern]
                for child in node.values():
                    strict_wire_patterns(child)
            case list():
                for child in node:
                    strict_wire_patterns(child)
            case _:
                pass
    strict_wire_patterns(schema)
    return schema


@lru_cache(maxsize=1)
def _schema() -> SchemaNode:
    return admit_profile(scene_frame_schema())


def _agree(condition: bool, reference: str) -> None:
    if not condition:
        raise SceneFrameError("frame_mismatch", reference)


def _identity(frame: FactorySceneFrame, snapshot: FactorySnapshot) -> None:
    run = frame.world.run
    _agree(frame.world.kpis == project_kpis(snapshot), "kpis")
    _agree(len({a.execution_id for a in frame.authorizations}) == len(frame.authorizations), "authority")
    _agree(len({b.entity_id for b in frame.asset_bindings}) == len(frame.asset_bindings), "asset")
    _agree(len({b.placement_id for b in frame.asset_bindings}) == len(frame.asset_bindings), "asset")
    for asset in frame.asset_bindings:
        _agree(asset.entity_id == asset.binding.owner_id, "asset")
        _agree((asset.bundle_id, asset.bundle_hash) == (run.bundle_id, run.bundle_hash), "bundle")
    for envelope in frame.authorizations:
        _agree(envelope.run_id == run.id, "run")
        _agree((envelope.bundle_id, envelope.bundle_hash) == (run.bundle_id, run.bundle_hash), "bundle")
        _agree(envelope.revision == run.revision, "revision")
        _agree(envelope.confirmed_sim_ms == run.elapsed_ms, "confirmed_time")
        _agree(any(b.entity_id == envelope.anchor.owner_id for b in frame.asset_bindings), "authority")
        _agree(any(a.id == envelope.attachment_id and a.material_id == envelope.material.material_id
                   for a in frame.world.attachments), "authority")
    qualification = frame.qualification
    match qualification.mode:
        case "canonical":
            _agree(not qualification.blocked, "qualification")
        case "pre_admission":
            _agree(run.profile == "v3_contract_test", "qualification")
    blocks = qualification.blocked
    _agree(len(set((b.owner_id, b.execution_id, b.code) for b in blocks)) == len(blocks), "qualification")
    owners = {o.id for o in frame.layout.owners}
    for block in blocks:
        _agree(block.owner_id in owners, "qualification")
        if block.execution_id is not None:
            execution_owners = {(p.id, p.equipment_id) for p in snapshot.processes}
            execution_owners.update((j.id, j.fleet_id or j.equipment_id) for j in snapshot.transport_jobs)
            _agree((block.execution_id, block.owner_id) in execution_owners, "qualification")
        _agree(not any(a.anchor.owner_id == block.owner_id and
                       (block.execution_id is None or a.execution_id == block.execution_id)
                       for a in frame.authorizations), "qualification")


def _coverage(frame: FactorySceneFrame) -> None:
    now = frame.world.run.elapsed_ms
    def started(start: int | None) -> bool:
        return start is not None and start <= now
    executions = [(p.id, p.equipment_id, p.start_ms, p.end_ms) for p in frame.world.processes
                  if p.status == "RUNNING" or (p.status == "BLOCKED" and started(p.start_ms))]
    phases = {"EMPTY_APPROACH", "LOADING", "MOVING", "UNLOADING", "RETURNING"}
    executions.extend((j.id, j.fleet_id or j.equipment_id, j.start_ms, j.end_ms)
                      for j in frame.world.transport_jobs if j.status in phases or
                      (j.status in {"BLOCKED", "STRUCTURAL_BLOCKED"} and started(j.start_ms)))
    for execution_id, owner, start, end in executions:
        _agree(owner is not None and any(o.id == owner for o in frame.layout.owners), "authority")
        blocked = frame.qualification.mode == "pre_admission" and any(
            b.owner_id == owner and (b.execution_id is None or b.execution_id == execution_id)
            for b in frame.qualification.blocked)
        if blocked:
            continue
        _agree(started(start) and end is not None, "authority")
        _agree(any(a.execution_id == execution_id and a.anchor.owner_id == owner
                   for a in frame.authorizations), "authority")


def _evaluate(envelope: MotionEnvelope, context: MotionContext, registry: MotionRegistry) -> None:
    from .motion import evaluate_motion
    try:
        evaluate_motion(envelope, context, registry)
    except MotionError as error:
        if error.code != "unknown_function":
            raise
        recipe = next((r for r in registry.recipes if r.id == envelope.recipe_id), None)
        binding = next((b for b in context.asset_bindings if b.owner_id == envelope.anchor.owner_id), None)
        if recipe is None or binding is None:
            raise
        expected = {f.function_id for f in recipe.functions
                    if f.policy_id == binding.policy_id and f.kind != "unresolved"}
        if {c.function_id for c in envelope.channels} == expected:
            raise
        reference = next((c.function_id for c in envelope.channels
                          if c.function_id not in expected), recipe.id)
        raise MotionError("unknown_function", reference) from error


def parse_scene_frame(raw: str | bytes, registry: MotionRegistry | None = None) -> FactorySceneFrame:
    """Reject the whole input before returning any typed frame or projected pose."""
    try:
        value = motion_json(raw, "frame")
    except MotionError as error:
        if error.code == "invalid_contract":
            raise SceneFrameError("invalid_contract", "frame") from error
        reference = "frame" if error.code == "json" else error.reference
        raise MotionError(error.code, reference) from error
    schema = _schema()
    if not matches(value, schema, schema) or not isinstance(value, dict):
        raise SceneFrameError("invalid_contract", "frame")
    try:
        world = FactoryWorld.model_validate(value["world"])
        layout = SpatialFactoryWorld.model_validate(value["layout"])
    except (ValidationError, WorldContractError) as error:
        raise SceneFrameError("invalid_contract", "world") from error
    try:
        envelopes = TypeAdapter(tuple[MotionEnvelope, ...]).validate_python(value["authorizations"])
        assets = TypeAdapter(tuple[SceneAssetBinding, ...]).validate_python(value["asset_bindings"])
        qualification = SceneQualification.model_validate(value["qualification"])
    except ValidationError as error:
        raise SceneFrameError("invalid_contract", "frame") from error
    snapshot = FactorySnapshot.model_validate(world.model_dump(exclude={"kpis"}))
    frame = FactorySceneFrame.model_construct(schema_version=1, world=world, layout=layout,
        authorizations=envelopes, asset_bindings=assets, qualification=qualification)
    _identity(frame, snapshot)
    _coverage(frame)
    from .bundle_registry import ServiceError, validate_world_references
    try:
        validate_world_references(snapshot, layout)
    except ServiceError as error:
        raise SceneFrameError("frame_mismatch", "layout") from error
    context = MotionContext(snapshot=snapshot, world=layout, authorizations=envelopes,
                            asset_bindings=tuple(b.binding for b in assets))
    from .motion import parse_motion_registry
    from pathlib import Path
    actual_registry = registry if registry is not None else parse_motion_registry(
        (Path(__file__).resolve().parents[3] / "shared/motion-recipes.json").read_bytes())
    if not envelopes:
        bath = next((b for b in context.asset_bindings if hasattr(b, "bath_paths")), None)
        if bath is not None:
            raise MotionError("bath_unqualified", bath.owner_id)
    for envelope in envelopes:
        _evaluate(envelope, context, actual_registry)
    return frame
