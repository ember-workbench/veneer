"""The wire parts of the server functions, with no Pydantic: the names, the body of a call, the
schema check, the shape of a result and the bytes of an answer. Each function is a port of the
same function in `packages/ssr/src/functions.ts`, with the same messages and the same order of
the fields. The fixtures `packages/ssr/tests/fixtures/function-*.json` are the reference.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Callable, Mapping
from decimal import Decimal
from typing import Any

from ..state import _SURROGATE

#: The path prefix of the server function endpoint.
PREFIX = "/_veneer/fn/"
#: The largest body of a call, in bytes. A larger body gets 413.
MAX_BODY_BYTES = 65_536
#: The most levels of nesting in the body of a call. The body object is level 1.
MAX_DEPTH = 32
#: The largest integer that JavaScript keeps exactly (`Number.MAX_SAFE_INTEGER`).
MAX_SAFE_INTEGER = 2**53 - 1

_KEBAB = re.compile(r"[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*")
_SNAKE = re.compile(r"[a-z][a-z0-9]*(?:_[a-z][a-z0-9]*)*")
_CAMEL = re.compile(r"[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)*")


class CallError(ValueError):
    """A body that does not keep the contract. The adapter answers 400."""


class ResultError(ValueError):
    """A value of a function that does not match its result schema. The adapter answers 500."""


def is_function_name(name: object) -> bool:
    """True for a name in kebab case: the form of a function name and a key on the wire."""
    return isinstance(name, str) and _KEBAB.fullmatch(name) is not None


def _must_match(name: str, pattern: re.Pattern[str], form: str) -> None:
    if not isinstance(name, str) or pattern.fullmatch(name) is None:
        raise ValueError(f"{json.dumps(name, ensure_ascii=False)} is not a name in {form} case")


def kebab_to_snake(name: str) -> str:
    """`post-id` to `post_id`."""
    _must_match(name, _KEBAB, "kebab")
    return name.replace("-", "_")


def snake_to_kebab(name: str) -> str:
    """`post_id` to `post-id`."""
    _must_match(name, _SNAKE, "snake")
    return name.replace("_", "-")


def kebab_to_camel(name: str) -> str:
    """`post-id` to `postId`."""
    _must_match(name, _KEBAB, "kebab")
    return re.sub(r"-([a-z])", lambda match: match.group(1).upper(), name)


def camel_to_kebab(name: str) -> str:
    """`postId` to `post-id`."""
    _must_match(name, _CAMEL, "camel")
    return re.sub(r"[A-Z]", lambda match: "-" + match.group().lower(), name)


# ---------- the body ----------


def _refuse_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def _depth_over(value: Any, limit: int) -> bool:
    """True when a JSON value has more than `limit` levels. It uses a stack, not recursion."""
    stack = [(value, 1)]
    while stack:
        item, level = stack.pop()
        if not isinstance(item, (dict, list)):
            continue
        if level > limit:
            return True
        children = item.values() if isinstance(item, dict) else item
        stack.extend((child, level + 1) for child in children)
    return False


def parse_body(body: bytes) -> dict[str, Any]:
    """Reads the bytes of a call body: UTF-8, JSON, `MAX_DEPTH` levels or fewer, an object with
    only the key `args`, and `args` an object. It returns the args, or raises a `CallError`.
    The adapter checks the size (413) before it reads the body.
    """
    try:
        # utf-8-sig: TextDecoder of the reference host removes a byte order mark too.
        value = json.loads(body.decode("utf-8-sig"), parse_constant=_refuse_constant)
    except (ValueError, RecursionError) as error:
        raise CallError("the body is not JSON") from error
    if _depth_over(value, MAX_DEPTH):
        raise CallError(f"the body has more than {MAX_DEPTH} levels")
    if (
        not isinstance(value, dict)
        or list(value) != ["args"]
        or not isinstance(value["args"], dict)
    ):
        raise CallError('the body must be {"args": {…}}')
    return value["args"]


# ---------- the bytes of JSON, as JSON.stringify writes them ----------


def _js_digits_text(digits: str, n: int) -> str:
    """The text of the value `digits` x 10^(n - len(digits)): the steps 6 to 12 of the ECMAScript
    text for the Number to String conversion.
    """
    k = len(digits)
    if k <= n <= 21:
        return digits + "0" * (n - k)
    if 0 < n <= 21:
        return digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return "0." + "0" * -n + digits
    mantissa = digits[0] + ("." + digits[1:] if k > 1 else "")
    return mantissa + f"e{'+' if n > 0 else '-'}{abs(n - 1)}"


def js_number(number: int | float) -> str:
    """A number as `JSON.stringify` writes it: `2.0` is `2`, `1e-7` is `1e-7`, `1e21` is
    `1e+21`. The digits come from `repr`, which gives the shortest digits, as JavaScript does.
    See https://tc39.es/ecma262/#sec-numeric-types-number-tostring.
    """
    if isinstance(number, int):
        return str(number)
    if not math.isfinite(number):
        return "null"
    if number == 0:
        return "0"
    _, parts, exponent = Decimal(repr(abs(number))).as_tuple()
    raw = "".join(map(str, parts)).lstrip("0")
    digits = raw.rstrip("0")
    # The value is digits x 10^(n - k), as in the ECMAScript text.
    text = _js_digits_text(digits, int(exponent) + len(raw))
    return ("-" if number < 0 else "") + text


def js_string(text: str) -> str:
    """A string as `JSON.stringify` writes it: no `\\uXXXX` for non-ASCII, `\\u0001` for a
    control character, and a lone surrogate as an escape in lower case.
    """
    quoted = json.dumps(text, ensure_ascii=False)
    return _SURROGATE.sub(lambda match: f"\\u{ord(match.group()):04x}", quoted)


def to_json(value: Any) -> str:
    """The compact JSON text of a value of the wire (dict, list, str, int, float, bool, None),
    byte for byte as `JSON.stringify` writes it.
    """
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return js_number(value)
    if isinstance(value, str):
        return js_string(value)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(to_json(item) for item in value) + "]"
    if isinstance(value, Mapping):
        return "{" + ",".join(f"{js_string(k)}:{to_json(v)}" for k, v in value.items()) + "}"
    raise TypeError(f"{type(value).__name__} is not a JSON value")


def pretty_json(value: Any, pad: str = "") -> str:
    """The JSON text of `JSON.stringify(value, null, 2)`."""
    inner = pad + "  "
    if isinstance(value, Mapping) and value:
        items = [f"{inner}{js_string(k)}: {pretty_json(v, inner)}" for k, v in value.items()]
        return "{\n" + ",\n".join(items) + f"\n{pad}}}"
    if isinstance(value, (list, tuple)) and value:
        return "[\n" + ",\n".join(inner + pretty_json(item, inner) for item in value) + f"\n{pad}]"
    return to_json(value)


def answer_json(result: Mapping[str, Any]) -> bytes:
    """The bytes of an answer, with the keys in the order of the contract."""
    if result["ok"]:
        body = {"ok": True, "value": result.get("value"), "refresh": result["refresh"]}
    else:
        error = result["error"]
        fields = error.get("fields")
        body = {
            "ok": False,
            "error": {"kind": error["kind"], **({"fields": fields} if fields else {})},
        }
    return to_json(body).encode("utf-8")


# ---------- the schema check ----------

_NOUNS = {
    "string": "a string",
    "integer": "an integer",
    "number": "a number",
    "boolean": "true or false",
    "null": "null",
    "array": "a list",
    "object": "an object",
}


def _count(n: int, noun: str) -> str:
    return f"{n} {noun}{'' if n == 1 else 's'}"


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_integer(value: Any) -> bool:
    # `Number.isSafeInteger`: 2.0 is an integer, true is not.
    integral = isinstance(value, int) or (isinstance(value, float) and value.is_integer())
    return _is_number(value) and integral and abs(value) <= MAX_SAFE_INTEGER


def _is_finite_number(value: Any) -> bool:
    try:
        return _is_number(value) and math.isfinite(value)
    except OverflowError:  # an int larger than a float: Infinity in JavaScript
        return False


_TYPE_CHECKS: dict[str, Callable[[Any], bool]] = {
    "string": lambda value: isinstance(value, str),
    "integer": _is_integer,
    "number": _is_finite_number,
    "boolean": lambda value: isinstance(value, bool),
    "null": lambda value: value is None,
    "array": lambda value: isinstance(value, list),
}


def _has_type(name: str, value: Any) -> bool:
    check = _TYPE_CHECKS.get(name)
    return check(value) if check else isinstance(value, dict)


def _type_of(schema: Mapping[str, Any]) -> tuple[str, bool] | None:
    if "enum" in schema:
        return None
    kind = schema["type"]
    return (kind[0], True) if isinstance(kind, list) else (kind, False)


def _in_enum(values: list[Any], value: Any) -> bool:
    # `Array.prototype.includes`: true is not 1, and 1.0 is 1.
    return not isinstance(value, bool) and value in values


#: The keys of the size of a type, and the noun of one item.
_SIZES = {
    "string": ("minLength", "maxLength", "character"),
    "array": ("minItems", "maxItems", "item"),
}


def _size_error(name: str, schema: Mapping[str, Any], value: Any) -> str | None:
    sizes = _SIZES.get(name)
    if sizes is None:
        return None
    low, high, noun = sizes
    size = len(value)
    if low in schema and size < schema[low]:
        return f"must have {_count(schema[low], noun)} or more"
    if high in schema and size > schema[high]:
        return f"must have {_count(schema[high], noun)} or fewer"
    return None


def _range_error(name: str, schema: Mapping[str, Any], value: Any) -> str | None:
    if name not in ("integer", "number"):
        return None
    if "minimum" in schema and value < schema["minimum"]:
        return f"must be {js_number(schema['minimum'])} or more"
    if "maximum" in schema and value > schema["maximum"]:
        return f"must be {js_number(schema['maximum'])} or less"
    return None


def _own_error(schema: Mapping[str, Any], value: Any) -> str | None:
    """The first message for a value, or None. It does not look into the children."""
    kind = _type_of(schema)
    if kind is None:
        values = schema["enum"]
        if _in_enum(values, value):
            return None
        return "must be one of " + ", ".join(to_json(item) for item in values)
    name, nullable = kind
    if nullable and value is None:
        return None
    if not _has_type(name, value):
        return f"must be {_NOUNS[name]}{' or null' if nullable else ''}"
    return _size_error(name, schema, value) or _range_error(name, schema, value)


def _join(path: str, key: str | int) -> str:
    return f"{path}.{key}" if path else f"{key}"


def _is_leaf(schema: Mapping[str, Any], value: Any) -> bool:
    return value is None or "type" not in schema


def _is_list_of(schema: Mapping[str, Any], value: Any) -> bool:
    return isinstance(value, list) and "items" in schema


def _flag_missing(
    schema: Mapping[str, Any], key: str, path: str, fields: dict[str, list[str]]
) -> None:
    if key in schema["required"]:
        fields[_join(path, key)] = ["is required"]


def _flag_extra_keys(
    properties: Mapping[str, Any], value: Any, path: str, fields: dict[str, list[str]]
) -> None:
    for key in value:
        if key not in properties:
            fields[_join(path, key)] = ["is not allowed"]


def _check(schema: Mapping[str, Any], value: Any, path: str, fields: dict[str, list[str]]) -> Any:
    """Checks `value`, adds a message for each bad field to `fields`, and returns a new value.
    The order of the fields: the properties of an object in sorted order (depth first), then
    the keys that the schema does not declare, in the order of the value.
    """
    message = _own_error(schema, value)
    if message is not None:
        fields[path] = [message]
        return None
    if _is_leaf(schema, value):
        return value
    if _is_list_of(schema, value):
        return [
            _check(schema["items"], item, _join(path, i), fields) for i, item in enumerate(value)
        ]
    if "properties" in schema:
        # The recursion is direct: a helper between would use more stack frames for each level.
        properties = schema["properties"]
        out = {}
        for key in sorted(properties):
            if key in value:
                out[key] = _check(properties[key], value[key], _join(path, key), fields)
            else:
                _flag_missing(schema, key, path, fields)
        _flag_extra_keys(properties, value, path, fields)
        return out
    return value


def _is_index(key: str) -> bool:
    # An index has 10 digits or fewer. int() raises for a text of more than 4300 digits.
    if len(key) > 10 or not (key.isascii() and key.isdigit()):
        return False
    return str(int(key)) == key and int(key) < 2**32 - 1


def _js_order(fields: dict[str, list[str]]) -> dict[str, list[str]]:
    """The keys in the order of a JavaScript object: the array index keys first, as numbers."""
    first = sorted((key for key in fields if _is_index(key)), key=int)
    return {key: fields[key] for key in [*first, *(key for key in fields if not _is_index(key))]}


def check_args(
    schema: Mapping[str, Any], args: dict[str, Any]
) -> tuple[dict[str, Any] | None, dict[str, list[str]]]:
    """Checks the args of a call against the args schema. It returns the args with only the
    declared keys and no messages, or None and the messages for each bad field (422).
    """
    fields: dict[str, list[str]] = {}
    value = _check(schema, args, "", fields)
    return (None, _js_order(fields)) if fields else (value, {})


_MISSING = object()


def _read_attribute(value: Any, name: str) -> Any:
    """The item `name` of a mapping, or the attribute `name` of another object."""
    if isinstance(value, Mapping):
        return value.get(name, _MISSING)
    return getattr(value, name, _MISSING)


def _declared_item(
    schema: Mapping[str, Any], key: str, child: Mapping[str, Any], value: Any, name: str
) -> Any:
    """The item of a declared key that `_walk` copies, or `_MISSING` for a key that it skips."""
    item = _read_attribute(value, name)
    if item is _MISSING:
        return _MISSING
    # Python has no `undefined`: None for an optional key that cannot be null is no key,
    # for example a Pydantic field `count: int = None` that the call did not send.
    if item is None and key not in schema.get("required", ()) and not _nullable(child):
        return _MISSING
    return item


def _walk(
    schema: Mapping[str, Any], value: Any, read: Callable[[str], str], write: Callable[[str], str]
) -> Any:
    """Copies a value and gives each declared key of each object a new name. A key that the
    schema does not declare is not copied. An object that is not a mapping, such as a Pydantic
    model or an ORM model, gives its attributes. A value that does not have the form of the
    schema is copied as it is.
    """
    if isinstance(value, (list, tuple)):
        if "items" not in schema:
            return value
        return [_walk(schema["items"], item, read, write) for item in value]
    if value is None or isinstance(value, (str, int, float)) or "properties" not in schema:
        return value
    # The recursion is direct: a helper between would use more stack frames for each level.
    out = {}
    for key, child in schema["properties"].items():
        item = _declared_item(schema, key, child, value, read(key))
        if item is not _MISSING:
            out[write(key)] = _walk(child, item, read, write)
    return out


def _nullable(schema: Mapping[str, Any]) -> bool:
    kind = schema.get("type")
    return kind == "null" or (isinstance(kind, list) and "null" in kind)


def rename_keys(schema: Mapping[str, Any], value: Any) -> Any:
    """The checked args with the key names of Python: `post-id` is `post_id`."""
    return _walk(schema, value, lambda key: key, kebab_to_snake)


def shape_result(schema: Mapping[str, Any], value: Any) -> Any:
    """The value that a function returned, as the wire sends it: the keys in kebab case, and
    only the keys that the result schema declares. It raises a `ResultError` when the value
    does not match the schema (the adapter answers 500).
    """
    fields: dict[str, list[str]] = {}
    shaped = _check(schema, _walk(schema, value, kebab_to_snake, lambda key: key), "", fields)
    if fields:
        raise ResultError(f"the value does not match the result schema: {', '.join(fields)}")
    return shaped
