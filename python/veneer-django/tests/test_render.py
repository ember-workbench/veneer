"""`veneer_django.render()` with a RequestFactory request and the fake sidecar of conftest.py."""

import datetime
import json
import logging
import types

import pytest
from django.core.exceptions import DisallowedRedirect
from django.http import Http404, HttpResponseRedirect

import veneer_django
from veneer_django import RenderError, Unavailable, state_script


@pytest.fixture
def veneer(settings, sidecar):
    settings.VENEER = {"SIDECAR_URL": sidecar.url, "TIMEOUT": 1}
    return settings.VENEER


FALLBACK_STATE = {"url": "/", "props": {"a": 1}}


def page(response):
    return response.content.decode("utf-8")


def test_success_renders_the_page_with_the_head_the_body_and_the_state(
    veneer, sidecar, rf, csrf_token
):
    result = sidecar.answer_result()
    response = veneer_django.render(rf.get("/posts/1"), {"post": {"id": 1, "title": "Post 1"}})
    assert response.status_code == 200
    assert response["Content-Type"] == "text/html; charset=utf-8"
    html = page(response)
    head = html[html.index("<head>") : html.index("</head>")]
    assert result["head"] in head
    assert f'<div id="veneer-root">{result["body"]}</div>' in html
    state = {**result["state"], "csrf": csrf_token, "csrfField": "csrfmiddlewaretoken"}
    assert state_script(state) in html
    assert html.index("veneer-root") < html.index('id="veneer-state"') < html.index("</body>")


def test_the_request_has_the_full_path_the_props_and_the_csrf_field(
    veneer, sidecar, rf, csrf_token
):
    sidecar.answer_result()
    veneer_django.render(rf.get("/posts/1", {"tab": "comments"}), {"post": {"id": 1}})
    assert sidecar.requests[0].json() == {
        "url": "/posts/1?tab=comments",
        "headers": {},
        "props": {"post": {"id": 1}},
        "csrf": {"field": "csrfmiddlewaretoken", "token": csrf_token},
    }


def test_no_props_sends_an_empty_object(veneer, sidecar, rf):
    sidecar.answer_result()
    veneer_django.render(rf.get("/"))
    assert sidecar.requests[0].json()["props"] == {}


def test_props_that_are_not_a_mapping_are_an_error(veneer, sidecar, rf):
    with pytest.raises(TypeError):
        veneer_django.render(rf.get("/"), ["post"])
    assert sidecar.requests == []


def test_a_redirect_of_the_sidecar_gives_a_redirect(veneer, sidecar, rf):
    sidecar.answer_result(
        status=302,
        head="",
        body="",
        headers={"location": "/posts/2"},
        state={"url": "/posts/2", "props": {}},
    )
    response = veneer_django.render(rf.get("/posts/old"))
    assert isinstance(response, HttpResponseRedirect)
    assert response.status_code == 302
    assert response["Location"] == "/posts/2"


@pytest.mark.parametrize(
    "location",
    [
        "//evil.example/x",
        "https://evil.example/",
        "/\\evil.example",
        "evil.example",
        "/a b",
        "/a\nb",
        "",
    ],
)
def test_a_redirect_to_a_location_that_is_not_a_path_is_refused(veneer, sidecar, rf, location):
    sidecar.answer_result(status=302, head="", body="", headers={"location": location})
    with pytest.raises(DisallowedRedirect):
        veneer_django.render(rf.get("/posts/old"))


def test_a_404_status_of_the_sidecar_gives_a_404_page(veneer, sidecar, rf):
    result = sidecar.answer_result(status=404, head="", body="<main><h1>Not found</h1></main>")
    response = veneer_django.render(rf.get("/nothing"))
    assert response.status_code == 404
    assert result["body"] in page(response)


def test_the_status_argument_replaces_the_status_of_the_sidecar(veneer, sidecar, rf):
    sidecar.answer_result(status=200)
    assert veneer_django.render(rf.get("/posts/9"), status=404).status_code == 404


def test_the_headers_of_the_result_go_into_the_response(veneer, sidecar, rf):
    sidecar.answer_result(headers={"cache-control": "no-store"})
    assert veneer_django.render(rf.get("/"))["Cache-Control"] == "no-store"


def test_the_headers_of_the_body_of_the_result_do_not_go_into_the_response(veneer, sidecar, rf):
    sidecar.answer_result(headers={"content-length": "5", "content-type": "text/plain"})
    response = veneer_django.render(rf.get("/"))
    assert response["Content-Type"] == "text/html; charset=utf-8"
    assert not response.has_header("Content-Length")


def test_the_headers_of_the_body_of_a_redirect_do_not_go_into_the_response(veneer, sidecar, rf):
    headers = {"location": "/posts/2", "content-length": "5", "x-reason": "moved"}
    sidecar.answer_result(status=302, head="", body="", headers=headers)
    response = veneer_django.render(rf.get("/posts/old"))
    assert response["X-Reason"] == "moved"
    assert not response.has_header("Content-Length")


def test_the_props_answer_encodes_a_date(veneer, sidecar, rf):
    request = rf.get("/", headers={"accept": "application/vnd.veneer.props+json"})
    response = veneer_django.render(request, {"day": datetime.date(2026, 12, 24)})
    assert json.loads(response.content)["props"] == {"day": "2026-12-24"}


def test_only_the_forward_headers_go_to_the_sidecar(veneer, sidecar, rf):
    sidecar.answer_result()
    request = rf.get(
        "/",
        HTTP_ACCEPT_LANGUAGE="fr-CA",
        HTTP_COOKIE="sessionid=secret",
        HTTP_AUTHORIZATION="Bearer secret",
        HTTP_X_REQUEST_ID="abc",
    )
    veneer_django.render(request)
    assert sidecar.requests[0].json()["headers"] == {"accept-language": "fr-CA"}


def test_the_forward_headers_setting_adds_headers_in_lower_case(settings, sidecar, rf):
    settings.VENEER = {
        "SIDECAR_URL": sidecar.url,
        "FORWARD_HEADERS": ["Accept-Language", "X-Request-Id"],
    }
    sidecar.answer_result()
    request = rf.get("/", HTTP_COOKIE="sessionid=secret", HTTP_X_REQUEST_ID="abc")
    veneer_django.render(request)
    assert sidecar.requests[0].json()["headers"] == {"x-request-id": "abc"}


def test_template_name_and_context(veneer, sidecar, rf):
    result = sidecar.answer_result()
    response = veneer_django.render(
        rf.get("/"),
        template_name="custom.html",
        context={"user_name": "Ana", "veneer_body": "the context cannot replace this"},
    )
    html = page(response)
    head = html[html.index("<head>") : html.index("</head>")]
    assert result["head"] in head
    assert 'href="/app.css"' in head
    assert '<script src="/app.js"></script>' in html
    assert '<p class="user">Ana</p>' in html
    assert f'<div id="veneer-root">{result["body"]}</div>' in html
    assert "the context cannot replace this" not in html


def test_the_template_setting(settings, sidecar, rf):
    settings.VENEER = {"SIDECAR_URL": sidecar.url, "TEMPLATE": "custom.html"}
    sidecar.answer_result()
    assert "/app.js" in page(veneer_django.render(rf.get("/")))


def test_a_url_that_is_not_a_path_on_this_site_is_not_found(veneer, sidecar, rf):
    request = rf.get("/")
    request.path = "//evil.example/x"
    with pytest.raises(Http404):
        veneer_django.render(request)
    assert sidecar.requests == []


def test_a_render_error_is_not_a_fallback(veneer, sidecar, rf):
    sidecar.answer_json(400, {"error": "props must be an object"})
    with pytest.raises(RenderError, match="props must be an object"):
        veneer_django.render(rf.get("/"))


def test_a_401_is_a_render_error_and_not_a_fallback(settings, sidecar, rf):
    settings.VENEER = {"SIDECAR_URL": sidecar.url, "TIMEOUT": 1}
    sidecar.answer_json(401, {"error": "unauthorized"})
    with pytest.raises(RenderError, match="the client has no token") as raised:
        veneer_django.render(rf.get("/"))
    assert raised.value.status == 401


def test_the_warning_of_the_fallback_does_not_have_the_token(settings, refused_url, rf, caplog):
    token = "django-test-token-0123456789abcdef0123"
    settings.VENEER = {"SIDECAR_URL": refused_url, "TOKEN": token}
    with caplog.at_level(logging.WARNING, logger="veneer_django"):
        veneer_django.render(rf.get("/posts/1"))
        veneer_django.island(rf.get("/posts/1"), "PostCard")
    assert len(caplog.records) == 2
    assert token not in caplog.text


@pytest.fixture
def no_sidecar(settings, refused_url):
    settings.VENEER = {"SIDECAR_URL": refused_url}
    return settings.VENEER


def test_fallback_renders_an_empty_root_and_the_state(no_sidecar, rf, caplog, csrf_token):
    props = {"post": {"id": 1, "title": "Post 1"}}
    with caplog.at_level(logging.WARNING, logger="veneer_django"):
        response = veneer_django.render(rf.get("/posts/1", {"tab": "comments"}), props)
    assert response.status_code == 200
    html = page(response)
    assert '<div id="veneer-root"></div>' in html
    state = {"url": "/posts/1?tab=comments", "props": props, "csrf": csrf_token}
    state["csrfField"] = "csrfmiddlewaretoken"
    assert state_script(state) in html
    [record] = caplog.records
    assert record.levelno == logging.WARNING
    assert record.name == "veneer_django"
    assert "browser" in record.getMessage()


def test_fallback_keeps_the_status_argument(no_sidecar, rf):
    assert veneer_django.render(rf.get("/posts/9"), status=404).status_code == 404


def test_fallback_on_a_500_of_the_sidecar(veneer, sidecar, rf, csrf_token):
    sidecar.answer_json(500, {"error": "the render failed"})
    response = veneer_django.render(rf.get("/"), {"a": 1})
    assert response.status_code == 200
    assert state_script(
        FALLBACK_STATE | {"csrf": csrf_token, "csrfField": "csrfmiddlewaretoken"}
    ) in page(response)


def test_without_fallback_unavailable_goes_up(settings, refused_url, rf):
    settings.VENEER = {"SIDECAR_URL": refused_url, "FALLBACK": False}
    with pytest.raises(Unavailable):
        veneer_django.render(rf.get("/"))


def test_fallback_with_props_that_are_a_mapping_but_not_a_dict(no_sidecar, rf, csrf_token):
    props = types.MappingProxyType({"a": 1})
    response = veneer_django.render(rf.get("/"), props)
    assert state_script(
        FALLBACK_STATE | {"csrf": csrf_token, "csrfField": "csrfmiddlewaretoken"}
    ) in page(response)
