"""The sync client of the render sidecar of `@veneer-ts/ssr`. It uses only the standard library.

`render()` posts a render request as JSON to `POST /render` and returns the render result.
`island()` posts an island request to `POST /island` and returns the markup of the island.
`healthy()` calls `GET /health`. The async client is `veneer.aio.AsyncClient`.

The wire contract is in `packages/ssr/src/sidecar.ts` and `packages/ssr/src/parse.ts`.
"""

from __future__ import annotations

import http.client
import json
import re
import urllib.error
import urllib.request
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from .errors import RenderError, Unavailable
from .islands import island_name, island_props
from .state import Encoder, to_json

#: The default URL of the render sidecar. The env var `VENEER_URL` replaces it in `Config`.
DEFAULT_SIDECAR_URL = "http://127.0.0.1:4300"

#: The message of a 401 of the sidecar when the client has no token.
NO_TOKEN = (
    "the sidecar answered 401: the client has no token. Give the client the token of the sidecar."
)
#: The message of a 401 of the sidecar when the client has a token.
BAD_TOKEN = (
    "the sidecar answered 401: the token of the client is incorrect. "
    "Give the client the token of the sidecar."
)


@dataclass(frozen=True)
class Result:
    """The render result of the sidecar (`RenderResult` in `@veneer-ts/ssr`)."""

    #: The HTTP status of the page. A redirect is 302, with `headers["location"]`.
    status: int
    #: The HTML for the `<head>`: the title and the meta tags.
    head: str
    #: The HTML of the app, for the `<body>`.
    body: str
    #: The headers to add to the response. Each name is in lower case.
    headers: dict[str, str]
    #: `{"url": ..., "props": ...}`. Write it into the page with `state_script()`.
    state: dict[str, Any]


class Client:
    """The sync client of the sidecar at `url`.

    - `timeout` is the time, in seconds, to wait for the sidecar.
    - `encoder` is a `json.JSONEncoder` subclass for the types in the props that JSON does not
      know, for example `DjangoJSONEncoder`. With no encoder, such a type is a `TypeError`.
    - `token` is the token of the sidecar (`VENEER_SIDECAR_TOKEN` or `--token-file` of
      `veneer-sidecar`). Each request then has the header `Authorization: Bearer TOKEN`. None or
      `""` gives no token. A token that is not a string of visible ASCII characters is a
      `TypeError` or a `ValueError`. No message of an error and no log line has the token.

    The client does not use the proxy of the env vars (`HTTP_PROXY`): the sidecar is on a
    private address next to the host, so a proxy must not get the props.
    """

    def __init__(
        self,
        url: str = DEFAULT_SIDECAR_URL,
        *,
        timeout: float = 2,
        encoder: Encoder = None,
        token: str | None = None,
    ) -> None:
        self.url = url
        self.timeout = timeout
        self.encoder = encoder
        self._headers = auth_headers(token)

    def render(
        self,
        url: str,
        headers: Mapping[str, str] | None = None,
        props: Mapping[str, Any] | None = None,
        *,
        csrf: Mapping[str, str] | None = None,
        form: Mapping[str, Any] | None = None,
    ) -> Result:
        """Renders the page at `url` (a path and a query) with the sidecar.

        `headers` are the request headers that the app can read. `props` is the data for the
        page. `csrf` is `{"field", "token"}` of a host with a CSRF token, and `form` is the
        state of a failed form post (the `veneer-form` cookie). The app reads them.

        Raises `Unavailable` when the sidecar cannot render now, and `RenderError` when the
        sidecar refuses the request.
        """
        return parse_result(self._post("/render", render_payload(url, headers, props, csrf, form)))

    def island(
        self,
        name: str,
        props: Mapping[str, Any] | None = None,
        headers: Mapping[str, str] | None = None,
    ) -> str:
        """Renders one island with the sidecar: one Ember component of the islands of the sidecar
        module (`renderIsland`). Returns the markup of the island (`island_markup()` with the
        HTML of the component).

        `name` is the name of the island, for example `"PostCard"`. `props` is a mapping: the
        args of the component. `headers` are the request headers that the app can read.

        Raises `ValueError` for a bad name and `TypeError` for props that are not a mapping,
        before it sends a request. Raises `RenderError` when the sidecar refuses the request
        (4xx), for example 404 for an unknown island, and `Unavailable` when the sidecar cannot
        render now.
        """
        return parse_island(self._post("/island", island_payload(name, props, headers)))

    def healthy(self) -> bool:
        """True when the sidecar answers `GET /health` with 200. This method does not raise."""
        request = urllib.request.Request(
            endpoint(self.url, "/health"), headers=self._headers, method="GET"
        )
        try:
            status, _body = self._send(request)
        except Unavailable:
            return False
        return status == 200

    def _post(self, path: str, payload: Mapping[str, Any]) -> str:
        """Posts the payload as JSON to `path` of the sidecar. Returns the body of a 2xx answer.
        Raises `RenderError` for a 4xx answer and `Unavailable` for each other failure.
        """
        status, body = self._send(self._json_request(path, to_json(payload, self.encoder)))
        return check_answer(status, body.decode("utf-8", "replace"), has_token=bool(self._headers))

    def function(self, body: bytes) -> tuple[int, bytes]:
        """Posts a call of a JS function to `POST /function` of the sidecar. `body` is the JSON
        of `{"name", "args", "context"}` (`veneer.functions.function_body()`). Returns the status
        and the body bytes of each answer, also a 4xx or a 5xx. Raises `Unavailable` when there
        is no answer.
        """
        return self._send(self._json_request("/function", body))

    def _json_request(self, path: str, data: str | bytes) -> urllib.request.Request:
        return urllib.request.Request(
            endpoint(self.url, path),
            data=data.encode("utf-8") if isinstance(data, str) else data,
            headers={
                **self._headers,
                "content-type": "application/json",
                "accept": "application/json",
            },
            method="POST",
        )

    def _send(self, request: urllib.request.Request) -> tuple[int, bytes]:
        """Sends the request. Returns the status and the body bytes. Raises `Unavailable` when
        there is no answer.
        """
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(request, timeout=self.timeout) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            # An answer that is not 2xx. The body has the message of the sidecar, if it can be
            # read.
            with error:
                try:
                    return error.code, error.read()
                except (OSError, http.client.HTTPException):
                    return error.code, b""
        except urllib.error.URLError as error:
            raise no_answer(request.full_url, self.timeout, error.reason) from error
        except (OSError, http.client.HTTPException) as error:
            raise no_answer(request.full_url, self.timeout, error) from error


def auth_headers(token: object) -> dict[str, str]:
    """The `Authorization` header of the token: `{}` for None or `""`. Raises `TypeError` for a
    token that is not a str, and `ValueError` for a token that has a character that is not
    visible ASCII: such a token cannot go in a header as it is. The message does not show it.
    """
    if token is None or token == "":
        return {}
    message = "the token must be a string of visible ASCII characters, with no space"
    if not isinstance(token, str):
        raise TypeError(message)
    if not re.fullmatch(r"[\x21-\x7e]+", token):
        raise ValueError(message)
    return {"authorization": f"Bearer {token}"}


def endpoint(url: str, path: str) -> str:
    """The URL of `path` on the sidecar at `url`. A slash at the end of `url` is ignored."""
    return url.rstrip("/") + path


def render_payload(
    url: str,
    headers: Mapping[str, str] | None,
    props: Mapping[str, Any] | None,
    csrf: Mapping[str, str] | None = None,
    form: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """The body of `POST /render`: `{"url", "headers", "props"}`, then `csrf` (`{"field",
    "token"}` of a host with a CSRF token) and `form` (the state of a failed form post) when
    they are not None.
    """
    payload = {
        "url": url,
        "headers": dict(headers or {}),
        "props": dict(props) if props is not None else {},
    }
    if csrf is not None:
        payload["csrf"] = dict(csrf)
    if form is not None:
        payload["form"] = dict(form)
    return payload


def island_payload(
    name: str, props: Mapping[str, Any] | None, headers: Mapping[str, str] | None
) -> dict[str, Any]:
    """The body of `POST /island`: `{"name", "props", "headers"}`. Raises `ValueError` for a bad
    name and `TypeError` for props that are not a mapping.
    """
    return {
        "name": island_name(name),
        "props": island_props({} if props is None else props),
        "headers": dict(headers or {}),
    }


def no_answer(url: str, timeout: float, reason: object) -> Unavailable:
    """The error for a request to the sidecar that got no answer."""
    if isinstance(reason, TimeoutError):
        return Unavailable(f"the sidecar at {url} did not answer in time ({timeout} s)")
    return Unavailable(f"the sidecar at {url} is not available: {reason}")


def check_answer(status: int, text: str, *, has_token: bool = False) -> str:
    """Returns the body of a 2xx answer. Raises `RenderError` for a 4xx answer and
    `Unavailable` for each other status. For a 401, the message tells that the client has no
    token (`has_token` is false), or that its token is incorrect: the answer of the sidecar has
    no detail.
    """
    if 200 <= status < 300:
        return text
    if status == 401:
        raise RenderError(BAD_TOKEN if has_token else NO_TOKEN, status)
    message = _message(text) or f"the sidecar answered {status}"
    if 400 <= status < 500:
        raise RenderError(message, status)
    raise Unavailable(f"the sidecar answered {status}: {message}", status)


def _message(text: str) -> str | None:
    """The `error` of a JSON answer of the sidecar, or the text of the answer."""
    try:
        value = json.loads(text)
    except ValueError:
        return text.strip()[:200] or None
    if isinstance(value, dict) and isinstance(value.get("error"), str):
        return value["error"]
    return text.strip()[:200] or None


def _json(text: str) -> Any:
    """The parsed JSON of an answer, or None when the answer is not JSON."""
    try:
        return json.loads(text)
    except ValueError:
        return None


def _is_text_map(value: Any) -> bool:
    return isinstance(value, dict) and all(isinstance(item, str) for item in value.values())


def _is_state(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and isinstance(value.get("url"), str)
        and isinstance(value.get("props"), dict)
    )


def _is_status(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_render_result(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and _is_status(value.get("status"))
        and isinstance(value.get("head"), str)
        and isinstance(value.get("body"), str)
        and _is_text_map(value.get("headers"))
        and _is_state(value.get("state"))
    )


def parse_result(text: str) -> Result:
    """Reads a render result. Raises `Unavailable` when the answer is not a render result."""
    value = _json(text)
    if not _is_render_result(value):
        raise Unavailable("the answer of the sidecar is not a render result")
    return Result(
        status=value["status"],
        head=value["head"],
        body=value["body"],
        headers={name.lower(): header for name, header in value["headers"].items()},
        state=value["state"],
    )


def parse_island(text: str) -> str:
    """Reads an island result. Returns its HTML. Raises `Unavailable` when the answer is not an
    island result.
    """
    value = _json(text)
    if not (
        isinstance(value, dict)
        and type(value.get("status")) is int
        and value["status"] == 200
        and isinstance(value.get("html"), str)
    ):
        raise Unavailable("the answer of the sidecar is not an island result")
    return value["html"]
