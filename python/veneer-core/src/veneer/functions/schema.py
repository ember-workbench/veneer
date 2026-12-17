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


def _convert_ref(schema: dict[str, Any], defs: dict[str, Any], path: str, seen: tuple) -> dict:
    name = schema.pop("$ref").removeprefix("#/$defs/")
    if schema:
        raise _fail(path, f'a reference has no key "{next(iter(schema))}"')
    if name in seen or name not in defs:
        raise _fail(path, f"the model {name} refers to itself, and the subset has no recursion")
    return convert(defs[name], defs, path, (*seen, name))


def _convert_union(schema: dict[str, Any], defs: dict[str, Any], path: str, seen: tuple) -> dict:
    options = schema.pop("anyOf")
    if schema or len(options) != 2 or NULL not in options or options[0] == options[1]:
        raise _fail(path, "a union is in the subset only as <type> | None")
    other = convert(next(o for o in options if o != NULL), defs, path, seen)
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


def _convert_object(
    schema: dict[str, Any], out: dict[str, Any], defs: dict[str, Any], path: str, seen: tuple
) -> None:
    if schema.get("additionalProperties", False) is not False:
        raise _fail(path, "an object with free keys, such as a dict, is not in the subset")
    properties = {}
    for key, child in schema.get("properties", {}).items():
        name = _kebab(key, path)
        properties[name] = convert(child, defs, f"{path}.properties.{name}", seen)
    out["properties"] = properties
    out["required"] = [_kebab(key, path) for key in schema.get("required", [])]
    out["additionalProperties"] = False


def convert(schema: dict[str, Any], defs: dict[str, Any], path: str, seen: tuple = ()) -> dict:
    """Converts one Pydantic schema to the subset. `defs` is the `$defs` of the top schema."""
    schema = {key: value for key, value in schema.items() if key not in NOTES}
    if "$ref" in schema:
        return _convert_ref(schema, defs, path, seen)
    if "anyOf" in schema:
        return _convert_union(schema, defs, path, seen)
    if "const" in schema:
        schema["enum"] = [schema.pop("const")]
    if "enum" in schema:
        return _convert_enum(schema, path)
    return _convert_typed(schema, defs, path, seen)


def _check_keys(schema: dict[str, Any], kind: str, path: str) -> None:
    for key in schema:
        if key != "type" and key not in KEYS[kind]:
            raise _fail(path, f'the subset has no key "{key}" for the type {kind}')


def _convert_items(schema: dict[str, Any], defs: dict[str, Any], path: str, seen: tuple) -> dict:
    if "items" not in schema:
        raise _fail(path, "a list must give the type of its items")
    return convert(schema["items"], defs, f"{path}.items", seen)


def _convert_typed(schema: dict[str, Any], defs: dict[str, Any], path: str, seen: tuple) -> dict:
    kind = schema.get("type")
    if kind not in KEYS:
        raise _fail(
            path, "the type must be a str, int, float, bool, None, list, a model or a Literal"
        )
    if kind == "integer":
        _inclusive_bounds(schema, path)
    _check_keys(schema, kind, path)
    out = {key: _number(value) for key, value in schema.items()}
    if kind == "array":
        out["items"] = _convert_items(schema, defs, path, seen)
    if kind == "object":
        _convert_object(schema, out, defs, path, seen)
    return out
