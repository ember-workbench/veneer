"""Server functions: the shared fixtures of @veneer-ts/ssr on `veneer.wsgi.functions()` and
`veneer.asgi.functions()`, the manifest, the command and the names.

The fixtures are packages/ssr/tests/fixtures/function-calls.json, function-manifest.json and
function-names.json. Each case of the kind "all" or "origin" must give the same status and the
same body bytes. The env var VENEER_ROOT sets the root of the monorepo.
"""

from __future__ import annotations

import io
import json
import logging
import os
import subprocess
import sys
from pathlib import Path
from typing import Any
from wsgiref.util import setup_testing_defaults
from wsgiref.validate import validator

import httpx
import pytest
from fixture_functions import functions
from pydantic import BaseModel, field_validator

import veneer.asgi
import veneer.wsgi
from veneer.functions import Functions, SchemaError
from veneer.functions.wire import (
    camel_to_kebab,
    check_args,
    js_number,
    kebab_to_camel,
    kebab_to_snake,
    snake_to_kebab,
)

TESTS = Path(__file__).resolve().parent
ROOT = Path(os.environ.get("VENEER_ROOT") or TESTS.parents[2])
FIXTURES = ROOT / "packages" / "ssr" / "tests" / "fixtures"
CALLS = json.loads((FIXTURES / "function-calls.json").read_text(encoding="utf-8"))
MANIFEST = (FIXTURES / "function-manifest.json").read_bytes()
NAMES = json.loads((FIXTURES / "function-names.json").read_text(encoding="utf-8"))
CASES = [case for case in CALLS["cases"] if case["hosts"] in ("all", "origin")]


def body_of(request: dict[str, Any]) -> bytes:
    body = request["body"].encode("utf-8")
    return body.ljust(request.get("padTo", 0), b" ")


def not_found(environ: Any, start_response: Any) -> list[bytes]:
    start_response("404 Not Found", [("content-type", "text/plain")])
    return [b"the app"]


def test_the_fixture_has_cases_of_each_kind():
    assert len(CASES) > 40
    assert {case["hosts"] for case in CASES} == {"all", "origin"}


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_each_case_on_wsgi(case, caplog):
    request = case["request"]
    environ: dict[str, Any] = {}
    setup_testing_defaults(environ)
    body = body_of(request)
    environ.update(
        REQUEST_METHOD=request["method"],
        PATH_INFO=request["path"],
        QUERY_STRING="",
        CONTENT_LENGTH=str(len(body)),
        **{"wsgi.input": io.BytesIO(body)},
    )
    environ.pop("HTTP_HOST", None)
    for name, value in request["headers"].items():
        key = name.upper().replace("-", "_")
        environ[key if key == "CONTENT_TYPE" else f"HTTP_{key}"] = value
    started: dict[str, Any] = {}

    def start_response(status: str, headers: list[tuple[str, str]], exc_info: Any = None) -> Any:
        started.update(status=status, headers=dict(headers))

    app = validator(veneer.wsgi.functions(functions, not_found, allowed_origins=["https://x.test"]))
    chunks = app(environ, start_response)
    answer = b"".join(chunks)
    chunks.close()
    assert int(started["status"].split()[0]) == case["response"]["status"]
    assert answer == case["response"]["body"].encode("utf-8")
    assert started["headers"]["content-type"] == "application/json"
    assert started["headers"]["cache-control"] == "no-store"
    assert b"hunter2" not in answer


@pytest.mark.anyio
@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
async def test_each_case_on_asgi(case):
    request = case["request"]
    transport = httpx.ASGITransport(app=veneer.asgi.functions(functions, not_found))
    async with httpx.AsyncClient(transport=transport, base_url="http://app.test") as client:
        response = await client.request(
            request["method"],
            request["path"],
            content=body_of(request),
            headers=request["headers"],
        )
    assert response.status_code == case["response"]["status"]
    assert response.content == case["response"]["body"].encode("utf-8")
    assert response.headers["content-type"] == "application/json"
    assert response.headers["cache-control"] == "no-store"


def call_wsgi(app: Any, path: str, origin: str, host: str = "app.test") -> tuple[str, bytes]:
    environ: dict[str, Any] = {}
    setup_testing_defaults(environ)
    environ.update(
        REQUEST_METHOD="POST",
        PATH_INFO=path,
        HTTP_HOST=host,
        HTTP_ORIGIN=origin,
        HTTP_VENEER_FUNCTION="1",
        CONTENT_TYPE="application/json",
        CONTENT_LENGTH="11",
        **{"wsgi.input": io.BytesIO(b'{"args":{}}')},
    )
    status: list[str] = []
    body = b"".join(app(environ, lambda s, h, e=None: status.append(s)))
    return status[0], body


def test_a_configured_origin_passes_and_another_path_goes_to_the_app():
    app = veneer.wsgi.functions(functions, not_found, allowed_origins=["https://www.app.test"])
    assert call_wsgi(app, "/_veneer/fn/nothing", "https://www.app.test")[0] == "200 OK"
    assert call_wsgi(app, "/posts", "http://app.test") == ("404 Not Found", b"the app")


def test_an_exception_goes_to_the_log_with_its_message(caplog):
    app = veneer.wsgi.functions(functions, not_found)
    with caplog.at_level(logging.ERROR, logger="veneer"):
        status, body = call_wsgi(app, "/_veneer/fn/fail", "http://app.test")
    assert status.startswith("500")
    assert "the server function fail failed" in caplog.text
    assert "hunter2" in caplog.text


def test_the_manifest_has_the_bytes_of_the_fixture():
    assert functions.manifest_json().encode("utf-8") == MANIFEST


def test_the_command_writes_the_manifest(tmp_path):
    out = tmp_path / "server-functions.json"
    command = [sys.executable, "-m", "veneer.functions", "fixture_functions", "--out", str(out)]
    subprocess.run(command, cwd=TESTS, check=True)
    assert out.read_bytes() == MANIFEST
    shown = subprocess.run(
        [sys.executable, "-m", "veneer.functions", "fixture_functions:functions"],
        cwd=TESTS,
        check=True,
        capture_output=True,
    )
    assert shown.stdout == MANIFEST


def test_the_core_imports_with_no_pydantic():
    code = (
        "import sys; sys.modules['pydantic'] = None; "
        "import veneer, veneer.wsgi, veneer.asgi, veneer.functions"
    )
    subprocess.run([sys.executable, "-c", code], check=True)


@pytest.mark.parametrize("case", NAMES["valid"], ids=lambda case: case["kebab"])
def test_each_valid_name_converts_in_each_direction(case):
    assert kebab_to_snake(case["kebab"]) == case["snake"]
    assert snake_to_kebab(case["snake"]) == case["kebab"]
    assert kebab_to_camel(case["kebab"]) == case["camel"]
    assert camel_to_kebab(case["camel"]) == case["kebab"]


@pytest.mark.parametrize(
    ("convert", "names"),
    [
        (kebab_to_snake, NAMES["invalidKebab"]),
        (kebab_to_camel, NAMES["invalidKebab"]),
        (snake_to_kebab, NAMES["invalidSnake"]),
        (camel_to_kebab, NAMES["invalidCamel"]),
    ],
)
def test_each_invalid_name_is_an_error(convert, names):
    for name in names:
        with pytest.raises(ValueError, match="is not a name in"):
            convert(name)


# The values of `JSON.stringify` in Node 24.
@pytest.mark.parametrize(
    ("number", "text"),
    [
        (2.0, "2"),
        (0.25, "0.25"),
        (-1.5, "-1.5"),
        (1e21, "1e+21"),
        (1.5e21, "1.5e+21"),
        (1e-6, "0.000001"),
        (1.5e-6, "0.0000015"),
        (1e-5, "0.00001"),
        (2.5e-7, "2.5e-7"),
        (1e-7, "1e-7"),
        (123456789012345680000.0, "123456789012345680000"),
        (0.1 + 0.2, "0.30000000000000004"),
        (-0.0, "0"),
        (1e300, "1e+300"),
        (5e-324, "5e-324"),
        (7, "7"),
    ],
)
def test_a_number_has_the_text_of_json_stringify(number, text):
    assert js_number(number) == text


class Free(BaseModel):
    tags: dict[str, int]


class Node(BaseModel):
    child: Node | None = None


class Either(BaseModel):
    value: int | str


@pytest.mark.parametrize(
    ("model", "message"),
    [
        (Free, "an object with free keys"),
        (Node, "refers to itself"),
        (Either, "a union is in the subset only as <type> | None"),
    ],
)
def test_a_model_that_the_subset_cannot_give_is_an_error(model, message):
    registry = Functions()

    def save(target, args):
        return None

    save.__annotations__ = {"args": model, "return": None}
    with pytest.raises(SchemaError, match=message):
        registry.function(save)


def test_two_functions_with_one_name_are_an_error():
    registry = Functions()

    def nothing(target) -> None:
        return None

    registry.function(nothing)
    with pytest.raises(ValueError, match="two server functions have the name nothing"):
        registry.function(nothing)


# ---------- an exception after the schema check ----------


class Picky(BaseModel):
    n: int

    @field_validator("n")
    @classmethod
    def refuse(cls, value: int) -> int:
        raise RuntimeError("secret: the password is hunter2")


class Out(BaseModel):
    id: int


class BrokenOut:
    @property
    def id(self) -> int:
        raise RuntimeError("secret: the password is hunter2")


broken = Functions()


@broken.function
def picky(target, args: Picky) -> None:
    return None


@broken.function
def broken_result(target) -> Out:
    return BrokenOut()


BROKEN = [("/_veneer/fn/picky", b'{"args":{"n":1}}'), ("/_veneer/fn/broken-result", b'{"args":{}}')]
FAILED = b'{"ok":false,"error":{"kind":"failed"}}'


@pytest.mark.parametrize(("path", "body"), BROKEN)
def test_an_exception_after_the_schema_check_gives_500_on_wsgi(path, body, caplog):
    environ: dict[str, Any] = {}
    setup_testing_defaults(environ)
    environ.update(
        REQUEST_METHOD="POST",
        PATH_INFO=path,
        HTTP_HOST="app.test",
        HTTP_ORIGIN="http://app.test",
        HTTP_VENEER_FUNCTION="1",
        CONTENT_TYPE="application/json",
        CONTENT_LENGTH=str(len(body)),
        **{"wsgi.input": io.BytesIO(body)},
    )
    status: list[str] = []
    app = veneer.wsgi.functions(broken, not_found)
    with caplog.at_level(logging.ERROR, logger="veneer"):
        answer = b"".join(app(environ, lambda s, h, e=None: status.append(s)))
    assert (status[0], answer) == ("500 Internal Server Error", FAILED)
    assert "RuntimeError: secret: the password is hunter2" in caplog.text


@pytest.mark.anyio
@pytest.mark.parametrize(("path", "body"), BROKEN)
async def test_an_exception_after_the_schema_check_gives_500_on_asgi(path, body, caplog):
    transport = httpx.ASGITransport(app=veneer.asgi.functions(broken, not_found))
    headers = {"origin": "http://app.test", "veneer-function": "1"}
    headers["content-type"] = "application/json"
    with caplog.at_level(logging.ERROR, logger="veneer"):
        async with httpx.AsyncClient(transport=transport, base_url="http://app.test") as client:
            response = await client.post(path, content=body, headers=headers)
    assert (response.status_code, response.content) == (500, FAILED)
    assert "RuntimeError: secret: the password is hunter2" in caplog.text


NO_ARGS = {"type": "object", "properties": {}, "required": [], "additionalProperties": False}


def test_an_unknown_key_of_many_digits_gets_a_422():
    # int() of Python refuses a text of more than 4300 digits.
    args = {"1" * 5000: 1, "10": 1, "9": 1, "x": 1, "4294967295": 1}
    value, fields = check_args(NO_ARGS, args)
    assert value is None
    # The array index keys of JavaScript come first: 4294967295 is not an index.
    assert list(fields) == ["9", "10", "1" * 5000, "x", "4294967295"]


FORM = {
    "REQUEST_METHOD": "POST",
    "PATH_INFO": "/_veneer/fn/create-comment",
    "HTTP_HOST": "app.test",
    "HTTP_ORIGIN": "http://app.test",
    "CONTENT_TYPE": "application/x-www-form-urlencoded",
}


def test_a_body_that_ends_early_does_not_run_the_function_on_wsgi():
    for length, status in ((21, "303"), (30, "413")):
        environ: dict[str, Any] = {}
        setup_testing_defaults(environ)
        environ.update(FORM, CONTENT_LENGTH=str(length))
        environ["wsgi.input"] = io.BytesIO(b"post-id=1&body=A+text")
        started: list[str] = []
        app = veneer.wsgi.functions(functions, not_found)
        b"".join(app(environ, lambda s, h, e=None, started=started: started.append(s)))
        assert started[0].split()[0] == status


@pytest.mark.anyio
async def test_a_body_that_ends_early_does_not_run_the_function_on_asgi():
    scope = {
        "type": "http",
        "method": "POST",
        "scheme": "http",
        "path": FORM["PATH_INFO"],
        "headers": [
            (b"host", b"app.test"),
            (b"origin", b"http://app.test"),
            (b"content-type", FORM["CONTENT_TYPE"].encode()),
        ],
    }
    chunk = {"type": "http.request", "body": b"post-id=1&body=A+text"}
    end = {"type": "http.request", "body": b"", "more_body": False}
    for last, status in ((end, 303), ({"type": "http.disconnect"}, 413)):
        messages = [{**chunk, "more_body": True}, last]
        sent: list[dict[str, Any]] = []

        async def receive(messages: list[Any] = messages) -> dict[str, Any]:
            return messages.pop(0)

        async def send(message: dict[str, Any], sent: list[Any] = sent) -> None:
            sent.append(message)

        await veneer.asgi.functions(functions, not_found)(dict(scope), receive, send)
        assert sent[0]["status"] == status
