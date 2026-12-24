"""`render()`: the view helper that renders a page of the Ember app with the sidecar.
`island()`: the helper that renders one island (one Ember component) for a Django page.

The core package (`veneer.render_page`, `veneer.render_island`) does the render and the
fallback. This module gives the Django request, response and template.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import veneer
from django import shortcuts
from django.core.exceptions import DisallowedRedirect
from django.core.serializers.json import DjangoJSONEncoder
from django.http import Http404, HttpRequest, HttpResponse, HttpResponseRedirect
from django.middleware.csrf import get_token
from django.utils.cache import patch_vary_headers
from django.utils.safestring import SafeString, mark_safe
from veneer.functions.form import form_cookie_delete, has_form_cookie, read_form_cookie

from . import client
from .conf import veneer_settings
from .functions import CSRF_FIELD
from .state import state_script

logger = logging.getLogger("veneer_django")


def render(
    request: HttpRequest,
    props: Mapping[str, Any] | None = None,
    *,
    status: int | None = None,
    template_name: str | None = None,
    context: Mapping[str, Any] | None = None,
) -> HttpResponse:
    """Renders the page of the request with the Ember app, through the render sidecar.

    - `props` is the data for the page. The app reads it on the server and in the browser, so
      it does not fetch the data again. The props are public in the page source.
    - `status` replaces the status of the sidecar, for example 404.
    - `template_name` replaces the setting `TEMPLATE`. `context` adds values to the context of
      the template. The template gets `veneer_head`, `veneer_body` and `veneer_state` as safe
      HTML. These three names replace the same names in `context`.

    A redirect of the app (status 302) gives an `HttpResponseRedirect`. When the sidecar is not
    available and `FALLBACK` is true, the page has no server HTML: the app renders in the
    browser from the props in the state script. The HTML answer has `Vary: Accept`.

    A request with `Accept: application/vnd.veneer.props+json` gets the state of the page as
    JSON (`veneer.props_answer()`), with the CSRF token and no render: the status is `status` or
    200.

    The render request has `csrf` (the field `csrfmiddlewaretoken` and the CSRF token), and the
    state has `csrf` (the token) and `csrfField`. The client sends the token in the
    `X-CSRF-Token` header of a server function call, and a server form writes the hidden field.
    The `veneer-form` cookie of a failed form post goes into the render request and the state as
    `form`, and the page or the props answer deletes the cookie (also a bad one; a redirect
    keeps it).
    """
    config = veneer_settings()
    target = _target(request, props)
    if veneer.wants_props(request.headers.get("Accept")):
        return _delete_form_cookie(_props_response(target, status), target)

    page = _render_page(request, target)
    if page.location is not None:
        response = HttpResponseRedirect(page.location)
        _copy_headers(response, veneer.response_headers(page))
        return response
    layout = _Layout(
        template_name=template_name or config["TEMPLATE"],
        context=context,
        status=page.status if status is None else status,
    )
    return _delete_form_cookie(_page_response(request, page, layout), target)


@dataclass(frozen=True)
class _Target:
    """What the sidecar renders: the URL, the props, the CSRF values and the form state. Also
    the Cookie header and the scheme, from which the form state comes."""

    url: str
    props: Mapping[str, Any]
    csrf: Mapping[str, str]
    form: Mapping[str, Any] | None
    cookie: str | None
    secure: bool


def _target(request: HttpRequest, props: Mapping[str, Any] | None) -> _Target:
    if props is None:
        props = {}
    if not isinstance(props, Mapping):
        raise TypeError("props must be a mapping, for example a dict")
    url = request.get_full_path()
    if not veneer.is_path(url):
        raise Http404("the URL is not a path on this site")
    # One token for the render request and the state: each `get_token()` gives a new mask.
    csrf = {"field": CSRF_FIELD, "token": get_token(request)}
    cookie = request.META.get("HTTP_COOKIE")
    secure = request.is_secure()
    form = read_form_cookie(cookie, secure=secure)
    return _Target(url, props, csrf, form, cookie, secure)


def _props_response(target: _Target, status: int | None) -> HttpResponse:
    """The props-only answer: the state of the page as JSON, with no render."""
    page = {"url": target.url, "props": dict(target.props)}
    state = veneer.page_state(page, target.csrf, target.form)
    answer = veneer.props_answer(state, status, DjangoJSONEncoder)
    response = HttpResponse(answer.body, status=answer.status)
    _copy_headers(response, answer.headers)
    return response


def _render_page(request: HttpRequest, target: _Target) -> veneer.Page:
    config = veneer_settings()
    try:
        return veneer.render_page(
            client.from_settings(),
            target.url,
            target.props,
            headers=veneer.forwarded_headers(request.headers, config["FORWARD_HEADERS"]),
            fallback=config["FALLBACK"],
            logger=logger,
            csrf=target.csrf,
            form=target.form,
        )
    except veneer.UnsafeRedirect as error:
        raise DisallowedRedirect(str(error)) from error


def _copy_headers(response: HttpResponse, headers: Mapping[str, str]) -> None:
    for name, value in headers.items():
        response[name] = value


def _delete_form_cookie(response: HttpResponse, target: _Target) -> HttpResponse:
    if not has_form_cookie(target.cookie, secure=target.secure):
        return response
    delete = form_cookie_delete(secure=target.secure)
    if response.has_header("Set-Cookie"):
        # The render result has a Set-Cookie header, and a Django response holds one value for
        # each header. Django sends the cookies of `response.cookies` in headers of their own.
        response.cookies.load(delete)
    else:
        # A raw Set-Cookie header: `delete_cookie()` adds `expires` and changes the order.
        response["Set-Cookie"] = delete
    return response


def island(
    request: HttpRequest,
    name: str,
    props: Mapping[str, Any] | None = None,
) -> SafeString:
    """Renders one island with the sidecar, and returns its markup as safe HTML for a template.

    - `name` is the name of the island in the sidecar module, for example `"PostCard"`. It must
      match `ISLAND_NAME`.
    - `props` is a mapping: the args of the component. `DjangoJSONEncoder` encodes it. The props
      are public in the page source.

    The sidecar gets the `FORWARD_HEADERS` of the request. When the sidecar is not available and
    `FALLBACK` is true, the markup has an empty body and a warning goes to the logger
    `veneer_django`: the island then renders in the browser only. When the sidecar refuses the
    request (4xx), for example for an unknown island, `RenderError` goes up.
    """
    config = veneer_settings()
    html = veneer.render_island(
        client.from_settings(),
        name,
        props,
        headers=veneer.forwarded_headers(request.headers, config["FORWARD_HEADERS"]),
        fallback=config["FALLBACK"],
        logger=logger,
    )
    return mark_safe(html)


@dataclass(frozen=True)
class _Layout:
    """How to write one HTML page: the template, its context and the status."""

    template_name: str
    context: Mapping[str, Any] | None
    status: int


def _page_response(request: HttpRequest, page: veneer.Page, layout: _Layout) -> HttpResponse:
    values = {
        **(layout.context or {}),
        "veneer_head": mark_safe(page.head),
        "veneer_body": mark_safe(page.body),
        "veneer_state": state_script(page.state),
    }
    response = shortcuts.render(request, layout.template_name, values, status=layout.status)
    _copy_headers(response, veneer.response_headers(page))
    # https://docs.djangoproject.com/en/stable/ref/utils/#django.utils.cache.patch_vary_headers
    patch_vary_headers(response, ("Accept",))
    return response
