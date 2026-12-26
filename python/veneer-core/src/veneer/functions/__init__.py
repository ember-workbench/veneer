"""Server functions: a Python function that an Ember component calls with a typed import.

```python
from pydantic import BaseModel, Field
from veneer.functions import Functions

class NewComment(BaseModel):
    post_id: int = Field(ge=1)
    body: str = Field(min_length=1, max_length=2000)

functions = Functions()

@functions.function
def create_comment(environ, args: NewComment) -> CommentOut:
    functions.refresh(environ)
    return CommentOut(...)
```

`veneer.wsgi.functions()` and `veneer.asgi.functions()` serve `POST /_veneer/fn/<name>`, and
`python -m veneer.functions <module>[:attr] --out <file>` writes the manifest. Pydantic makes
only the JSON Schema of the manifest: the Veneer check (`wire.check_args`) checks the args, then
the args become the Pydantic model. Install `veneer-core[functions]` (Pydantic).
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import os
import typing
from collections.abc import Callable, Iterable, Mapping, MutableMapping
from dataclasses import dataclass
from typing import Any

from ..errors import Unavailable
from ..state import Encoder, to_json
from .form import (
    FormError,
    FormFields,
    form_args,
    form_cookie,
    form_values,
    last_text,
    parse_form_body,
    return_path,
)
from .manifest import ManifestError, read_js_manifest
from .schema import SchemaError, json_schema
from .wire import (
    MAX_BODY_BYTES,
    PREFIX,
    CallError,
    answer_json,
    check_args,
    is_function_name,
    parse_body,
    pretty_json,
    rename_keys,
    shape_result,
    snake_to_kebab,
)

__all__ = [
    "HEADERS",
    "MAX_BODY_BYTES",
    "PREFIX",
    "Answer",
    "Entry",
    "Functions",
    "ManifestError",
    "SchemaError",
]

#: The logger of the functions that fail.
logger = logging.getLogger("veneer")

#: The headers of each answer.
HEADERS = (("content-type", "application/json"), ("cache-control", "no-store"))
#: The key of a WSGI environ or an ASGI scope that `Functions.refresh()` sets.
REFRESH_KEY = "veneer.refresh"


@dataclass(frozen=True)
class Answer:
    """The status, the body bytes and the headers of an answer of the endpoint."""

    status: int
    body: bytes
    headers: tuple[tuple[str, str], ...] = HEADERS


def _refusal(status: int, kind: str) -> Answer:
    return Answer(status, answer_json({"ok": False, "error": {"kind": kind}}))


FORBIDDEN = _refusal(403, "forbidden")
NOT_FOUND = _refusal(404, "not-found")
UNSUPPORTED = _refusal(415, "invalid")
TOO_LARGE = _refusal(413, "invalid")
BAD_BODY = _refusal(400, "invalid")
FAILED = _refusal(500, "failed")


@dataclass(frozen=True)
class Entry:
    """One declared function: its wire name, the Python function, and its schemas. A function
    of the JS manifest has the runtime `"js"`, no `fn` and no `model`: the sidecar runs it.
    """

    name: str
    fn: Callable[..., Any] | None
    #: The Pydantic type of the `args` parameter, or None for a function with no args.
    model: Any
    args: dict[str, Any]
    result: dict[str, Any]
    runtime: str = "host"

    @property
    def is_async(self) -> bool:
        return inspect.iscoroutinefunction(self.fn)

    def manifest(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "runtime": self.runtime,
            "args": self.args,
            "result": self.result,
        }


def _canonical(value: Any, key: str = "") -> Any:
    if isinstance(value, list):
        return sorted(value) if key == "required" else [_canonical(item) for item in value]
    if isinstance(value, dict):
        return {name: _canonical(value[name], name) for name in sorted(value)}
    return value


def _declared_args(name: str, hints: dict[str, Any], params: Any) -> tuple[Any, dict[str, Any]]:
    """The model of the `args` parameter (or None) and the args schema of a function."""
    model = hints.get("args") if "args" in params else None
    if "args" in params and model is None:
        raise SchemaError(f"{name}.args: the args parameter must have a Pydantic model")
    args = json_schema(model, f"{name}.args") if model is not None else _no_args()
    if args.get("type") != "object":
        raise SchemaError(f"{name}.args: args must be a model that cannot be None")
    return model, args


class Functions:
    """A registry of server functions. `@functions.function` declares one function.

    `js_manifest` is the path of the JS manifest (`veneer manifest <module> --runtime js`): the
    functions that the render sidecar runs. See `load_js_manifest()`.
    """

    def __init__(self, *, js_manifest: str | os.PathLike[str] | None = None) -> None:
        self.entries: dict[str, Entry] = {}
        if js_manifest is not None:
            self.load_js_manifest(js_manifest)

    def load_js_manifest(self, path: str | os.PathLike[str]) -> None:
        """Adds the functions of the JS manifest at `path`. A call of one of them goes to the
        sidecar (`POST /function`) after the checks of the host, and the manifest of the
        registry has them. A bad file is a `ManifestError`, and a name that the registry has
        already is a `ValueError`: the host stops at boot.
        """
        entries = read_js_manifest(path)
        for item in entries:
            if item["name"] in self.entries:
                raise ValueError(f"two server functions have the name {item['name']}")
        for item in entries:
            self.entries[item["name"]] = Entry(
                item["name"], None, None, item["args"], item["result"], "js"
            )

    def function(self, fn: Callable[..., Any]) -> Callable[..., Any]:
        """Declares `fn` as a server function, and returns it as it is.

        The wire name is the name of `fn` in kebab case. The `args` parameter has a Pydantic
        model (or no `args` parameter: the function has no args). The return annotation gives
        the result schema: a model, `None`, or a type such as `int`. A type that the schema
        subset cannot give is an error (`SchemaError`) here, not on a call.
        """
        name = snake_to_kebab(fn.__name__)
        if name in self.entries:
            raise ValueError(f"two server functions have the name {name}")
        hints = typing.get_type_hints(fn, include_extras=True)
        params = inspect.signature(fn).parameters
        if "return" not in hints:
            raise SchemaError(f"{name}: the function must have a return annotation")
        model, args = _declared_args(name, hints, params)
        result = json_schema(hints["return"], f"{name}.result", mode="serialization")
        self.entries[name] = Entry(name, fn, model, args, result)
        return fn

    def refresh(self, target: Any) -> None:
        """Asks the client to get the props of the page again after the call. `target` is the
        WSGI environ, the ASGI scope or the request that the function got.
        """
        if isinstance(target, MutableMapping):
            target[REFRESH_KEY] = True
        else:
            target.veneer_refresh = True

    def manifest(self) -> dict[str, Any]:
        """The manifest: the args and the result schema of each function."""
        functions = [self.entries[name].manifest() for name in sorted(self.entries)]
        return {"version": 1, "functions": functions}

    def manifest_json(self) -> str:
        """The bytes of the manifest file, as `manifestJson` of `@veneer-ts/ssr` writes them."""
        return pretty_json(_canonical(self.manifest())) + "\n"


def _no_args() -> dict[str, Any]:
    return {"type": "object", "properties": {}, "required": [], "additionalProperties": False}


# ---------- the steps of a call, in the order of the contract ----------


def origin_allowed(origin: str | None, site: str, allowed_origins: Iterable[str] = ()) -> bool:
    """True when the Origin is the site (scheme and host) or a configured origin. A host that
    checks the Origin refuses a call with no Origin.
    """
    return origin is not None and (origin == site or origin in allowed_origins)


def origin_host_check(
    headers: Mapping[str, str], site: str, allowed_origins: Iterable[str] = ()
) -> bool:
    """The checks of a host with no CSRF token: the Origin, then `Veneer-Function: 1`."""
    return (
        origin_allowed(headers.get("origin"), site, allowed_origins)
        and headers.get("veneer-function") == "1"
    )


def lookup(functions: Functions, name: str, content_type: str | None) -> Entry | Answer:
    """The declared function of a name (404), then the content type (415)."""
    entry = functions.entries.get(name) if is_function_name(name) else None
    if entry is None:
        return NOT_FOUND
    if (content_type or "").split(";")[0].strip().lower() != "application/json":
        return UNSUPPORTED
    return entry


def read_args(entry: Entry, body: bytes | None) -> Any:
    """The args of a call, as the function gets them (a Pydantic model, or None for a function
    with no args; the checked dict for a JS function), or the `Answer` of a refusal. `body` is
    None when the body is larger than `MAX_BODY_BYTES` (413).
    """
    if body is None:
        return TOO_LARGE
    try:
        return _checked(entry, parse_body(body))
    except CallError:
        return BAD_BODY


def _invalid(fields: dict[str, list[str]]) -> Answer:
    return Answer(422, answer_json({"ok": False, "error": {"kind": "invalid", "fields": fields}}))


def _checked(entry: Entry, raw: dict[str, Any]) -> Any:
    """The schema check of the args, then the args as the function gets them, or a 422."""
    value, fields = check_args(entry.args, raw)
    if fields:
        return _invalid(fields)
    if entry.runtime == "js":
        # The sidecar gets the checked args, with the keys of the wire (kebab case).
        return value
    args = rename_keys(entry.args, value)
    if entry.model is None:
        return None
    return _validated(entry, args)


def _validated(entry: Entry, args: Any) -> Any:
    """The model of the args, or a 422 when a validator of the model refuses them."""
    from pydantic import TypeAdapter, ValidationError

    try:
        return TypeAdapter(entry.model).validate_python(args)
    except ValidationError as error:
        # The Veneer check passed, so a validator of the model refused the args.
        return _invalid(
            {
                ".".join(str(part).replace("_", "-") for part in item["loc"]): [item["msg"]]
                for item in error.errors()
            }
        )
    except Exception:
        # A validator raised an error that Pydantic does not convert, such as a RuntimeError.
        logger.exception("a validator of the server function %s failed", entry.name)
        return FAILED


# ---------- a form post: the same endpoint, with a form body ----------


def form_fields(body: bytes | None) -> FormFields | Answer:
    """The fields of a form body, or the `Answer` of a refusal: 413 when `body` is None (larger
    than `MAX_BODY_BYTES`), 400 for a body that is not a form in UTF-8.
    """
    if body is None:
        return TOO_LARGE
    try:
        return parse_form_body(body)
    except FormError:
        return BAD_BODY


def form_entry(functions: Functions, name: str) -> Entry | Answer:
    """The declared function of a name, or 404. A form post has no content type check here."""
    entry = functions.entries.get(name) if is_function_name(name) else None
    return NOT_FOUND if entry is None else entry


def read_form_args(entry: Entry, fields: FormFields, csrf_field: str | None = None) -> Any:
    """The args of a form post (`form.form_args`, then the schema check), as `read_args()` gives
    them, or the `Answer` of a 422. `csrf_field` is the CSRF field of the host, or None.
    """
    return _checked(entry, form_args(entry.args, fields, csrf_field))


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def form_answer(
    entry: Entry,
    fields: FormFields,
    answer: Answer,
    *,
    js: bool,
    secure: bool,
    csrf_field: str | None = None,
) -> Answer:
    """The answer of a form post, from the JSON answer of the args or the run. With
    `Veneer-Function: 1` (`js`), the JSON answer as it is. Else 303 to the return path of the
    `_veneer_return` field: with no cookie for a 200, and with the `veneer-form` cookie for a 422
    or a 500 (`Secure` when `secure`). Each other status stays JSON.
    """
    if js or answer.status not in (200, 422, 500):
        return answer
    headers = [
        ("location", return_path(last_text(fields, "_veneer_return"))),
        ("cache-control", "no-store"),
        ("content-type", "text/plain; charset=utf-8"),
    ]
    if answer.status != 200:
        error = json.loads(answer.body)["error"] if answer.status == 422 else {"kind": "failed"}
        state = {
            "name": entry.name,
            "error": error,
            "values": form_values(entry.args, fields, csrf_field),
        }
        headers.append(("set-cookie", form_cookie(state, secure=secure)))
    return Answer(303, b"", tuple(headers))


def finish(entry: Entry, value: Any, refresh: bool) -> Answer:
    """The answer of a function that returned `value`. A value that does not match the result
    schema, or an exception when the value is read or written (for example a property that
    raises), gives 500 and a log line, with no detail in the answer.
    """
    try:
        shaped = shape_result(entry.result, value)
        return Answer(200, answer_json({"ok": True, "value": shaped, "refresh": refresh}))
    except ValueError:
        logger.exception("the server function %s returned a value of the wrong form", entry.name)
    except Exception:
        logger.exception("the result of the server function %s failed", entry.name)
    return FAILED


def _arguments(entry: Entry, target: Any, args: Any) -> tuple[Any, ...]:
    return (target,) if entry.model is None else (target, args)


def _take_refresh(target: Any) -> bool:
    if isinstance(target, MutableMapping):
        return bool(target.pop(REFRESH_KEY, False))
    return bool(getattr(target, "veneer_refresh", False))


def run(entry: Entry, target: Any, args: Any) -> Answer:
    """Runs a function in a sync host (WSGI, Django). An async function runs in a new event
    loop. An exception gives 500 and a log line, with no detail in the answer.
    """
    try:
        value = entry.fn(*_arguments(entry, target, args))
        if inspect.iscoroutine(value):
            value = asyncio.run(value)
    except Exception:
        logger.exception("the server function %s failed", entry.name)
        return FAILED
    return finish(entry, value, _take_refresh(target))


async def run_async(entry: Entry, target: Any, args: Any) -> Answer:
    """Runs a function in an async host (ASGI). A sync function runs in a thread."""
    try:
        if entry.is_async:
            value = await entry.fn(*_arguments(entry, target, args))
        else:
            value = await asyncio.to_thread(entry.fn, *_arguments(entry, target, args))
    except Exception:
        logger.exception("the server function %s failed", entry.name)
        return FAILED
    return finish(entry, value, _take_refresh(target))


def read_limited(read: Callable[[int], bytes], limit: int = MAX_BODY_BYTES) -> bytes | None:
    """Reads a body with `read(size)` until the end, or None when it has more than `limit`
    bytes. It stops at `limit + 1` bytes, so a large body is not read into memory.
    """
    chunks: list[bytes] = []
    size = 0
    while True:
        chunk = read(min(65_536, limit + 1 - size))
        if not chunk:
            return b"".join(chunks)
        size += len(chunk)
        if size > limit:
            return None
        chunks.append(chunk)


# ---------- a call of a JS function: the forward to the sidecar ----------

#: A callback of the app that gives the context of a JS function: a JSON object.
Context = Callable[[Any], Any]


def _is_strings(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def _is_ok_answer(value: dict[str, Any]) -> bool:
    return (
        sorted(value) == ["ok", "refresh", "value"]
        and value["ok"] is True
        and isinstance(value["refresh"], bool)
    )


# Compared with `==`, not looked up in a dict: a status that is not hashable gives False.
_ERROR_KINDS = ((404, "not-found"), (500, "failed"))


def _is_error_answer(status: int, value: dict[str, Any]) -> bool:
    error = value.get("error")
    if sorted(value) != ["error", "ok"] or value["ok"] is not False or not isinstance(error, dict):
        return False
    kind = next((kind for code, kind in _ERROR_KINDS if status == code), None)
    if kind is None:
        return status == 422 and _is_invalid_error(error)
    return sorted(error) == ["kind"] and error["kind"] == kind


def _is_invalid_error(error: dict[str, Any]) -> bool:
    return (
        sorted(error) == ["fields", "kind"]
        and error["kind"] == "invalid"
        and isinstance(error["fields"], dict)
        and all(_is_strings(item) for item in error["fields"].values())
    )


def is_contract_answer(status: int, body: bytes) -> bool:
    """True when `body` is the body of the contract for `status` (200, 404, 422 or 500), as
    `isContractAnswer` of the reference forwarder of `@veneer-ts/ssr` checks it.
    """
    try:
        value = json.loads(body.decode("utf-8"), parse_constant=_refuse_constant)
    except (ValueError, RecursionError):
        return False
    if not isinstance(value, dict):
        return False
    return _is_ok_answer(value) if status == 200 else _is_error_answer(status, value)


def _refuse_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def function_body(entry: Entry, args: Any, context: Any, encoder: Encoder = None) -> bytes:
    """The body of `POST /function` of the sidecar: `{"name", "args", "context"}`. It raises a
    `TypeError` or a `ValueError` for a context that is not a JSON object.
    """
    if not isinstance(context, Mapping):
        raise TypeError(f"the context must be a JSON object, not {type(context).__name__}")
    payload = {"name": entry.name, "args": args, "context": dict(context)}
    return to_json(payload, encoder).encode("utf-8")


def _context_failed(entry: Entry, error: Exception) -> Answer:
    logger.error("the context of the server function %s failed: %r", entry.name, error)
    return FAILED


def relay(entry: Entry, sent: tuple[int, bytes] | Unavailable) -> Answer:
    """The answer of the host for the answer of the sidecar: its status and its bytes when they
    are the contract. Each other answer, and no answer, gives 500 and one log line. The log
    line never has the token: the message of `Unavailable` has only the URL and the cause.
    """
    if isinstance(sent, Unavailable):
        logger.error("the sidecar call of the server function %s failed: %s", entry.name, sent)
        return FAILED
    status, body = sent
    if is_contract_answer(status, body):
        return Answer(status, body)
    logger.error("the sidecar answered %s for the server function %s", status, entry.name)
    return FAILED


def forward(client: Any, entry: Entry, args: Any, context: Context | None, target: Any) -> Answer:
    """Sends a call of a JS function to the sidecar with the sync client (`veneer.Client`), in
    a sync host (WSGI, Django). `context(target)` gives the context; None gives `{}`.
    """
    try:
        value = {} if context is None else context(target)
        body = function_body(entry, args, value, client.encoder)
    except Exception as error:
        return _context_failed(entry, error)
    try:
        return relay(entry, client.function(body))
    except Unavailable as error:
        return relay(entry, error)


async def forward_async(
    client: Any, entry: Entry, args: Any, context: Context | None, target: Any
) -> Answer:
    """The async form of `forward()`, with `veneer.aio.AsyncClient`. The context callback can
    be sync or async.
    """
    try:
        value = {} if context is None else context(target)
        if inspect.isawaitable(value):
            value = await value
        body = function_body(entry, args, value, client.encoder)
    except Exception as error:
        return _context_failed(entry, error)
    try:
        return relay(entry, await client.function(body))
    except Unavailable as error:
        return relay(entry, error)
