"""The form post of a server form on Django: the shared fixture of @veneer-ts/ssr through the test
client with the CSRF checks on, and the form state in a page render.

The fixture is packages/ssr/tests/fixtures/form-calls.json. Django checks the CSRF token, so it
runs the cases of the kind "all" or "csrf". The fixture has the CSRF field of Rails,
`authenticity_token`; the test changes it to the field of Django, `csrfmiddlewaretoken`. The env
var VENEER_ROOT sets the root of the monorepo.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
from django.conf import settings as django_settings
from django.middleware.csrf import get_token
from django.test import Client
from django.urls import path
from test_functions import urlpatterns as function_urls
from veneer.functions.form import FORM_COOKIE_DELETE, FORM_COOKIE_DELETE_HTTPS

import veneer_django

ROOT = Path(os.environ.get("VENEER_ROOT") or Path(__file__).resolve().parents[3])
FIXTURE = json.loads(
    (ROOT / "packages" / "ssr" / "tests" / "fixtures" / "form-calls.json").read_text("utf-8")
)
CASES = [case for case in FIXTURE["cases"] if case["hosts"] in ("all", "csrf")]
FIELD = "csrfmiddlewaretoken"
COOKIE = FIXTURE["pageCookie"][0]["cookie"]
FORM = FIXTURE["pageCookie"][0]["form"]


def page(request: Any, rest: str) -> Any:
    return veneer_django.render(request, {"a": 1})


urlpatterns = [*function_urls, path("<path:rest>", page)]


@pytest.fixture
def client(settings, rf):
    settings.ROOT_URLCONF = __name__
    settings.ALLOWED_HOSTS = ["app.test"]
    client = Client(enforce_csrf_checks=True)
    # The token of a page of this session, and its secret in the CSRF cookie.
    page = rf.get("/")
    client.token = get_token(page)
    client.cookies[django_settings.CSRF_COOKIE_NAME] = page.META["CSRF_COOKIE"]
    return client


def test_the_fixture_has_cases_of_each_kind():
    assert {case["hosts"] for case in CASES} == {"all", "csrf"}
    assert FIXTURE["csrfField"] == "authenticity_token"


def body_of(request: dict[str, Any], token: str) -> bytes:
    text = (
        request["body"]
        .replace("{csrfField}", f"{FIELD}={{csrf}}&")
        .replace(f"{FIXTURE['csrfField']}=", f"{FIELD}=")
        .replace("{csrf}", quote(token, safe=""))
    )
    return text.encode("utf-8").ljust(request.get("padTo", 0), b" ")


def post(client: Client, request: dict[str, Any], **extra: Any) -> Any:
    headers = {
        name: client.token if value == "{csrf}" else value
        for name, value in request["headers"].items()
        if name != "content-type"
    }
    return client.generic(
        request["method"],
        request["path"],
        body_of(request, client.token),
        headers=headers,
        CONTENT_TYPE=request["headers"].get("content-type", ""),
        **extra,
    )


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_each_case(client, case):
    response = post(client, case["request"], secure=case["request"].get("secure", False))
    expected = case["response"]
    assert response.status_code == expected["status"]
    assert response.content == expected["body"].encode("utf-8")
    for name, value in expected["headers"].items():
        assert response[name] == value
    if "set-cookie" not in expected["headers"]:
        assert not response.has_header("set-cookie")


# ---------- the form state in a page render ----------

STATE = re.compile(r'id="veneer-state">(.*?)</script>')


@pytest.fixture
def veneer(settings, sidecar, csrf_token):
    settings.VENEER = {"SIDECAR_URL": sidecar.url, "TIMEOUT": 1}


def test_a_page_sends_the_form_to_the_sidecar_puts_it_in_the_state_and_deletes_the_cookie(
    client, veneer, sidecar, csrf_token
):
    sidecar.answer_result()
    client.cookies["veneer-form"] = COOKIE.partition("=")[2]
    response = client.get("/posts/1", HTTP_HOST="app.test")
    sent = sidecar.requests[0].json()
    assert sent["csrf"] == {"field": FIELD, "token": csrf_token}
    assert sent["form"] == FORM
    state = json.loads(STATE.search(response.content.decode("utf-8")).group(1))
    assert list(state) == ["url", "props", "csrf", "csrfField", "form"]
    assert (state["csrfField"], state["form"]) == (FIELD, FORM)
    assert response["set-cookie"] == FORM_COOKIE_DELETE


def test_a_set_cookie_header_of_the_sidecar_stays(client, veneer, sidecar):
    sidecar.answer_result(headers={"set-cookie": "theme=dark; Path=/"})
    client.cookies["veneer-form"] = COOKIE.partition("=")[2]
    response = client.get("/posts/1", HTTP_HOST="app.test")
    assert response["set-cookie"] == "theme=dark; Path=/"
    # Django sends one Set-Cookie header for each of `response.cookies`.
    deleted = response.cookies["veneer-form"]
    assert (deleted.value, deleted["max-age"], deleted["path"]) == ("", "0", "/")
    assert deleted["httponly"] and deleted["samesite"] == "Lax"


def test_a_page_with_no_cookie_sends_no_form_and_deletes_nothing(client, veneer, sidecar):
    sidecar.answer_result()
    response = client.get("/posts/1", HTTP_HOST="app.test")
    assert "form" not in sidecar.requests[0].json()
    assert not response.has_header("set-cookie")


def test_the_props_answer_has_the_form_and_deletes_the_cookie(client, veneer, sidecar):
    client.cookies["veneer-form"] = COOKIE.partition("=")[2]
    accept = "application/vnd.veneer.props+json"
    response = client.get("/posts/1", HTTP_HOST="app.test", headers={"accept": accept})
    assert json.loads(response.content)["form"] == FORM
    assert response["set-cookie"] == FORM_COOKIE_DELETE
    assert sidecar.requests == []


ACCEPT = "application/vnd.veneer.props+json"


@pytest.mark.parametrize(
    ("name", "secure", "form", "delete"),
    [
        ("__Host-veneer-form", True, FORM, FORM_COOKIE_DELETE_HTTPS),
        ("veneer-form", True, None, None),
        ("__Host-veneer-form", False, None, None),
    ],
)
def test_a_page_reads_and_deletes_only_the_cookie_of_its_scheme(
    client, veneer, sidecar, name, secure, form, delete
):
    client.cookies[name] = COOKIE.partition("=")[2]
    headers = {"accept": ACCEPT}
    response = client.get("/posts/1", HTTP_HOST="app.test", headers=headers, secure=secure)
    assert json.loads(response.content).get("form") == form
    assert response.get("set-cookie") == delete
