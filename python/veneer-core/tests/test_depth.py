"""The nesting depth of the recursive readers. Before the health refactor (PR 40) each reader
used one stack frame for each level of nesting, so it read a schema about 990 levels deep. The
tests use 900 levels.
"""

from __future__ import annotations

from typing import Any

from veneer.functions.manifest import parse_manifest
from veneer.functions.schema import convert
from veneer.functions.wire import check_args, rename_keys

DEPTH = 900


def nested_objects(depth: int) -> dict[str, Any]:
    schema: dict[str, Any] = {"type": "string"}
    for _ in range(depth):
        schema = {
            "type": "object",
            "properties": {"a": schema},
            "required": ["a"],
            "additionalProperties": False,
        }
    return schema


def nested_value(depth: int) -> dict[str, Any]:
    value: Any = "x"
    for _ in range(depth):
        value = {"a": value}
    return value


def nested_pydantic(depth: int) -> dict[str, Any]:
    schema: dict[str, Any] = {"type": "string"}
    for _ in range(depth):
        schema = {"type": "object", "properties": {"a": schema}, "required": ["a"]}
    return schema


def test_parse_manifest_reads_nested_objects() -> None:
    entry = {
        "name": "f",
        "runtime": "host",
        "args": nested_objects(DEPTH - 1),
        "result": {"type": "string"},
    }
    assert parse_manifest({"version": 1, "functions": [entry]})["functions"] == [entry]


def test_check_args_reads_nested_objects() -> None:
    value = nested_value(DEPTH)
    assert check_args(nested_objects(DEPTH), value) == (value, {})


def test_rename_keys_reads_nested_objects() -> None:
    value = nested_value(DEPTH)
    assert rename_keys(nested_objects(DEPTH), value) == value


def test_convert_reads_nested_objects() -> None:
    assert convert(nested_pydantic(DEPTH), {}, "t") == nested_objects(DEPTH)
