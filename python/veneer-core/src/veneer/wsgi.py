"""Veneer for a plain WSGI app (PEP 3333), with no framework.

```python
import veneer
import veneer.wsgi

config = veneer.Config(assets={"scripts": ["/assets/app.js"]})


def app(environ, start_response):
    post = load_post(environ)
    return veneer.wsgi.render(environ, start_response, {"post": post}, config=config)
```
"""

from __future__ import annotations

import http
import logging
from collections.abc import Callable, Iterable, Mapping
from dataclasses import replace
from typing import Any
from urllib.parse import quote

from .config import Config, forwarded_headers
from .functions.form import (
    FormState,
    form_cookie_delete,
    has_form_cookie,
    is_form,
    read_form_cookie,
)
from .pages import (
    Page,
    PropsAnswer,
    _props,
    is_path,
    page_state,
    props_answer,
    render_island,
    render_page,
    response_headers,
    vary_accept,
    wants_props,
)

#: The logger of the fallback warnings.
logger = logging.getLogger("veneer")

#: The characters that stay as they are in the path of the URL, as in `escape_uri_path()` of
#: Django: the "reserved" and "unreserved" characters of RFC 3986, with no ";", "=" and "?".
PATH_SAFE = "/:@&+$,-_.!~*'()"
#: The characters that stay as they are in the query, as in `iri_to_uri()` of Django. "%" stays,
#: so an escape in the query stays.
QUERY_SAFE = "/#%[]=:;$&()+,!?*@'~"

Environ = Mapping[str, Any]
StartResponse = Callable[..., Any]


def request_url(environ: Environ) -> str:
    """The path and the query of the request, escaped: `SCRIPT_NAME`, `PATH_INFO` and
    `QUERY_STRING`. It is the same URL as `request.get_full_path()` of Django.
    """
    # PEP 3333: the path is the bytes of the request, decoded as latin-1.
    raw = (environ.get("SCRIPT_NAME", "") + environ.get("PATH_INFO", "")).encode("latin-1")
    url = quote(raw, safe=PATH_SAFE)
    query = environ.get("QUERY_STRING", "")
    if query:
        url += "?" + quote(query.encode("latin-1"), safe=QUERY_SAFE)
    return url


def request_headers(environ: Environ) -> dict[str, str]:
    """The headers of the request, with names in lower case: `HTTP_ACCEPT_LANGUAGE` is
    `accept-language`. `CONTENT_TYPE` and `CONTENT_LENGTH` are there too.
    """
    headers = {}
    for key, value in environ.items():
        if key.startswith("HTTP_"):
            headers[key[5:].replace("_", "-").lower()] = value
        elif key in ("CONTENT_TYPE", "CONTENT_LENGTH") and value:
            headers[key.replace("_", "-").lower()] = value
    return headers


def status_line(status: int) -> str:
    """The status line of WSGI, for example `404 Not Found`."""
    try:
        phrase = http.HTTPStatus(status).phrase
    except ValueError:
        phrase = "Unknown"
    return f"{status} {phrase}"


def _answer_not_found(start_response: StartResponse) -> list[bytes]:
    start_response(status_line(404), [("content-type", "text/plain; charset=utf-8")])
    return [b"Not Found"]


def _answer_props(
    start_response: StartResponse, answer: PropsAnswer, delete: list[tuple[str, str]]
) -> list[bytes]:
    length = ("content-length", str(len(answer.body)))
    start_response(status_line(answer.status), [*answer.headers.items(), length, *delete])
    return [answer.body]


def _answer_redirect(
    start_response: StartResponse, location: str, headers: list[tuple[str, str]]
) -> list[bytes]:
    redirect = [("location", location), ("content-type", "text/html; charset=utf-8")]
    start_response(status_line(302), [*redirect, ("content-length", "0"), *headers])
    return [b""]


def _answer_html(
    start_response: StartResponse, status: int, html: bytes, headers: list[tuple[str, str]]
) -> list[bytes]:
    content = [("content-type", "text/html; charset=utf-8"), ("content-length", str(len(html)))]
    start_response(status_line(status), [*content, *headers])
    return [html]


def _answer_page(
    start_response: StartResponse,
    page: Page,
    status: int | None,
    config: Config,
    delete: list[tuple[str, str]],
) -> list[bytes]:
    html = config.document(page).encode("utf-8")
    headers = [*vary_accept(response_headers(page)).items(), *delete]
    return _answer_html(start_response, page.status if status is None else status, html, headers)


def _form_state(environ: Environ) -> tuple[FormState | None, list[tuple[str, str]]]:
    """The form state of the form cookie of the request (or None), and the header that deletes
    the cookie when the request has one (also a bad one).
    """
    cookie = environ.get("HTTP_COOKIE")
    secure = environ.get("wsgi.url_scheme") == "https"
    has = has_form_cookie(cookie, secure=secure)
    delete = [("set-cookie", form_cookie_delete(secure=secure))] if has else []
    return read_form_cookie(cookie, secure=secure), delete


def render(
    environ: Environ,
    start_response: StartResponse,
    props: Mapping[str, Any] | None = None,
    *,
    status: int | None = None,
    config: Config | None = None,
) -> list[bytes]:
    """Renders the page of the request with the Ember app, through the render sidecar. Calls
    `start_response` and returns the body, as a WSGI app does.

    - `props` is a mapping: the data of the page. The props are public in the page source.
    - `status` replaces the status of the sidecar, for example 404.
    - `config` is a `veneer.Config`. The default is `Config()`.

    The response is the HTML document of `veneer.document()` with the options of the config
    (`assets`, `lang`, `root_id`), and the headers of the render result. A redirect of the app
    gives a 302 answer with the location. The `veneer-form` cookie of a failed form post goes
    into the render request and the state as `form`, and the answer deletes the cookie (also a
    bad one; a redirect keeps it). A request with
    `Accept: application/vnd.veneer.props+json` gets the state of the page as JSON
    (`veneer.props_answer()`), with no render: the status is `status` or 200. The HTML answer has
    `Vary: Accept`. A request URL that is not a path on this site, such as
    `//host/x`, gives 404. When the sidecar is not available and `config.fallback` is true, the
    page has no server HTML: the app renders in the browser from the props. A warning goes to
    the logger `veneer`.

    Raises `RenderError` when the sidecar refuses the request, `Unavailable` when the sidecar is
    not available and the fallback is off, and `UnsafeRedirect` for a redirect that is not a
    path.
    """
    config = config or Config()
    url = request_url(environ)
    if not is_path(url):
        return _answer_not_found(start_response)
    form, delete = _form_state(environ)
    if wants_props(environ.get("HTTP_ACCEPT")):
        state = page_state({"url": url, "props": _props(props)}, form=form)
        return _answer_props(start_response, props_answer(state, status, config.encoder), delete)
    page = render_page(
        config.client(),
        url,
        props,
        headers=forwarded_headers(request_headers(environ), config.forward_headers),
        fallback=config.fallback,
        logger=logger,
        form=form,
    )
    if page.location is not None:
        return _answer_redirect(start_response, page.location, list(response_headers(page).items()))
    return _answer_page(start_response, page, status, config, delete)


def island(
    environ: Environ,
    name: str,
    props: Mapping[str, Any] | None = None,
    *,
    config: Config | None = None,
) -> str:
    """Renders one island with the sidecar, and returns its markup (a str of HTML).

    The sidecar gets the forwarded headers of the request. When the sidecar is not available and
    `config.fallback` is true, the markup has an empty body and a warning goes to the logger
    `veneer`. See `veneer.render_island()` for the errors.
    """
    config = config or Config()
    return render_island(
        config.client(),
        name,
        props,
        headers=forwarded_headers(request_headers(environ), config.forward_headers),
        fallback=config.fallback,
        logger=logger,
    )


def site(environ: Environ) -> str:
    """The origin of the site of the request: the scheme and the host, as a browser sends it in
    the Origin header, for example `https://blog.example`.
    """
    scheme = environ.get("wsgi.url_scheme", "http")
    host = environ.get("HTTP_HOST")
    if not host:
        port = environ.get("SERVER_PORT", "")
        default = port == ("443" if scheme == "https" else "80")
        host = environ.get("SERVER_NAME", "") + ("" if default or not port else f":{port}")
    return f"{scheme}://{host}"


def _read_body(environ: Environ) -> bytes | None:
    """The body of the request, or None when it is too large, or when it ends before
    CONTENT_LENGTH: a part of a form is also a form, so the function must not run with it.
    """
    from .functions import read_limited

    stream = environ["wsgi.input"]
    if environ.get("wsgi.input_terminated"):
        return read_limited(stream.read)
    # PEP 3333: an app must not read more than CONTENT_LENGTH bytes.
    try:
        left = max(0, int(environ.get("CONTENT_LENGTH") or 0))
    except ValueError:
        left = 0

    def read(size: int) -> bytes:
        nonlocal left
        chunk = stream.read(min(size, left)) if left else b""
        left -= len(chunk)
        return chunk

    body = read_limited(read)
    return None if left else body


def functions(
    registry: Any,
    app: Callable[..., Any],
    *,
    allowed_origins: Iterable[str] = (),
    config: Config | None = None,
    context: Callable[[Environ], Any] | None = None,
) -> Callable[..., Any]:
    """A WSGI app that serves `POST /_veneer/fn/<name>` with the server functions of
    `registry` (a `veneer.functions.Functions`), and sends each other request to `app`.

    The Origin must be the site of the request or one of `allowed_origins`, and the header
    `Veneer-Function: 1` is necessary: a call with no Origin gets 403. Then the declared name
    (404), the content type (415), the size (413), the body (400) and the args (422). A
    function gets the environ and its args, and `registry.refresh(environ)` asks for a refresh.

    A form post (`application/x-www-form-urlencoded`) needs the Origin and not the header:
    then the size (413), the form body (400), the name (404), the args of the fields (422) and
    the function. With `Veneer-Function: 1`, the answer is the JSON of a call. Else it is 303
    to the `_veneer_return` path, with the `veneer-form` cookie on a 422 or a 500.

    A function of the JS manifest of the registry goes to the sidecar of `config` (its
    `sidecar_url`, its `token` and its `function_timeout`), with the context that
    `context(environ)` gives: a JSON object, for example `{"user": 3}`. With no `context`, the
    context is `{}`.
    """
    from . import functions as fn

    allowed = tuple(allowed_origins)
    config = config or Config()
    client = replace(config, timeout=config.function_timeout).client()

    def call(environ: Environ, name: str) -> fn.Answer:
        headers = request_headers(environ)
        if is_form(headers.get("content-type")):
            return form_post(environ, headers, name)
        if not fn.origin_host_check(headers, site(environ), allowed):
            return fn.FORBIDDEN
        entry = fn.lookup(registry, name, headers.get("content-type"))
        if isinstance(entry, fn.Answer):
            return entry
        args = fn.read_args(entry, _read_body(environ))
        if isinstance(args, fn.Answer):
            return args
        return run_entry(environ, entry, args)

    def run_entry(environ: Environ, entry: fn.Entry, args: Any) -> fn.Answer:
        if entry.runtime == "js":
            return fn.forward(client, entry, args, context, environ)
        return fn.run(entry, environ, args)

    def form_post(environ: Environ, headers: Mapping[str, str], name: str) -> fn.Answer:
        if not fn.origin_allowed(headers.get("origin"), site(environ), allowed):
            return fn.FORBIDDEN
        fields = fn.form_fields(_read_body(environ))
        if isinstance(fields, fn.Answer):
            return fields
        entry = fn.form_entry(registry, name)
        if isinstance(entry, fn.Answer):
            return entry
        args = fn.read_form_args(entry, fields)
        answer = args if isinstance(args, fn.Answer) else run_entry(environ, entry, args)
        js = headers.get("veneer-function") == "1"
        secure = environ.get("wsgi.url_scheme") == "https"
        return fn.form_answer(entry, fields, answer, js=js, secure=secure)

    def wsgi_app(environ: Environ, start_response: StartResponse) -> Iterable[bytes]:
        path = environ.get("PATH_INFO", "")
        if environ.get("REQUEST_METHOD") != "POST" or not path.startswith(fn.PREFIX):
            return app(environ, start_response)
        answer = call(environ, path[len(fn.PREFIX) :])
        length = ("content-length", str(len(answer.body)))
        start_response(status_line(answer.status), [*answer.headers, length])
        return [answer.body]

    return wsgi_app
