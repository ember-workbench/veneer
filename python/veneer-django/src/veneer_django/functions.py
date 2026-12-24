"""Server functions on Django: `@veneer_django.function`, `veneer_django.refresh(request)` and
`veneer_django.functions_view`.

```python
@veneer_django.function
def create_comment(request, args: NewComment) -> CommentOut:
    veneer_django.refresh(request)
    return CommentOut(...)

urlpatterns = [path("_veneer/fn/<str:name>", veneer_django.functions_view)]
```

The core package (`veneer.functions`) does the checks and the answers. This module adds the
CSRF check of Django. A function of the JS manifest (the setting
`VENEER["JS_FUNCTIONS_MANIFEST"]`) goes to the sidecar, with the context of
`VENEER["FUNCTION_CONTEXT"]`. The app config imports the `functions` module of each installed
app, so `manage.py veneer_functions` and the view know each function.
"""

from __future__ import annotations

from typing import Any

from django.conf import settings
from django.core.serializers.json import DjangoJSONEncoder
from django.http import HttpRequest, HttpResponse, HttpResponseNotAllowed
from django.middleware.csrf import CsrfViewMiddleware
from django.utils.module_loading import import_string
from django.views.decorators.csrf import csrf_exempt
from veneer import Client
from veneer import functions as fn
from veneer.functions import Functions
from veneer.functions.form import is_form, last_text

from .conf import veneer_settings

#: The server functions of the Django project.
registry = Functions()
function = registry.function
refresh = registry.refresh


#: The CSRF field of a Django form, as `{% csrf_token %}` writes it.
#: See https://docs.djangoproject.com/en/stable/ref/csrf/#how-it-works.
CSRF_FIELD = "csrfmiddlewaretoken"


def _csrf_passes(request: HttpRequest, token: str | None = None) -> bool:
    """The checks of `CsrfViewMiddleware`: the Origin, when present (or the Referer of an HTTPS
    request with no Origin), then the token: `token`, else the `X-CSRF-Token` header. The test
    client of Django turns them off, as for each view, unless
    `Client(enforce_csrf_checks=True)`. See
    https://docs.djangoproject.com/en/stable/ref/csrf/#how-it-works.

    The view reads the body before this check, so `request.POST` is empty
    (`HttpRequest._load_post_and_files` in django/http/request.py), and `_check_token` in
    django/middleware/csrf.py reads the token from `CSRF_HEADER_NAME`.
    """
    if token is None:
        token = request.META.get("HTTP_X_CSRF_TOKEN", "")
    request.META[settings.CSRF_HEADER_NAME] = token
    return (
        CsrfViewMiddleware(lambda request: HttpResponse()).process_view(request, None, (), {})
        is None
    )


def _response(answer: fn.Answer) -> HttpResponse:
    response = HttpResponse(answer.body, status=answer.status)
    # A raw Set-Cookie header: `set_cookie()` writes the attributes in a different order.
    for name, value in answer.headers:
        response[name] = value
    return response


@csrf_exempt  # The view does the CSRF check, so it answers JSON on a refusal.
def functions_view(request: HttpRequest, name: str) -> HttpResponse:
    """Serves `POST <prefix>/<name>`: the Origin and the CSRF token (403), the declared name
    (404), the content type (415), the size (413), the body (400), the args (422), then the
    function, with the request and its args.
    """
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if is_form(request.META.get("CONTENT_TYPE")):
        return _response(_form_post(request, name))
    if not _csrf_passes(request):
        return _response(fn.FORBIDDEN)
    entry = fn.lookup(registry, name, request.META.get("CONTENT_TYPE"))
    if isinstance(entry, fn.Answer):
        return _response(entry)
    args: Any = fn.read_args(entry, fn.read_limited(request.read))
    if isinstance(args, fn.Answer):
        return _response(args)
    return _response(_run(entry, args, request))


def _run(entry: fn.Entry, args: Any, request: HttpRequest) -> fn.Answer:
    if entry.runtime == "js":
        return _forward(entry, args, request)
    return fn.run(entry, request, args)


def _form_post(request: HttpRequest, name: str) -> fn.Answer:
    """A form post: the size (413), the form body (400), the Origin and the CSRF token (403: the
    `X-CSRF-Token` header, else the last `csrfmiddlewaretoken` field), the declared name (404),
    the args of the fields (422), then the function. With `Veneer-Function: 1`, the JSON answer
    of a call; else 303 to the `_veneer_return` path, with the `veneer-form` cookie on a 422 or
    a 500.
    """
    fields = fn.form_fields(fn.read_limited(request.read))
    if isinstance(fields, fn.Answer):
        return fields
    if not _csrf_passes(request, _form_token(request, fields)):
        return fn.FORBIDDEN
    entry = fn.form_entry(registry, name)
    if isinstance(entry, fn.Answer):
        return entry
    answer = _form_run(entry, fields, request)
    js = request.META.get("HTTP_VENEER_FUNCTION") == "1"
    return fn.form_answer(
        entry, fields, answer, js=js, secure=request.is_secure(), csrf_field=CSRF_FIELD
    )


def _form_token(request: HttpRequest, fields: Any) -> str:
    return request.META.get("HTTP_X_CSRF_TOKEN") or last_text(fields, CSRF_FIELD) or ""


def _form_run(entry: fn.Entry, fields: Any, request: HttpRequest) -> fn.Answer:
    args = fn.read_form_args(entry, fields, CSRF_FIELD)
    return args if isinstance(args, fn.Answer) else _run(entry, args, request)


def _forward(entry: fn.Entry, args: Any, request: HttpRequest) -> fn.Answer:
    """Sends a call of a JS function to the sidecar of the setting `VENEER`."""
    config = veneer_settings()
    client = Client(
        config["SIDECAR_URL"],
        timeout=config["FUNCTION_TIMEOUT"],
        encoder=DjangoJSONEncoder,
        token=config["TOKEN"],
    )
    return fn.forward(client, entry, args, _context(config["FUNCTION_CONTEXT"]), request)


def _context(setting: Any) -> Any:
    """The context callback of the setting. A dotted path is imported in the callback, so a bad
    path gives 500 and a log line, as a bad context does.
    """
    if not isinstance(setting, str):
        return setting

    def imported(request: HttpRequest) -> Any:
        return import_string(setting)(request)

    return imported
