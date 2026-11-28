"""Shared wire fixtures protect the additive frame boundary in both runtimes."""
import json
from pathlib import Path

import pytest
from app.operations.motion_types import MotionError
from app.operations.scene_frame_contracts import (
    SceneFrameError, parse_scene_frame, scene_frame_schema,
)

from app.operations.projection_v3_types import FactoryWorld
from app.operations.world_contract import FactoryWorld as SpatialFactoryWorld

ROOT = Path(__file__).resolve().parents[3]
CORPUS = json.loads((ROOT / "shared/fixtures/scene-frame-v1-cases.json").read_text())
CASES = CORPUS["cases"]


def wire(case):
    return bytes.fromhex(case["raw_bytes_hex"]) if case.get("raw_bytes_hex") is not None else case["raw"]


@pytest.mark.parametrize("case", [c for c in CASES if c["expected"]["code"] == "ok"], ids=lambda c: c["id"])
def test_valid_atomic_frame(case):
    # Given / When: these are the same literal serialized inputs consumed by TS.
    frame = parse_scene_frame(wire(case))
    restored = parse_scene_frame(frame.model_dump_json())
    # Then
    assert restored == frame
    assert frame.world.schema_version == 3
    assert len(frame.authorizations) == case["expected"]["authorizations"]
    assert "authorizations" not in frame.world.model_dump()


@pytest.mark.parametrize("case", [c for c in CASES if c["expected"]["code"] != "ok"], ids=lambda c: c["id"])
def test_reject_mixed_revision_or_authority(case):
    # Given / When: rejection exposes no partially parsed frame.
    with pytest.raises((SceneFrameError, MotionError)) as caught:
        parse_scene_frame(wire(case))
    # Then: independent expected codes also lock cross-component precedence.
    assert caught.value.code == case["expected"]["code"]
    assert caught.value.reference == case["expected"]["reference"]


def test_public_schema_matches_generated_strict_wire_boundary():
    # Given / When
    public = json.loads((ROOT / "shared/scene-frame-v1.schema.json").read_text())
    # Then: machine-consumed artifact parity, not a prose pin.
    assert public == scene_frame_schema()


@pytest.mark.parametrize("case_id", ["unknown_function", "missing_channel_only"])
def test_unknown_function_normalization_retains_evaluator_cause(case_id):
    # Given / When
    case = next(c for c in CASES if c["id"] == case_id)
    with pytest.raises(MotionError) as caught:
        parse_scene_frame(wire(case))
    # Then: the actual evaluator rejected before diagnostic normalization.
    assert caught.value.reference == case["expected"]["reference"]
    assert isinstance(caught.value.__cause__, MotionError)
    assert caught.value.__cause__.code == "unknown_function"


def test_frame_integer_lexical_cause_keeps_actual_world_path():
    # Given / When
    case = next(c for c in CASES if c["id"] == "float_elapsed")
    with pytest.raises(SceneFrameError) as caught:
        parse_scene_frame(wire(case))
    # Then
    assert caught.value.code == "invalid_contract"
    assert isinstance(caught.value.__cause__, MotionError)
    assert caught.value.__cause__.reference == "world.run.elapsed_ms"


@pytest.mark.parametrize("case_id", ["structural_not_started_no_owner", "structural_started_no_owner", "bath_unqualified_authority", "bath_unqualified_no_authority"])
def test_repaired_fixture_world_and_layout_preconditions(case_id):
    # Given: these negative inputs must reach the intended frame/motion owner.
    case = next(c for c in CASES if c["id"] == case_id)
    value = json.loads(case["raw"])
    # When
    world = FactoryWorld.model_validate(value["world"])
    layout = SpatialFactoryWorld.model_validate(value["layout"])
    # Then
    assert world.run.id == "factory-contract-run"
    assert layout.units == "m"


@pytest.mark.parametrize("case_id", ["multi_duplicate_parent_before_child", "multi_duplicate_decoded_parent_before_child", "full_valid_frame_multiple_duplicates", "truncated_with_multiple_duplicates"])
def test_frame_serialized_duplicate_order_retains_original_typed_cause(case_id):
    # Given / When: syntax must finish before any ordered duplicate/lexical check.
    case = next(c for c in CASES if c["id"] == case_id)
    with pytest.raises(MotionError) as caught:
        parse_scene_frame(wire(case))
    # Then
    assert caught.value.code == case["expected"]["code"]
    assert caught.value.reference == case["expected"]["reference"]
    assert isinstance(caught.value.__cause__, MotionError)
    assert caught.value.__cause__.code == case["expected"]["code"]
    if caught.value.code == "duplicate":
        assert caught.value.__cause__.reference == case["expected"]["reference"]


@pytest.mark.parametrize("scope", ["request", "envelope", "context", "registry"])
def test_existing_json_scopes_keep_their_prior_nested_duplicate_reference(scope):
    # Given: the new frame rule must not change the established motion readers.
    from app.operations.motion_json import motion_json
    case = next(c for c in CASES if c["id"] == "multi_duplicate_parent_before_child")
    # When / Then
    with pytest.raises(MotionError) as caught:
        motion_json(case["raw"], scope)
    assert caught.value.code == "duplicate"
    assert caught.value.reference == "qa"
