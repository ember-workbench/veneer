"""The JSON Schema of a Python type, in the subset of the manifest. Pydantic makes the JSON
Schema (`TypeAdapter(...).json_schema()`), and this module converts it to the subset that
`readSchema` of `@veneer-ts/ssr` reads. It refuses a schema that it cannot convert, with the
path of the part.
"""

from __future__ import annotations

from typing import Any

from .wire import snake_to_kebab

#: The keys of each type of the subset, from `KEYS` of packages/ssr/src/functions.ts.
KEYS = {
    "string": {"minLength", "maxLength"},
    "integer": {"minimum", "maximum"},
    "number": {"minimum", "maximum"},
    "boolean": set(),
    "null": set(),
    "array": {"items", "minItems", "maxItems"},
    "object": {"properties", "required", "additionalProperties"},
}
#: The keys that only describe a value. The subset does not have them.
NOTES = {"title", "description", "default", "examples"}
NULL = {"type": "null"}


class SchemaError(ValueError):
    """A type that the schema subset of the manifest cannot give."""


def json_schema(annotation: Any, path: str, mode: str = "validation") -> dict[str, Any]:
    """The schema of the subset for a Python type, for example a Pydantic model."""
    from pydantic import TypeAdapter

    schema = TypeAdapter(annotation).json_schema(mode=mode)
    return convert(schema, schema.pop("$defs", {}), path)


def _number(value: Any) -> Any:
    return int(value) if isinstance(value, float) and value.is_integer() else value


def _kebab(key: str, path: str) -> str:
    try:
        return snake_to_kebab(key)
    except ValueError as error:
        raise _fail(path, f"{error}: a key of the subset is in snake case") from error


def _fail(path: str, message: str) -> SchemaError:
    return SchemaError(f"{path}: {message}")


def _without_notes(schema: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in schema.items() if key not in NOTES}


def _follow_ref(
    schema: dict[str, Any], defs: dict[str, Any], path: str, seen: tuple
) -> tuple[dict[str, Any], tuple]:
    """The schema that a reference names, and the names that were followed."""
    name = schema.pop("$ref").removeprefix("#/$defs/")
    if schema:
        raise _fail(path, f'a reference has no key "{next(iter(schema))}"')
    if name in seen or name not in defs:
        raise _fail(path, f"the model {name} refers to itself, and the subset has no recursion")
    return _without_notes(defs[name]), (*seen, name)


def _union_option(schema: dict[str, Any], path: str) -> dict[str, Any]:
    """The option of `<type> | None` that is not None."""
    options = schema.pop("anyOf")
    if schema or len(options) != 2 or NULL not in options or options[0] == options[1]:
        raise _fail(path, "a union is in the subset only as <type> | None")
    return next(o for o in options if o != NULL)


def _nullable_union(other: dict[str, Any], path: str) -> dict:
    if "type" not in other or isinstance(other["type"], list):
        raise _fail(path, "an enum or a type that can be null cannot also be None")
    return {**other, "type": [other["type"], "null"]}


def _convert_enum(schema: dict[str, Any], path: str) -> dict:
    schema.pop("type", None)
    if len(schema) != 1:
        raise _fail(path, f'an enum has no key "{next(k for k in schema if k != "enum")}"')
    for item in schema["enum"]:
        if isinstance(item, bool) or not isinstance(item, (str, int)):
            raise _fail(path, "each enum value must be a string or an integer")
    return {"enum": list(schema["enum"])}


_EXCLUSIVE = (("exclusiveMinimum", 1, "minimum"), ("exclusiveMaximum", -1, "maximum"))


def _inclusive_bounds(schema: dict[str, Any], path: str) -> None:
    """Replaces the exclusive bounds of an integer schema with inclusive bounds."""
    for key, step, bound in _EXCLUSIVE:
        if key in schema:
            value = schema.pop(key)
            if not float(value).is_integer():
                raise _fail(path, f"{key} of an integer must be an integer")
            schema[bound] = int(value) + step


def _object_properties(schema: dict[str, Any], path: str) -> dict[str, Any]:
    if schema.get("additionalProperties", False) is not False:
        raise _fail(path, "an object with free keys, such as a dict, is not in the subset")
    return schema.get("properties", {})


def _object_required(schema: dict[str, Any], path: str) -> list[str]:
    return [_kebab(key, path) for key in schema.get("required", [])]


def convert(schema: dict[str, Any], defs: dict[str, Any], path: str, seen: tuple = ()) -> dict:
    """Converts one Pydantic schema to the subset. `defs` is the `$defs` of the top schema.
    The recursion is direct: a helper between would use more stack frames for each level.
    """
    schema = _without_notes(schema)
    while "$ref" in schema:
        schema, seen = _follow_ref(schema, defs, path, seen)
    if "anyOf" in schema:
        return _nullable_union(convert(_union_option(schema, path), defs, path, seen), path)
    if "const" in schema:
        schema["enum"] = [schema.pop("const")]
    if "enum" in schema:
        return _convert_enum(schema, path)
    kind = _typed_kind(schema, path)
    out = {key: _number(value) for key, value in schema.items()}
    if kind == "array":
        out["items"] = convert(_items_schema(schema, path), defs, f"{path}.items", seen)
    if kind == "object":
        properties = {}
        for key, child in _object_properties(schema, path).items():
            name = _kebab(key, path)
            properties[name] = convert(child, defs, f"{path}.properties.{name}", seen)
        out["properties"] = properties
        out["required"] = _object_required(schema, path)
        out["additionalProperties"] = False
    return out


def _check_keys(schema: dict[str, Any], kind: str, path: str) -> None:
    for key in schema:
        if key != "type" and key not in KEYS[kind]:
            raise _fail(path, f'the subset has no key "{key}" for the type {kind}')


def _items_schema(schema: dict[str, Any], path: str) -> dict[str, Any]:
    if "items" not in schema:
        raise _fail(path, "a list must give the type of its items")
    return schema["items"]


def _typed_kind(schema: dict[str, Any], path: str) -> str:
    """The type name of a typed schema, after the checks of its type and of its keys."""
    kind = schema.get("type")
    if kind not in KEYS:
        raise _fail(
            path, "the type must be a str, int, float, bool, None, list, a model or a Literal"
        )
    if kind == "integer":
        _inclusive_bounds(schema, path)
    _check_keys(schema, kind, path)
    return kind
