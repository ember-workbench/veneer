"""The page of a request: the render with the sidecar, the fallback and the HTML document.

An adapter (WSGI, ASGI, Django, FastAPI) gets the URL, the forwarded headers and the props of a
request, calls `render_page()` (or `render_page_async()`), and sends the page in the response of
its framework. `render_island()` and `render_island_async()` do the same for one island.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from typing import TYPE_CHECKING, Any

from .client import Client, Result
from .errors import Unavailable, UnsafeRedirect
from .islands import island_markup, island_name, island_props
from .state import Encoder, script_json, state_script

if TYPE_CHECKING:
    from .aio import AsyncClient

#: The logger of the fallback warnings when the adapter gives no logger.
LOGGER = logging.getLogger("veneer")

#: The media type of the props-only answer (`PROPS_MEDIA_TYPE` of `@veneer-ts/ssr`). After a
#: server function asks for a refresh, the client sends GET for the URL of the page with this
#: type in the Accept header.
PROPS_MEDIA_TYPE = "application/vnd.veneer.props+json"


def wants_props(accept: str | None) -> bool:
    """True when an Accept header asks for the props-only answer: one of the types of the list,
    without its parameters, is `PROPS_MEDIA_TYPE`, in any case (`wantsProps` of
    `@veneer-ts/ssr`).
    """
    if not accept:
        return False
    return any(part.split(";")[0].strip().lower() == PROPS_MEDIA_TYPE for part in accept.split(","))


@dataclass(frozen=True)
class PropsAnswer:
    """The props-only answer (`propsAnswer` of `@veneer-ts/ssr`): the state of the page as JSON,
    with no render. The body has the bytes of the text of the state script.
    """

    status: int
    #: The JSON of the state, encoded as UTF-8.
    body: bytes
    headers: dict[str, str] = field(
        default_factory=lambda: {
            "content-type": "application/json",
            "cache-control": "no-store",
            "vary": "Accept",
        }
    )


def props_answer(
    state: Mapping[str, Any], status: int | None = None, encoder: Encoder = None
) -> PropsAnswer:
    """The props-only answer of a page with this state. `status` is the status that the page
    action gives, default 200. See `to_json()` for `encoder`.
    """
    return PropsAnswer(200 if status is None else status, script_json(state, encoder).encode())


def vary_accept(headers: Mapping[str, str]) -> dict[str, str]:
    """`headers` with `Accept` added to `vary`, so a cache does not give the props-only answer
    for the HTML of the page, or the reverse. A `vary` of `*` stays `*`, as in
    `patch_vary_headers()` of Django.
    """
    result = dict(headers)
    vary = result.get("vary", "")
    names = {name.strip().lower() for name in vary.split(",")}
    if not names & {"accept", "*"}:
        result["vary"] = f"{vary}, Accept" if vary.strip() else "Accept"
    return result


@dataclass(frozen=True)
class Page:
    """A page to send: the render result of the sidecar, or the page of the fallback."""

    #: The HTTP status. A redirect is 302.
    status: int
    #: The HTML for the `<head>`. Empty in the fallback.
    head: str
    #: The HTML of the app, for the root element. Empty in the fallback.
    body: str
    #: `{"url": ..., "props": ...}` for the state script.
    state: dict[str, Any]
    #: The headers to add to the response, with no `location`.
    headers: dict[str, str] = field(default_factory=dict)
    #: The path of a redirect (status 302), or None.
    location: str | None = None


#: The headers that describe the body of the response. The adapter writes them for its own body,
#: so `response_headers()` does not give them.
BODY_HEADERS = frozenset({"content-length", "content-type"})


def response_headers(page: Page) -> dict[str, str]:
    """The headers of the page to add to the response of the adapter: `page.headers` with no
    `content-type` and no `content-length`. The adapter writes these two for the document.
    """
    return {name: value for name, value in page.headers.items() if name not in BODY_HEADERS}


def is_path(url: str) -> bool:
    """True for a path on this site: it starts with one `/`, and it has no space, no control
    character and no backslash. A browser reads `//host` and `/\\host` as a URL of a different
    host.
    """
    return (
        url.startswith("/")
        and not url.startswith("//")
        and "\\" not in url
        and not any(char.isspace() or char < " " or char == "\x7f" for char in url)
    )


#: The escapes of a value in a double-quoted attribute, as in `pageHtml()` of `@veneer-ts/ssr`.
_ATTRIBUTE = str.maketrans({"&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;"})


@dataclass(frozen=True)
class Assets:
    """The script and style tags of the app in the browser (`PageAssets` of `@veneer-ts/ssr`).
    `document()` and `Config` also take a mapping with the same keys, for example
    `{"scripts": ["/assets/app.js"]}`.
    """

    #: The URLs of the style sheets. Each URL gives `<link rel="stylesheet" href="URL">`.
    styles: tuple[str, ...] = ()
    #: The URLs of the module scripts. Each URL gives `<script type="module" src="URL"></script>`.
    #: A module script runs after the parser reads the page, so the state script is there.
    scripts: tuple[str, ...] = ()
    #: More HTML for the end of the `<head>`, as it is.
    head: str = ""
    #: More HTML for the end of the `<body>`, after the state script, as it is.
    body: str = ""

    def __post_init__(self) -> None:
        for name in ("styles", "scripts"):
            urls = getattr(self, name)
            if not isinstance(urls, (list, tuple)) or not all(isinstance(url, str) for url in urls):
                raise TypeError(
                    f'assets.{name} must be a list of URLs (str), for example ["/assets/app.js"]'
                )
            object.__setattr__(self, name, tuple(urls))
        for name in ("head", "body"):
            _text(getattr(self, name), f"assets.{name}")


def as_assets(assets: Assets | Mapping[str, Any] | None) -> Assets:
    """The assets as `Assets`. A mapping must have only the keys of `Assets`. Raises `TypeError`
    for an unknown key or a value of the wrong type.
    """
    if assets is None:
        return Assets()
    if isinstance(assets, Assets):
        return assets
    if isinstance(assets, Mapping):
        return Assets(**assets)
    raise TypeError(
        'assets must be a veneer.Assets or a mapping, for example {"scripts": ["/assets/app.js"]}'
    )


def _text(value: Any, what: str) -> str:
    if not isinstance(value, str):
        raise TypeError(f"{what} must be a str")
    return value


def _head_parts(page: Page, assets: Assets) -> list[str]:
    """The parts of `<head>` after the two meta lines: the head of the page, the tags of the
    styles and the scripts, and `assets.head`.
    """
    return [
        page.head,
        *(f'<link rel="stylesheet" href="{url.translate(_ATTRIBUTE)}">' for url in assets.styles),
        *(
            f'<script type="module" src="{url.translate(_ATTRIBUTE)}"></script>'
            for url in assets.scripts
        ),
        assets.head,
    ]


def document(
    page: Page,
    *,
    assets: Assets | Mapping[str, Any] | None = None,
    lang: str | None = None,
    root_id: str | None = None,
    encoder: Encoder = None,
) -> str:
    """The full HTML document of a page. It has the same bytes as `pageHtml()` of
    `@veneer-ts/ssr` (packages/ssr/src/page.ts) and `Veneer.page_html` of the Ruby core gem for
    the same input:

    ```html
    <!DOCTYPE html>
    <html lang="LANG">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        HEAD
        <link rel="stylesheet" href="STYLE">
        <script type="module" src="SCRIPT"></script>
        ASSETS.HEAD
      </head>
      <body><div id="ROOT_ID">BODY</div>STATE ASSETS.BODY</body>
    </html>
    ```

    - HEAD is `page.head`. BODY is `page.body`. STATE is `state_script(page.state, encoder)`.
    - `assets` is `Assets`, or a mapping with its keys: the tags of the app.
    - Without `root_id`, BODY goes directly in `<body>`: the root element of the app is then
      `<body>`. Without `lang`, `<html>` has no `lang`.
    - An empty part has no line. The body is on one line, with no space between the parts.
    - The attributes escape `&`, `"`, `<` and `>`. The HTML of the page and of `assets.head` and
      `assets.body` goes into the document as it is: it must come from a source that you trust.
    - The document ends with a newline.
    """
    assets = as_assets(assets)
    head = _head_parts(page, assets)
    body = page.body
    if root_id is not None:
        body = f'<div id="{_text(root_id, "root_id").translate(_ATTRIBUTE)}">{body}</div>'
    html = (
        "<html>" if lang is None else f'<html lang="{_text(lang, "lang").translate(_ATTRIBUTE)}">'
    )
    return "\n".join(
        [
            "<!DOCTYPE html>",
            html,
            "  <head>",
            '    <meta charset="utf-8">',
            '    <meta name="viewport" content="width=device-width, initial-scale=1">',
            *(f"    {part}" for part in head if part),
            "  </head>",
            f"  <body>{body}{state_script(page.state, encoder)}{assets.body}</body>",
            "</html>",
            "",
        ]
    )


def _props(props: Any) -> dict[str, Any]:
    if props is None:
        return {}
    if not isinstance(props, Mapping):
        raise TypeError("props must be a mapping, for example a dict")
    return dict(props)


def page_state(
    state: Mapping[str, Any],
    csrf: Mapping[str, str] | None = None,
    form: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """The state of a page for the state script and the props-only answer: `state` (`url` and
    `props`), then `csrf` (the token) and `csrfField` (the field name) of `csrf`, and `form`, in
    this order, each when it is not None (`VeneerState` of `@veneer-ts/ssr`).
    """
    result = dict(state)
    if csrf is not None:
        result["csrf"] = csrf["token"]
        result["csrfField"] = csrf["field"]
    if form is not None:
        result["form"] = dict(form)
    return result


def _page(result: Result) -> Page:
    headers = {name: value for name, value in result.headers.items() if name != "location"}
    if result.status != 302:
        return Page(result.status, result.head, result.body, result.state, headers)
    location = result.headers.get("location", "")
    if not is_path(location):
        raise UnsafeRedirect(f"the sidecar sent a redirect that is not a path: {location!r}")
    return Page(302, "", "", result.state, headers, location)


def _with_state(page: Page, csrf: Mapping[str, str] | None, form: Mapping[str, Any] | None) -> Page:
    return replace(page, state=page_state(page.state, csrf, form))


def _fallback_page(
    error: Unavailable, url: str, props: dict[str, Any], logger: logging.Logger | None
) -> Page:
    (logger or LOGGER).warning("%s. The page renders in the browser (fallback).", error)
    return Page(200, "", "", {"url": url, "props": props})


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def render_page(
    client: Client,
    url: str,
    props: Mapping[str, Any] | None = None,
    *,
    headers: Mapping[str, str] | None = None,
    fallback: bool = True,
    logger: logging.Logger | None = None,
    csrf: Mapping[str, str] | None = None,
    form: Mapping[str, Any] | None = None,
) -> Page:
    """Renders the page at `url` (a path on this site and a query) with the sidecar.

    - `props` is a mapping: the data of the page. The props are public in the page source.
    - `headers` are the forwarded request headers (see `forwarded_headers()`).
    - `csrf` is `{"field", "token"}` of a host with a CSRF token, and `form` is the state of a
      failed form post (`read_form_cookie()`). The render request and the state of the page
      have them (`page_state()`).
    - When the sidecar is not available (`Unavailable`) and `fallback` is true, the page has
      status 200, no head and no body, and the state has the props: the app renders in the
      browser. A warning goes to `logger` (the default is the logger `veneer`).

    Raises `TypeError` for props that are not a mapping, `RenderError` when the sidecar refuses
    the request, and `UnsafeRedirect` for a redirect to a location that is not a path.
    """
    props = _props(props)
    try:
        result = client.render(url, headers, props, csrf=csrf, form=form)
    except Unavailable as error:
        if not fallback:
            raise
        return _with_state(_fallback_page(error, url, props, logger), csrf, form)
    return _with_state(_page(result), csrf, form)


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
async def render_page_async(
    client: AsyncClient,
    url: str,
    props: Mapping[str, Any] | None = None,
    *,
    headers: Mapping[str, str] | None = None,
    fallback: bool = True,
    logger: logging.Logger | None = None,
    csrf: Mapping[str, str] | None = None,
    form: Mapping[str, Any] | None = None,
) -> Page:
    """`render_page()` with the async client."""
    props = _props(props)
    try:
        result = await client.render(url, headers, props, csrf=csrf, form=form)
    except Unavailable as error:
        if not fallback:
            raise
        return _with_state(_fallback_page(error, url, props, logger), csrf, form)
    return _with_state(_page(result), csrf, form)


def _fallback_island(
    error: Unavailable,
    name: str,
    props: dict[str, Any],
    encoder: Encoder,
    logger: logging.Logger | None,
) -> str:
    (logger or LOGGER).warning("%s. The island %s renders in the browser (fallback).", error, name)
    return island_markup(name, props, "", encoder)


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
def render_island(
    client: Client,
    name: str,
    props: Mapping[str, Any] | None = None,
    *,
    headers: Mapping[str, str] | None = None,
    fallback: bool = True,
    logger: logging.Logger | None = None,
) -> str:
    """Renders one island with the sidecar, and returns its markup.

    - `name` is the name of the island, for example `"PostCard"`. It must match `ISLAND_NAME`.
    - `props` is a mapping: the args of the component. The props are public in the page source.
    - When the sidecar is not available and `fallback` is true, the markup has an empty body
      (`island_markup(name, props, "")`) and a warning goes to `logger`. The island then
      renders in the browser only.

    Raises `ValueError` for a bad name and `TypeError` for props that are not a mapping, before
    a request. Raises `RenderError` when the sidecar refuses the request, for example for an
    unknown island.
    """
    name = island_name(name)
    props = island_props({} if props is None else props)
    try:
        return client.island(name, props, headers)
    except Unavailable as error:
        if not fallback:
            raise
        return _fallback_island(error, name, props, client.encoder, logger)


# skillsaw-exempt CQ-PARAM: Public API. A change of the parameters breaks the callers.
async def render_island_async(
    client: AsyncClient,
    name: str,
    props: Mapping[str, Any] | None = None,
    *,
    headers: Mapping[str, str] | None = None,
    fallback: bool = True,
    logger: logging.Logger | None = None,
) -> str:
    """`render_island()` with the async client."""
    name = island_name(name)
    props = island_props({} if props is None else props)
    try:
        return await client.island(name, props, headers)
    except Unavailable as error:
        if not fallback:
            raise
        return _fallback_island(error, name, props, client.encoder, logger)
