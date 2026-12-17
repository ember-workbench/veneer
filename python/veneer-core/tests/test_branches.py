"""The messages and the branches of the checks of the server functions that the fixtures do not
reach: the manifest reader, the schema converter, the form reader, the wire checks and
`is_contract_answer`. Each test states the behaviour that the code had before it was split into
small functions.
"""

from __future__ import annotations

from typing import Any

import pytest

from veneer.functions import is_contract_answer
from veneer.functions.form import FormError, form_args, form_values, parse_form_state
from veneer.functions.manifest import ManifestError, parse_manifest
from veneer.functions.schema import SchemaError, convert
from veneer.functions.wire import (
    _has_type,
    check_args,
    js_number,
    rename_keys,
    shape_result,
    to_json,
)

ARGS = {"type": "object", "properties": {}, "required": [], "additionalProperties": False}


def manifest(result: Any = None, **entry: Any) -> dict[str, Any]:
    function = {"name": "f", "runtime": "host", "args": ARGS, "result": result or ARGS}
    return {"version": 1, "functions": [{**function, **entry}]}


@pytest.mark.parametrize(
    ("result", "message"),
    [
        ({"enum": ["a"], "type": "string"}, r'f\.result: an enum has no key "type"'),
        ({"type": ["string", "integer"]}, r"f\.result: type must be one of string, integer"),
        (
            {"type": "object", "additionalProperties": False},
            r"f\.result: properties must be an object",
        ),
        (
            {"type": "object", "additionalProperties": False, "properties": {}},
            r"f\.result: required must be a list",
        ),
        (
            {
                "type": "object",
                "additionalProperties": False,
                "properties": {"a": {"type": "string"}},
                "required": ["a", "a"],
            },
            r"f\.result: required has a key two times",
        ),
        ("text", r"f\.result: a schema must be an object"),
        ({"type": "array"}, r"f\.result: an array schema must have items"),
    ],
)
def test_a_manifest_schema_that_breaks_the_subset_is_an_error(result, message):
    with pytest.raises(ManifestError, match=message):
        parse_manifest(manifest(result))


def test_a_manifest_function_that_is_not_an_object_or_has_an_unknown_key_is_an_error():
    with pytest.raises(ManifestError, match=r"^functions\.0 must be an object$"):
        parse_manifest({"version": 1, "functions": ["f"]})
    with pytest.raises(ManifestError, match=r'^f: a function has no key "extra"$'):
        parse_manifest(manifest(extra=1))


@pytest.mark.parametrize(
    ("schema", "message"),
    [
        ({"$ref": "#/$defs/A", "x": 1}, r'^p: a reference has no key "x"$'),
        (
            {"anyOf": [{"enum": ["a"]}, {"type": "null"}]},
            r"^p: an enum or a type that can be null cannot also be None$",
        ),
        ({"enum": ["a"], "type": "string", "minLength": 1}, r'^p: an enum has no key "minLength"$'),
        ({"enum": [1.5]}, r"^p: each enum value must be a string or an integer$"),
        ({"enum": [True]}, r"^p: each enum value must be a string or an integer$"),
        (
            {"type": "integer", "exclusiveMinimum": 0.5},
            r"^p: exclusiveMinimum of an integer must be an integer$",
        ),
        ({"type": "string", "pattern": "x"}, r'^p: the subset has no key "pattern" for the type'),
        ({"type": "array"}, r"^p: a list must give the type of its items$"),
        ({"type": "tuple"}, r"^p: the type must be a str, int, float, bool, None"),
        (
            {"type": "object", "properties": {"Bad": {"type": "string"}}},
            r'^p: "Bad" is not a name in snake case: a key of the subset is in snake case$',
        ),
        (
            {"type": "object", "properties": {}, "required": ["Bad"]},
            r"^p: .*snake case: a key of the subset is in snake case$",
        ),
    ],
)
def test_a_schema_that_the_subset_cannot_give_is_an_error(schema, message):
    with pytest.raises(SchemaError, match=message):
        convert(schema, {}, "p")


def test_the_converter_gives_the_forms_of_the_subset():
    assert convert({"const": "a"}, {}, "p") == {"enum": ["a"]}
    assert convert(
        {"type": "integer", "exclusiveMinimum": 0, "exclusiveMaximum": 10.0}, {}, "p"
    ) == {
        "type": "integer",
        "minimum": 1,
        "maximum": 9,
    }
    assert convert({"type": "number", "minimum": 2.0, "title": "T"}, {}, "p") == {
        "type": "number",
        "minimum": 2,
    }
    reference = {"$ref": "#/$defs/A"}
    assert convert({"anyOf": [reference, {"type": "null"}]}, {"A": {"type": "string"}}, "p") == {
        "type": ["string", "null"]
    }
    nested = {
        "type": "object",
        "properties": {"post_id": {"type": "integer"}},
        "required": ["post_id"],
    }
    assert convert(nested, {}, "p") == {
        "type": "object",
        "properties": {"post-id": {"type": "integer"}},
        "required": ["post-id"],
        "additionalProperties": False,
    }


FORM = {
    "type": "object",
    "properties": {
        "author": {
            "type": "object",
            "properties": {"name": {"type": "string"}},
            "required": ["name"],
            "additionalProperties": False,
        },
        "tags": {"type": "array", "items": {"type": "integer"}},
        "n": {"type": "number"},
        "flag": {"type": "boolean"},
        "kind": {"enum": [1, 2, "x"]},
        "none": {"type": ["string", "null"]},
    },
    "required": ["author"],
    "additionalProperties": False,
}


def test_form_args_keeps_the_text_of_a_name_that_the_schema_does_not_declare():
    fields = [("zzz", "1"), ("author", "x"), ("author.name", "y"), ("author.name", "z")]
    assert form_args(FORM, fields) == {
        "zzz": "1",
        "author": "x",
        "author.name": "z",
        "flag": False,
    }


def test_form_args_keeps_the_last_text_of_a_key_that_an_earlier_field_set():
    assert form_args(FORM, [("author.name", "y"), ("author", "z")])["author"] == "z"


def test_form_args_converts_the_text_of_each_type():
    fields = [
        ("tags", "1"),
        ("tags", "x"),
        ("n", "1.5e2"),
        ("flag", "on"),
        ("kind", "2"),
        ("none", ""),
        ("author.name", ""),
    ]
    assert form_args(FORM, fields) == {
        "tags": [1, "x"],
        "n": 150.0,
        "flag": True,
        "kind": 2,
        "none": None,
        "author": {"name": ""},
    }
    assert form_args(FORM, [("flag", "false"), ("n", "x"), ("kind", "y")]) == {
        "flag": False,
        "n": "x",
        "kind": "y",
    }
    assert form_args(FORM, [("flag", "maybe"), ("n", "")])["flag"] == "maybe"
    assert "n" not in form_args(FORM, [("n", "")])


def test_form_values_gives_a_list_for_a_repeated_list_field():
    fields = [("tags", "1"), ("tags", "2"), ("author.name", "a"), ("password", "x")]
    assert form_values(FORM, fields) == {"tags": ["1", "2"], "author.name": "a"}


@pytest.mark.parametrize(
    ("state", "message"),
    [
        ("x", "^a form state must be an object$"),
        (
            {"name": "f", "error": {"kind": "failed"}, "extra": 1},
            '^a form state has no key "extra"$',
        ),
        ({"name": "F", "error": {"kind": "failed"}}, "^name must be in kebab case$"),
        ({"name": "f", "error": {"kind": "nope"}}, "^error must have a kind: "),
        ({"name": "f", "error": "x"}, "^error must have a kind: "),
        ({"name": "f", "error": {"kind": "failed", "x": 1}}, '^an error has no key "x"$'),
        (
            {"name": "f", "error": {"kind": "failed", "fields": {}}},
            "^error.fields must be lists of texts, for the kind invalid only$",
        ),
        (
            {"name": "f", "error": {"kind": "invalid", "fields": {"a": "x"}}},
            "^error.fields must be lists of texts, for the kind invalid only$",
        ),
        (
            {"name": "f", "error": {"kind": "invalid", "fields": []}},
            "^error.fields must be lists of texts, for the kind invalid only$",
        ),
        (
            {"name": "f", "error": {"kind": "failed"}, "values": {"a": 1}},
            "^values must be texts or lists of texts$",
        ),
        (
            {"name": "f", "error": {"kind": "failed"}, "values": []},
            "^values must be texts or lists of texts$",
        ),
    ],
)
def test_a_form_state_that_breaks_the_contract_is_an_error(state, message):
    with pytest.raises(FormError, match=message):
        parse_form_state(state)


def test_a_form_state_keeps_the_order_of_the_contract():
    state = {
        "values": {"a": ["x"], "b": "y"},
        "error": {"fields": {"a": ["bad"]}, "kind": "invalid"},
        "name": "f",
    }
    parsed = parse_form_state(state)
    assert list(parsed) == ["name", "error", "values"]
    assert list(parsed["error"]) == ["kind", "fields"]
    assert parse_form_state({"name": "f", "error": {"kind": "failed"}}) == {
        "name": "f",
        "error": {"kind": "failed"},
    }


def test_the_wire_checks_reach_each_branch():
    assert _has_type("number", 10**400) is False
    assert _has_type("object", {}) is True
    assert _has_type("integer", True) is False
    assert js_number(float("nan")) == "null"
    assert to_json((1, "a", None, True, False)) == '[1,"a",null,true,false]'
    with pytest.raises(TypeError, match="object is not a JSON value"):
        to_json(object())
    schema = {
        "type": "object",
        "properties": {"a-b": {"type": "string"}, "c": {"type": ["integer", "null"]}},
        "required": ["a-b"],
    }
    assert rename_keys(schema, {"a-b": "x", "other": 1}) == {"a_b": "x"}
    assert shape_result(schema, {"a_b": "x", "other": 1}) == {"a-b": "x"}
    assert shape_result(schema, {"a_b": "x", "c": None}) == {"a-b": "x", "c": None}
    assert check_args(schema, {"a-b": 1, "z": 1}) == (
        None,
        {"a-b": ["must be a string"], "z": ["is not allowed"]},
    )


@pytest.mark.parametrize(
    ("status", "body", "expected"),
    [
        (200, b'{"ok":true,"refresh":false,"value":1}', True),
        (200, b'{"ok":true,"refresh":"no","value":1}', False),
        (200, b'{"ok":false,"refresh":false,"value":1}', False),
        (200, b'{"ok":true,"value":1}', False),
        (404, b'{"error":{"kind":"not-found"},"ok":false}', True),
        (404, b'{"error":{"kind":"failed"},"ok":false}', False),
        (500, b'{"error":{"kind":"failed"},"ok":false}', True),
        (500, b'{"error":{"kind":"not-found"},"ok":false}', False),
        (500, b'{"error":{"kind":"failed","fields":{}},"ok":false}', False),
        (422, b'{"error":{"fields":{"a":["x"]},"kind":"invalid"},"ok":false}', True),
        (422, b'{"error":{"fields":{"a":"x"},"kind":"invalid"},"ok":false}', False),
        (422, b'{"error":{"fields":[],"kind":"invalid"},"ok":false}', False),
        (422, b'{"error":{"fields":{},"kind":"failed"},"ok":false}', False),
        (422, b'{"error":{"kind":"invalid"},"ok":false}', False),
        (422, b'{"error":"x","ok":false}', False),
        (422, b'{"error":{"kind":"invalid","fields":{}},"ok":true}', False),
        (418, b'{"error":{"kind":"failed"},"ok":false}', False),
        (200, b"[1]", False),
        (200, b"NaN", False),
        (200, b"not json", False),
        (200, b"\xff", False),
    ],
)
def test_is_contract_answer_checks_the_body_for_each_status(status, body, expected):
    assert is_contract_answer(status, body) is expected
