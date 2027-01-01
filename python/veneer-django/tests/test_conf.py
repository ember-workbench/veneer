import pytest
from django.core.exceptions import ImproperlyConfigured
from django.views.debug import SafeExceptionReporterFilter

from veneer_django.conf import veneer_settings


def test_the_defaults(monkeypatch):
    monkeypatch.delenv("VENEER_URL", raising=False)
    monkeypatch.delenv("VENEER_TOKEN", raising=False)
    assert veneer_settings() == {
        "SIDECAR_URL": "http://127.0.0.1:4300",
        "TOKEN": None,
        "TIMEOUT": 2,
        "FORWARD_HEADERS": ["accept-language"],
        "FALLBACK": True,
        "TEMPLATE": "veneer/page.html",
        "JS_FUNCTIONS_MANIFEST": None,
        "FUNCTION_CONTEXT": None,
        "FUNCTION_TIMEOUT": 12,
    }


def test_the_env_var_veneer_url_sets_the_default_sidecar_url(monkeypatch):
    monkeypatch.setenv("VENEER_URL", "http://10.0.0.5:4300")
    assert veneer_settings()["SIDECAR_URL"] == "http://10.0.0.5:4300"


def test_the_env_var_veneer_token_sets_the_default_token(monkeypatch, settings):
    monkeypatch.setenv("VENEER_TOKEN", "env-token-0123456789abcdef0123456789")
    assert veneer_settings()["TOKEN"] == "env-token-0123456789abcdef0123456789"
    monkeypatch.setenv("VENEER_TOKEN", "")
    assert veneer_settings()["TOKEN"] is None
    settings.VENEER = {"TOKEN": "a-token-0123456789abcdef0123456789"}
    assert veneer_settings()["TOKEN"] == "a-token-0123456789abcdef0123456789"


def test_the_setting_veneer_merges_with_the_defaults(monkeypatch, settings):
    monkeypatch.setenv("VENEER_URL", "http://10.0.0.5:4300")
    settings.VENEER = {"SIDECAR_URL": "http://127.0.0.1:9000", "TIMEOUT": 0.5}
    values = veneer_settings()
    assert values["SIDECAR_URL"] == "http://127.0.0.1:9000"
    assert values["TIMEOUT"] == 0.5
    assert values["FALLBACK"] is True
    assert values["FORWARD_HEADERS"] == ["accept-language"]


def test_an_unknown_key_is_an_error(settings):
    settings.VENEER = {"SIDECAR_ULR": "http://127.0.0.1:9000"}
    with pytest.raises(ImproperlyConfigured, match="SIDECAR_ULR"):
        veneer_settings()


def test_the_debug_page_of_django_hides_the_token(monkeypatch, settings):
    # Django hides a setting by its key. The key comes from the package, not from this test: the
    # settings of the package have the token of the env var.
    token = "a-secret-token-0123456789abcdef0123"
    monkeypatch.setenv("VENEER_TOKEN", token)
    settings.VENEER = veneer_settings()
    assert token in repr(settings.VENEER)
    safe = SafeExceptionReporterFilter().get_safe_settings()
    assert safe["VENEER"].keys() == settings.VENEER.keys()
    assert token not in repr(safe["VENEER"])
