"""Motion-owned syntax-first UTF-8/duplicate and strict numeric boundary."""

import json
from dataclasses import dataclass
from typing import Final, Literal, assert_never
from pydantic import JsonValue, TypeAdapter
from .motion_types import MotionError

SNAPSHOT_INTEGERS: Final = frozenset(
    {
        "seed",
        "elapsed_ms",
        "duration_ms",
        "revision",
        "event_sequence",
        "speed",
        "quantity_kg",
        "route_version",
        "planned_kg",
        "received_at_ms",
        "weight_kg",
        "ordinal",
        "transferred_kg",
        "start_ms",
        "end_ms",
        "ready_at_ms",
        "planned_duration_ms",
        "at_ms",
        "sequence",
        "capacity_kg",
        "available_at_ms",
        "acquired_at_ms",
        "released_at_ms",
        "eta_ms",
    }
)
MOTION_INTEGERS: Final = frozenset(
    {
        "schema_version",
        "revision",
        "confirmed_sim_ms",
        "phase_start_ms",
        "phase_end_ms",
        "effective_sim_ms",
        "at_ms",
    }
)
JSON_VALUE: Final = TypeAdapter(JsonValue)


def reject_constant(value: str) -> JsonValue:
    raise MotionError("json", value)


def unique_pairs(pairs: list[tuple[str, JsonValue]]) -> dict[str, JsonValue]:
    result: dict[str, JsonValue] = {}
    for key, value in pairs:
        if key in result:
            raise MotionError("duplicate", key)
        result[key] = value
    return result



@dataclass(frozen=True, slots=True)
class _FrameObjectPairs:
    pairs: tuple[tuple[str, "_FrameNode"], ...]


type _FrameNode = _FrameObjectPairs | list[_FrameNode] | str | int | float | bool | None


def _frame_pairs(pairs: list[tuple[str, _FrameNode]]) -> _FrameObjectPairs:
    return _FrameObjectPairs(tuple(pairs))


def _frame_value(node: _FrameNode) -> JsonValue:
    """Visit each decoded key before its value, preserving serialized encounter order."""
    match node:
        case _FrameObjectPairs():
            result: dict[str, JsonValue] = {}
            for key, child in node.pairs:
                if key in result:
                    raise MotionError("duplicate", key)
                result[key] = _frame_value(child)
            return result
        case list():
            return [_frame_value(child) for child in node]
        case str() | int() | float() | bool() | None:
            return node
        case unreachable:
            assert_never(unreachable)


def strict_integers(value: JsonValue, path: tuple[str, ...], *, frame: bool = False) -> None:
    """Keep strict T5/motion scalars separate from T3 mathematical integers."""
    match value:
        case dict():
            for key, item in value.items():
                strict_integers(item, (*path, key), frame=frame)
        case list():
            for item in value:
                strict_integers(item, path, frame=frame)
        case float():
            snapshot = path[:2] == ("context", "snapshot") or (frame and path[:1] == ("world",))
            world = path[:2] == ("context", "world") or (frame and path[:1] == ("layout",))
            keys = SNAPSHOT_INTEGERS if snapshot else MOTION_INTEGERS
            frame_integer = frame and path[:1] == ("world",) and (
                path[-1] == "schema_version" or (len(path) > 1 and path[1] == "kpis" and path[-1] != "run_id"))
            if frame_integer or (not world and path and path[-1] in keys):
                raise MotionError("invalid_contract", ".".join(path))
        case str() | int() | bool() | None:
            pass
        case unreachable:
            assert_never(unreachable)


def motion_json(
    raw: str | bytes,
    scope: Literal["request", "envelope", "context", "registry", "frame"] = "request",
) -> JsonValue:
    """Complete syntax before inspecting any duplicate keys or strict scalars."""
    try:
        match raw:
            case bytes():
                text = raw.decode("utf-8-sig", errors="strict")
            case str():
                text = raw
            case unreachable:
                assert_never(unreachable)
        json.loads(text, parse_constant=reject_constant)
        if scope == "frame":
            tree = json.loads(text, object_pairs_hook=_frame_pairs, parse_constant=reject_constant)
            value = JSON_VALUE.validate_python(_frame_value(tree))
        else:
            value = JSON_VALUE.validate_python(
                json.loads(
                    text, object_pairs_hook=unique_pairs, parse_constant=reject_constant
                )
            )
    except (UnicodeDecodeError, json.JSONDecodeError, RecursionError) as error:
        raise MotionError("json", "UTF-8/JSON") from error
    strict_integers(value, ("context",) if scope == "context" else (), frame=scope == "frame")
    return value
