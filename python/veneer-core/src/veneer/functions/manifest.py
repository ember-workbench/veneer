"""The reader of a manifest file: a port of `parseManifest` in `packages/ssr/src/functions.ts`,
with the same messages. A host reads the JS manifest (`veneer manifest <module> --runtime js`)
with `read_js_manifest()`, and merges its entries into its own manifest.
"""

from __future__ import annotations

import json
import os
from typing import Any

from .wire import _has_type, is_function_name

TYPE_NAMES = ["string", "integer", "number", "boolean", "null", "array", "object"]
_KEYS = {
    "string": ["minLength", "maxLength"],
    "integer": ["minimum", "maximum"],
    "number": ["minimum", "maximum"],
    "boolean": [],
    "null": [],
    "array": ["items", "minItems", "maxItems"],
    "object": ["properties", "required", "additionalProperties"],
}
_COUNTS = ["minLength", "maxLength", "minItems", "maxItems"]
_PAIRS = [("minLength", "maxLength"), ("minimum", "maximum"), ("minItems", "maxItems")]


class ManifestError(ValueError):
    """A manifest that does not keep the contract. The message names the path."""


def _is_count(value: Any) -> bool:
    return _has_type("integer", value) and value >= 0


def _fail(path: str, message: str) -> ManifestError:
    return ManifestError(f"{path}: {message}")


def _read_enum(value: dict[str, Any], path: str) -> None:
    unknown = [key for key in value if key != "enum"]
    if unknown:
        raise _fail(path, f'an enum has no key "{unknown[0]}"')
    _read_enum_values(value["enum"], path)


def _read_enum_values(values: Any, path: str) -> None:
    if not isinstance(values, list) or not values:
        raise _fail(path, "enum must be a list of values")
    if not all(isinstance(item, str) or _has_type("integer", item) for item in values):
        raise _fail(path, "each enum value must be a string or an integer")
    if len(set(values)) != len(values):
        raise _fail(path, "enum has a value two times")


def _is_nullable_pair(kind: Any) -> bool:
    """True for the type `[<type>, "null"]`."""
    return isinstance(kind, list) and len(kind) == 2 and kind[1] == "null" and kind[0] != "null"


def _no_type(value: dict[str, Any], path: str) -> ManifestError:
    if not value:
        return _fail(path, "a schema must have a type or an enum")
    return _fail(path, f'a schema has no key "{next(iter(value))}"')


def _read_type_name(value: dict[str, Any], path: str) -> str:
    """The name of the type of `value`. It checks the `type` key and the other keys."""
    if "type" not in value:
        raise _no_type(value, path)
    kind = value["type"]
    pair = _is_nullable_pair(kind)
    name = kind[0] if pair else kind
    if name not in TYPE_NAMES:
        raise _fail(path, f'type must be one of {", ".join(TYPE_NAMES)}, or [<type>, "null"]')
    if isinstance(kind, list) and not pair:
        raise _fail(path, 'type can be a list only as [<type>, "null"]')
    _read_keys(value, name, path)
    return name


def _read_keys(value: dict[str, Any], name: str, path: str) -> None:
    for key in value:
        if key != "type" and key not in _KEYS[name]:
            raise _fail(path, f'a schema of type {name} has no key "{key}"')


def _read_bounds(value: dict[str, Any], path: str) -> None:
    for key in _COUNTS:
        if key in value and not _is_count(value[key]):
            raise _fail(path, f"{key} must be an integer of 0 or more")
    for key in ("minimum", "maximum"):
        if key in value and not _has_type("number", value[key]):
            raise _fail(path, f"{key} must be a number")
    _read_pairs(value, path)


def _read_pairs(value: dict[str, Any], path: str) -> None:
    for low, high in _PAIRS:
        if low in value and high in value and value[low] > value[high]:
            raise _fail(path, f"{low} must not be more than {high}")


def _check_property_key(key: str, path: str) -> None:
    if not is_function_name(key):
        raise _fail(path, f'property "{key}" must be in kebab case')


def _read_object_parts(value: dict[str, Any], path: str) -> tuple[dict[str, Any], list[Any]]:
    """The `properties` and the `required` of an object schema, after their type checks."""
    if value.get("additionalProperties") is not False:
        raise _fail(path, "additionalProperties must be false")
    properties = value.get("properties")
    if not isinstance(properties, dict):
        raise _fail(path, "properties must be an object")
    required = value.get("required")
    if not isinstance(required, list):
        raise _fail(path, "required must be a list")
    return properties, required


def _read_required(properties: dict[str, Any], required: list[Any], path: str) -> None:
    for key in required:
        if not isinstance(key, str) or key not in properties:
            raise _fail(path, f'required has "{key}", not a property')
    if len(set(required)) != len(required):
        raise _fail(path, "required has a key two times")


def _read_schema(value: Any, path: str) -> None:
    """Checks that `value` is a schema of the subset. It raises a `ManifestError` with the path.
    The recursion is direct: a helper between would use more stack frames for each level.
    """
    if not isinstance(value, dict):
        raise _fail(path, "a schema must be an object")
    if "enum" in value:
        _read_enum(value, path)
        return
    name = _read_type_name(value, path)
    _read_bounds(value, path)
    if name == "array":
        if "items" not in value:
            raise _fail(path, "an array schema must have items")
        _read_schema(value["items"], f"{path}.items")
    if name == "object":
        properties, required = _read_object_parts(value, path)
        for key, child in properties.items():
            _check_property_key(key, path)
            _read_schema(child, f"{path}.properties.{key}")
        _read_required(properties, required, path)


def _read_entry_keys(entry: dict[str, Any], name: str) -> None:
    for key in entry:
        if key not in ("name", "runtime", "args", "result"):
            raise ManifestError(f'{name}: a function has no key "{key}"')


def _read_entry(entry: Any, index: int, seen: set[str]) -> None:
    """Checks one entry of `functions`, and adds its name to `seen`."""
    if not isinstance(entry, dict):
        raise ManifestError(f"functions.{index} must be an object")
    name = entry.get("name")
    if not is_function_name(name):
        raise ManifestError(f"functions.{index}: name must be in kebab case")
    _read_entry_keys(entry, name)
    if name in seen:
        raise ManifestError(f"two functions have the name {name}")
    seen.add(name)
    if entry.get("runtime") not in ("host", "js"):
        raise ManifestError(f'{name}: runtime must be "host" or "js"')
    _read_schema(entry.get("args"), f"{name}.args")
    if entry["args"].get("type") != "object":
        raise ManifestError(f"{name}.args: args must be an object schema that cannot be null")
    _read_schema(entry.get("result"), f"{name}.result")


def _read_version(value: Any) -> None:
    """Checks the keys and the version of a manifest."""
    if not isinstance(value, dict):
        raise ManifestError("a manifest must be an object")
    for key in value:
        if key not in ("version", "functions"):
            raise ManifestError(f'a manifest has no key "{key}"')
    if value.get("version") != 1 or not _has_type("integer", value.get("version")):
        raise ManifestError("version must be 1")


def parse_manifest(value: Any) -> dict[str, Any]:
    """Checks a manifest and each schema in it, and returns it. It raises a `ManifestError` that
    names the path, for example `create-comment.args.properties.body: …`.
    """
    _read_version(value)
    entries = value.get("functions")
    if not isinstance(entries, list):
        raise ManifestError("functions must be a list")
    seen: set[str] = set()
    for index, entry in enumerate(entries):
        _read_entry(entry, index, seen)
    return value


def _refuse_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def read_js_manifest(path: str | os.PathLike[str]) -> list[dict[str, Any]]:
    """The entries of the JS manifest file at `path`. Each entry must have `"runtime": "js"`.
    It raises a `ManifestError` with the path of the file, so the host stops at boot.
    """
    try:
        with open(path, encoding="utf-8") as file:
            value = json.loads(file.read(), parse_constant=_refuse_constant)
    except (OSError, ValueError) as error:
        raise ManifestError(
            f"{path}: the JS manifest is not JSON or cannot be read: {error}"
        ) from error
    try:
        entries = parse_manifest(value)["functions"]
        for entry in entries:
            if entry["runtime"] != "js":
                raise ManifestError(f'{entry["name"]}: runtime must be "js" in a JS manifest')
    except ManifestError as error:
        raise ManifestError(f"{path}: {error}") from None
    return entries
