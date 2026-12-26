"""Veneer for a plain ASGI app, with no framework. It uses the async client: install
`veneer-core[async]` (httpx).

```python
import veneer
import veneer.asgi

config = veneer.Config(assets={"scripts": ["/assets/app.js"]})


async def app(scope, receive, send):
    post = await load_post(scope)
    await veneer.asgi.render(scope, send, {"post": post}, config=config)
```
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import replace
from typing import Any
from urllib.parse import quote

from .config import Config, forwarded_headers
from .functions.form import form_cookie_delete, has_form_cookie, is_form, read_form_cookie
from .pages import (
    Page,
    PropsAnswer,
    _props,
    is_path,
    page_state,
    props_answer,
    render_island_async,
    render_page_async,
    response_headers,
    vary_accept,
    wants_props,
)
from .wsgi import PATH_SAFE, QUERY_SAFE

#: The logger of the fallback warnings.
logger = logging.getLogger("veneer")

Scope = Mapping[str, Any]
Send = Callable[[dict[str, Any]], Awaitable[None]]
Receive = Callable[[], Awaitable[dict[str, Any]]]


def request_url(scope: Scope) -> str:
    """The path and the query of the request, escaped. It is the URL of `request.url` of
    Starlette, with no scheme and no host: `scope["path"]` and `scope["query_string"]`.
    """
    url = quote(scope["path"].encode("utf-8"), safe=PATH_SAFE)
    query = scope.get("query_string", b"")
    if query:
        url += "?" + quote(query, safe=QUERY_SAFE)
    return url


def request_headers(scope: Scope) -> dict[str, str]:
    """The headers of the request, with names in lower case. For a name that the request has
    more than one time, the first value, as `request.headers` of Starlette gives.
    """
    headers: dict[str, str] = {}
    for name, value in scope.get("headers", []):
        headers.setdefault(name.decode("latin-1").lower(), value.decode("latin-1"))
    return headers


def request_cookie(scope: Scope) -> str:
    """The Cookie header of the request. HTTP/2 can split the cookies into more than one header,
    so it joins each value with `; `.
    """
    values = [value for name, value in scope.get("headers", []) if name.lower() == b"cookie"]
    return "; ".join(value.decode("latin-1") for value in values)


def form_state(scope: Scope) -> tuple[Any, list[tuple[str, str]]]:
    """The form state of the form cookie of the request (or None), and the header that deletes
    the cookie when the request has one (also a bad one). On HTTPS the cookie is
    `__Host-veneer-form`, else `veneer-form`.
    """
    cookie = request_cookie(scope)
    secure = scope.get("scheme") == "https"
    has = has_form_cookie(cookie, secure=secure)
    delete = [("set-cookie", form_cookie_delete(secure=secure))] if has else []
    return read_form_cookie(cookie, secure=secure), delete


async def _send(send: Send, status: int, headers: list[tuple[str, str]], body: bytes) -> None:
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (name.encode("latin-1"), value.encode("latin-1")) for name, value in headers
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


async def _answer_props(send: Send, answer: PropsAnswer, delete: list[tuple[str, str]]) -> None:
    length = ("content-length", str(len(answer.body)))
    await _send(send, answer.status, [*answer.headers.items(), length, *delete], answer.body)


async def _answer_redirect(send: Send, location: str, headers: list[tuple[str, str]]) -> None:
    redirect = [("location", location), ("content-type", "text/html; charset=utf-8")]
    await _send(send, 302, [*redirect, ("content-length", "0"), *headers], b"")


async def _answer_html(
    send: Send, status: int, html: bytes, headers: list[tuple[str, str]]
) -> None:
    content = [("content-type", "text/html; charset=utf-8"), ("content-length", str(len(html)))]
    await _send(send, status, content + headers, html)


async def _answer_page(
    send: Send,
    page: Page,
    status: int | None,
    config: Config,
    delete: list[tuple[str, str]],
) -> None:
    html = config.document(page).encode("utf-8")
    headers = [*vary_accept(response_headers(page)).items(), *delete]
    await _answer_html(send, page.status if status is None else status, html, headers)


async def render(
    scope: Scope,
    send: Send,
    props: Mapping[str, Any] | None = None,
    *,
    status: int | None = None,
    config: Config | None = None,
) -> None:
    """Renders the page of the request with the Ember app, through the render sidecar, and
    sends the response. It is the ASGI form of `veneer.wsgi.render()`, with the same arguments,
    the same answers and the same errors, also for the `veneer-form` cookie.
    """
    config = config or Config()
    url = request_url(scope)
    if not is_path(url):
        await _send(send, 404, [("content-type", "text/plain; charset=utf-8")], b"Not Found")
        return
    form, delete = form_state(scope)
    if wants_props(request_headers(scope).get("accept")):
        state = page_state({"url": url, "props": _props(props)}, form=form)
        await _answer_props(send, props_answer(state, status, config.encoder), delete)
        return
    page = await render_page_async(
        config.async_client(),
        url,
        props,
        headers=forwarded_headers(request_headers(scope), config.forward_headers),
        fallback=config.fallback,
        logger=logger,
        form=form,
    )
    if page.location is not None:
        await _answer_redirect(send, page.location, list(response_headers(page).items()))
        return
    await _answer_page(send, page, status, config, delete)


async def island(
    scope: Scope,
    name: str,
    props: Mapping[str, Any] | None = None,
    *,
    config: Config | None = None,
) -> str:
    """Renders one island with the sidecar, and returns its markup. It is the ASGI form of
    `veneer.wsgi.island()`.
    """
    config = config or Config()
    return await render_island_async(
        config.async_client(),
        name,
        props,
        headers=forwarded_headers(request_headers(scope), config.forward_headers),
        fallback=config.fallback,
        logger=logger,
    )


def site(scope: Scope) -> str:
    """The origin of the site of the request: the scheme and the host, for example
    `https://blog.example`.
    """
    host = request_headers(scope).get("host")
    if host is None:
        server = scope.get("server") or ("", None)
        host = server[0] if server[1] is None else f"{server[0]}:{server[1]}"
    return f"{scope.get('scheme', 'http')}://{host}"


async def read_body(receive: Receive, limit: int) -> bytes | None:
    """The body of the request, or None when it has more than `limit` bytes. It stops at the
    first chunk over the limit, so a large body is not read into memory. It is None too when the
    client disconnects before the end of the body: a part of a form is also a form, so the
    function must not run with it.
    """
    chunks: list[bytes] = []
    size = 0
    while True:
        message = await receive()
        if message["type"] != "http.request":
            return None
        chunk = message.get("body", b"")
        size += len(chunk)
        if size > limit:
            return None
        chunks.append(chunk)
        if not message.get("more_body", False):
            return b"".join(chunks)


def functions(
    registry: Any,
    app: Any,
    *,
    allowed_origins: Iterable[str] = (),
    config: Config | None = None,
    context: Callable[[Scope], Any] | None = None,
) -> Any:
    """An ASGI app that serves `POST /_veneer/fn/<name>` with the server functions of
    `registry` (a `veneer.functions.Functions`), and sends each other request to `app`. It does
    the checks of `veneer.wsgi.functions()`. A function gets the scope and its args, and
    `registry.refresh(scope)` asks for a refresh. A sync function runs in a thread. A form post
    gets the checks and the answers of a form post of `veneer.wsgi.functions()`.

    A function of the JS manifest goes to the sidecar of `config`, as in
    `veneer.wsgi.functions()`, with the async client. `context(scope)` gives the context; it
    can be a sync or an async function.
    """
    from . import functions as fn

    allowed = tuple(allowed_origins)
    config = config or Config()
    client = replace(config, timeout=config.function_timeout).async_client()

    async def call(scope: Scope, receive: Receive, name: str) -> fn.Answer:
        headers = request_headers(scope)
        if is_form(headers.get("content-type")):
            return await form_post(scope, receive, headers, name)
        if not fn.origin_host_check(headers, site(scope), allowed):
            return fn.FORBIDDEN
        entry = fn.lookup(registry, name, headers.get("content-type"))
        if isinstance(entry, fn.Answer):
            return entry
        args = fn.read_args(entry, await read_body(receive, fn.MAX_BODY_BYTES))
        if isinstance(args, fn.Answer):
            return args
        return await run_entry(scope, entry, args)

    async def run_entry(scope: Scope, entry: fn.Entry, args: Any) -> fn.Answer:
        if entry.runtime == "js":
            return await fn.forward_async(client, entry, args, context, scope)
        return await fn.run_async(entry, scope, args)

    async def form_post(
        scope: Scope, receive: Receive, headers: Mapping[str, str], name: str
    ) -> fn.Answer:
        if not fn.origin_allowed(headers.get("origin"), site(scope), allowed):
            return fn.FORBIDDEN
        fields = fn.form_fields(await read_body(receive, fn.MAX_BODY_BYTES))
        if isinstance(fields, fn.Answer):
            return fields
        entry = fn.form_entry(registry, name)
        if isinstance(entry, fn.Answer):
            return entry
        args = fn.read_form_args(entry, fields)
        answer = args if isinstance(args, fn.Answer) else await run_entry(scope, entry, args)
        js = headers.get("veneer-function") == "1"
        secure = scope.get("scheme") == "https"
        return fn.form_answer(entry, fields, answer, js=js, secure=secure)

    async def asgi_app(scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if scope["type"] != "http" or scope["method"] != "POST" or not path.startswith(fn.PREFIX):
            await app(scope, receive, send)
            return
        answer = await call(scope, receive, path[len(fn.PREFIX) :])
        length = ("content-length", str(len(answer.body)))
        await _send(send, answer.status, [*answer.headers, length], answer.body)

    return asgi_app
