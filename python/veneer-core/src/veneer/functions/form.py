"""The form post of a server form, with no Pydantic: the form body, the args of the fields, the
return path and the `veneer-form` cookie. Each function is a port of the same function in the
form part of `packages/ssr/src/functions.ts`. The fixture
`packages/ssr/tests/fixtures/form-calls.json` is the reference.

A server form posts `application/x-www-form-urlencoded` to the endpoint of the function. The
host makes the args from the fields (`form_args`), and then does the schema check. On a 422 or a
500 with no `Veneer-Function: 1`, it answers 303 to `return_path()` with the `veneer-form` cookie
(`form_cookie`). The next page render reads the cookie (`read_form_cookie`).
"""

from __future__ import annotations

import base64
import binascii
import json
import re
from collections.abc import Callable, Mapping
from typing import Any
from urllib.parse import unquote_to_bytes

from .wire import _type_of, is_function_name, js_number, to_json

#: The content type of a form post. A parameter, such as `charset=UTF-8`, is permitted.
FORM_CONTENT_TYPE = "application/x-www-form-urlencoded"
#: The name of the cookie of a failed form post on HTTP.
FORM_COOKIE = "veneer-form"
#: The name of the cookie on HTTPS. A `__Host-` cookie is `Secure`, has `Path=/` and no `Domain`,
#: so a subdomain cannot set it.
FORM_COOKIE_HTTPS = f"__Host-{FORM_COOKIE}"
#: The Set-Cookie value that deletes the `veneer-form` cookie on HTTP.
FORM_COOKIE_DELETE = f"{FORM_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly"
#: The Set-Cookie value that deletes the `__Host-veneer-form` cookie on HTTPS.
FORM_COOKIE_DELETE_HTTPS = (
    f"{FORM_COOKIE_HTTPS}=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly; Secure"
)
#: The most bytes of the JSON of the cookie with the values. Above it, the values are left out.
MAX_FORM_COOKIE_JSON_BYTES = 3000

#: The fields of a form, in their order: `(name, text)`.
FormFields = list[tuple[str, str]]
#: The form state (`FormState` of `@veneer-ts/ssr`): `{"name", "error", "values"?}`.
FormState = dict[str, Any]


class FormError(ValueError):
    """A form body or a form state that does not keep the contract."""


def media_type(content_type: str | None) -> str:
    """The media type of a Content-Type header, in lower case and with no parameters."""
    return (content_type or "").split(";")[0].strip().lower()


def is_form(content_type: str | None) -> bool:
    """True for the content type of a form post."""
    return media_type(content_type) == FORM_CONTENT_TYPE


_BAD_ESCAPE = re.compile(r"%(?![0-9A-Fa-f]{2})")


def _decode(raw: str) -> str:
    # The steps of decodeURIComponent: a `%` must start an escape, and the bytes must be UTF-8.
    text = raw.replace("+", " ")
    if _BAD_ESCAPE.search(text):
        raise FormError("a % is not an escape")
    return unquote_to_bytes(text).decode("utf-8")


def parse_form_body(body: bytes) -> FormFields:
    """Reads a form body: UTF-8, then the steps of https://url.spec.whatwg.org/#urlencoded-parsing
    (split at `&`, skip an empty part, split at the first `=`, `+` is a space, then the percent
    escapes). It keeps the order of the fields. It raises a `FormError` (400) on bad UTF-8, also
    after the escapes, and on a `%` that is not an escape (WHATWG keeps it as text).
    """
    try:
        # utf-8-sig: TextDecoder of the reference host removes a byte order mark too.
        text = body.decode("utf-8-sig")
        fields = []
        for part in text.split("&"):
            if part:
                name, _, value = part.partition("=")
                fields.append((_decode(name), _decode(value)))
        return fields
    except UnicodeDecodeError as error:
        raise FormError("the body is not a form in UTF-8") from error


def _dropped(name: str, csrf_field: str | None) -> bool:
    """True for a field that the host drops: a `_veneer_` field or the CSRF field of the host."""
    return name.startswith("_veneer_") or name == csrf_field


def _field_schema(
    schema: Mapping[str, Any], name: str
) -> tuple[list[str], Mapping[str, Any], bool] | None:
    """The keys, the schema and the optional flag of a field name: a kebab key path with a dot
    for each nested object (`author.name`). None for a name that is not a declared path.
    """
    keys = name.split(".")
    node = schema
    optional = False
    for key in keys:
        if "properties" not in node or key not in node["properties"]:
            return None
        optional = key not in node["required"]
        node = node["properties"][key]
    return keys, node, optional


_INTEGER = re.compile(r"-?(0|[1-9][0-9]*)")
#: The most characters of an integer text that converts, as in the reference. A longer text stays
#: text (`int()` of Python raises above 4300 digits).
_MAX_INTEGER_TEXT = 17
_NUMBER = re.compile(r"-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?")


def _enum_value(values: list[Any], text: str) -> Any:
    """The number of an enum that has the text `text` in the JSON form, else the text."""
    numbers = (
        item for item in values if isinstance(item, (int, float)) and not isinstance(item, bool)
    )
    return next((item for item in numbers if js_number(item) == text), text)


def _integer_from_text(text: str) -> Any:
    convert = len(text) <= _MAX_INTEGER_TEXT and _INTEGER.fullmatch(text)
    return int(text) if convert else text


def _number_from_text(text: str) -> Any:
    return float(text) if _NUMBER.fullmatch(text) else text


def _boolean_from_text(text: str) -> Any:
    if text in ("true", "on"):
        return True
    return False if text == "false" else text


_FROM_TEXT: dict[str, Callable[[str], Any]] = {
    "integer": _integer_from_text,
    "number": _number_from_text,
    "boolean": _boolean_from_text,
}


def _from_text(schema: Mapping[str, Any], text: str) -> Any:
    """The value of the text of one field for its schema. A text that does not convert stays
    text, so the schema check refuses it.
    """
    if "enum" in schema:
        return _enum_value(schema["enum"], text)
    name, nullable = _type_of(schema)
    if text == "" and (nullable or name == "null"):
        return None
    convert = _FROM_TEXT.get(name)
    return convert(text) if convert else text


def _unchecked_boxes(schema: Mapping[str, Any], value: Any) -> None:
    """Gives `False` to each boolean key that is not there, in each object of the form."""
    if "properties" not in schema or not isinstance(value, dict):
        return
    for key, child in schema["properties"].items():
        if key not in value:
            kind = _type_of(child)
            if kind is not None and kind[0] == "boolean":
                value[key] = False
        else:
            _unchecked_boxes(child, value[key])


def _parent_of(args: dict[str, Any], keys: list[str]) -> dict[str, Any] | None:
    """The object of the last key of a declared path, made when it is not there."""
    target = args
    for key in keys[:-1]:
        # `??=` of the reference: null is missing too.
        if target.get(key) is None:
            target[key] = {}
        target = target[key]
        if not isinstance(target, dict):
            return None
    return target


def _declared_target(
    schema: Mapping[str, Any], args: dict[str, Any], name: str
) -> tuple[list[str], Mapping[str, Any], bool, dict[str, Any]] | None:
    """The keys, the leaf schema, the optional flag and the object of a declared field name. None
    for an unknown name, a path through a text (`author=x&author.name=y`), or a key that an
    earlier field set.
    """
    found = _field_schema(schema, name)
    if found is None:
        return None
    keys, leaf, optional = found
    target = _parent_of(args, keys)
    if target is None or keys[-1] in target:
        return None
    return keys, leaf, optional, target


def _set_field(
    schema: Mapping[str, Any], args: dict[str, Any], name: str, all_texts: list[str]
) -> None:
    declared = _declared_target(schema, args, name)
    text = all_texts[-1]
    if declared is None:
        args[name] = text
        return
    keys, leaf, optional, target = declared
    if "items" in leaf:
        target[keys[-1]] = [_from_text(leaf["items"], item) for item in all_texts]
        return
    value = _from_text(leaf, text)
    # An empty text of an optional key gives no key.
    if text != "" or value is None or not optional:
        target[keys[-1]] = value


def form_args(
    schema: Mapping[str, Any], fields: FormFields, csrf_field: str | None = None
) -> dict[str, Any]:
    """The args of a form post, for the schema check (`check_args`). It drops the `_veneer_`
    fields and the CSRF field of the host (`csrf_field`). For each other field:

    - A name is a kebab key path (`post-id`, `author.name`). An unknown name is a key of the
      args with its full name and its last text, so the check says "is not allowed".
    - A list of the schema gets each text of its repeated fields, in order. Each other key gets
      the last text of its field.
    - `integer` and `number`: the number of a text in the JSON form, else the text. `boolean`:
      `true` or `on` is true, `false` is false. An integer value of an enum: the integer.
    - An empty text of a nullable type is None. An empty text of an optional key gives no key.
    - A boolean key that is not in the form is False (an unchecked box), in each object that
      the form has.
    """
    texts: dict[str, list[str]] = {}
    for name, text in fields:
        if not _dropped(name, csrf_field):
            texts.setdefault(name, []).append(text)
    args: dict[str, Any] = {}
    for name, all_texts in texts.items():
        _set_field(schema, args, name, all_texts)
    _unchecked_boxes(schema, args)
    return args


_PASSWORD = re.compile(r"(^|-)password(-|$)")


def _is_password(name: str) -> bool:
    """True for a field whose name, at its last dot-separated part, is a password name."""
    return _PASSWORD.search(name.rsplit(".", 1)[-1]) is not None


def form_values(
    schema: Mapping[str, Any], fields: FormFields, csrf_field: str | None = None
) -> dict[str, str | list[str]]:
    """The texts of a form post for the `values` of the cookie, by field name: a list of texts
    for a list of the schema, else the last text. It drops the `_veneer_` fields, the CSRF field
    and each password field (`password`, `current-password`, `user.password`; not `passwords`).
    """
    values: dict[str, str | list[str]] = {}
    for name, text in fields:
        if _dropped(name, csrf_field) or _is_password(name):
            continue
        found = _field_schema(schema, name)
        if found is not None and "items" in found[1]:
            values.setdefault(name, []).append(text)
        else:
            values[name] = text
    return values


#: A path on this site in printable ASCII: one `/`, not `//` or `/\`.
_RETURN_PATH = re.compile(r"/(?![/\\])[\x21-\x7e]*")


def return_path(text: str | None) -> str:
    """The URL of the 303 of a form post, from the `_veneer_return` field: a path on this site,
    in printable ASCII (`/` then not `/` or `\\`, no space, no control character), else `/`.
    """
    return text if text is not None and _RETURN_PATH.fullmatch(text) else "/"


def last_text(fields: FormFields, name: str) -> str | None:
    """The last text of the field `name`, or None."""
    return next((text for field, text in reversed(fields) if field == name), None)


_KINDS = ("invalid", "forbidden", "not-found", "failed")


def _is_texts(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def _is_messages(fields: Any) -> bool:
    return isinstance(fields, dict) and all(_is_texts(item) for item in fields.values())


def _check_state_error(error: Any) -> None:
    if not isinstance(error, dict) or error.get("kind") not in _KINDS:
        raise FormError(f"error must have a kind: {', '.join(_KINDS)}")
    unknown = [key for key in error if key not in ("kind", "fields")]
    if unknown:
        raise FormError(f'an error has no key "{unknown[0]}"')
    if "fields" in error and not (error["kind"] == "invalid" and _is_messages(error["fields"])):
        raise FormError("error.fields must be lists of texts, for the kind invalid only")


def _check_state_values(value: dict[str, Any]) -> None:
    values = value.get("values")
    if "values" in value and (
        not isinstance(values, dict)
        or not all(isinstance(item, str) or _is_texts(item) for item in values.values())
    ):
        raise FormError("values must be texts or lists of texts")


def parse_form_state(value: Any) -> FormState:
    """Reads a form state: an object with only `name` (kebab case), `error` (`kind` of the
    contract, and `fields` for `invalid` only: lists of texts) and the optional `values` (texts,
    or lists of texts). It raises a `FormError` otherwise.
    """
    if not isinstance(value, dict):
        raise FormError("a form state must be an object")
    for key in value:
        if key not in ("name", "error", "values"):
            raise FormError(f'a form state has no key "{key}"')
    if not is_function_name(value.get("name")):
        raise FormError("name must be in kebab case")
    error = value.get("error")
    _check_state_error(error)
    _check_state_values(value)
    state: FormState = {"name": value["name"], "error": _error(error)}
    if "values" in value:
        state["values"] = value["values"]
    return state


def _error(error: Mapping[str, Any]) -> dict[str, Any]:
    """The error with the keys in the order of the contract: `kind`, then `fields`."""
    fields = error.get("fields")
    return {"kind": error["kind"]} if fields is None else {"kind": error["kind"], "fields": fields}


def form_cookie(state: Mapping[str, Any], *, secure: bool) -> str:
    """The Set-Cookie value of a failed form post: the JSON of the state (keys in the order
    `name`, `error`, `values`, as `JSON.stringify` writes them) in base64url with no padding,
    `Path=/; Max-Age=60; SameSite=Lax; HttpOnly`. On HTTPS, the name is `__Host-veneer-form` and
    the cookie has `Secure`. When the JSON has more than 3000 UTF-8 bytes, it leaves out `values`.
    """
    short = {"name": state["name"], "error": _error(state["error"])}
    values = state.get("values")
    full = short if values is None else {**short, "values": values}
    data = to_json(full).encode("utf-8")
    if len(data) > MAX_FORM_COOKIE_JSON_BYTES:
        data = to_json(short).encode("utf-8")
    value = base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")
    if secure:
        return f"{FORM_COOKIE_HTTPS}={value}; Path=/; Max-Age=60; SameSite=Lax; HttpOnly; Secure"
    return f"{FORM_COOKIE}={value}; Path=/; Max-Age=60; SameSite=Lax; HttpOnly"


def form_cookie_delete(*, secure: bool) -> str:
    """The Set-Cookie value that deletes the form cookie of the scheme of the request."""
    return FORM_COOKIE_DELETE_HTTPS if secure else FORM_COOKIE_DELETE


_BASE64URL = re.compile(r"[A-Za-z0-9_-]+")


def _refuse_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def _cookie_value(header: str | None, secure: bool) -> str | None:
    """The value of the first form cookie of the scheme in a Cookie header, or None."""
    wanted = FORM_COOKIE_HTTPS if secure else FORM_COOKIE
    for part in (header or "").split(";"):
        name, equals, value = part.partition("=")
        if equals and name.strip() == wanted:
            return value.strip()
    return None


def has_form_cookie(header: str | None, *, secure: bool) -> bool:
    """True when a Cookie header has the form cookie of the scheme, also with a bad value."""
    return _cookie_value(header, secure) is not None


def read_form_cookie(header: str | None, *, secure: bool) -> FormState | None:
    """The form state of the first form cookie of a Cookie header, or None when there is none or
    its value is bad. On HTTPS (`secure`) it reads only `__Host-veneer-form`, else only
    `veneer-form`. The cookie comes from the client, so it checks the value as
    strictly as `parseRenderRequest`: base64url with no padding, UTF-8, JSON,
    `parse_form_state()`. Give it the raw header: a parsed cookie jar keeps the last cookie of a
    name.
    """
    value = _cookie_value(header, secure)
    if value is None or not _BASE64URL.fullmatch(value) or len(value) % 4 == 1:
        return None
    try:
        data = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
        text = data.decode("utf-8-sig")
        return parse_form_state(json.loads(text, parse_constant=_refuse_constant))
    except (binascii.Error, ValueError, RecursionError):
        return None
