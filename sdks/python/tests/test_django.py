"""What Vittas gets from each kind of request to a Django app, over WSGI and over ASGI."""

import asyncio
import functools
import gc
import json
import logging
import os
import re
import threading
import time
import weakref
from collections.abc import Callable, Iterator
from typing import Any

import django
import pytest
import wsgi
from asgi import ask, talk
from collector import Collector, Span
from compare import assert_same_answers

from vittas import flush, job
from vittas._core.step import current_step

JSON = {"content-type": "application/json"}
FORM = {"content-type": "application/x-www-form-urlencoded"}
# What every request of the shop goes through
AROUND = """
  add_time [middleware: MIDDLEWARE]
  Maintenance [middleware: MIDDLEWARE]
  stamp [middleware: MIDDLEWARE]"""
# Only there for the first request on a connection, or when something of Django took long because the machine is busy
BY_CHANCE = re.compile(r" +(connect|(Security|Session|Common|CsrfView|Authentication|GZip)Middleware(\.\w+)?) \[")

Trace = Callable[..., Span]
Apps = dict[str, Any]


@pytest.fixture(scope="module")
def apps(collector: Collector) -> Apps:
    os.environ["OTEL_EXPORTER_OTLP_ENDPOINT"] = collector.endpoint
    os.environ["OTEL_EXPORTER_OTLP_HEADERS"] = "x-vittas-key=key"
    from apps.django_shop.make import make_app

    logging.getLogger("shop").setLevel(logging.INFO)
    return {"wsgi": make_app("wsgi"), "asgi": make_app("asgi")}


@pytest.fixture(params=["wsgi", "asgi"])
def trace(request: pytest.FixtureRequest, apps: Apps, collector: Collector) -> Trace:
    """Sends one request, and gives what the receiver got for it."""
    app = apps[request.param]

    def send(*asked: Any) -> Span:
        flush()
        collector.clear()
        if request.param == "asgi":
            asyncio.run(ask(app, *asked))
        else:
            wsgi.ask(app, *asked)
        flush()
        (found,) = collector.traces()
        return found

    return send


def inside(trace: Span) -> str:
    """The steps after the middleware."""
    title, *steps = [line for line in trace.tree().splitlines() if not BY_CHANCE.match(line)]
    around = AROUND.splitlines()[1:]
    assert steps[: len(around)] == around, trace.tree()
    return "\n".join([title, *steps[len(around) :]])


def recorded(trace: Span) -> list[tuple[str, str, str]]:
    return [
        (span.name, error["exception.type"], error["exception.message"])
        for span in trace.walk()
        for error in span.errors
    ]


def test_a_request_is_named_after_its_route_and_says_how_it_ended(trace: Trace) -> None:
    request = trace("GET", "/orders/1/?token=secret")
    assert (request.name, request.kind, request.failed) == ("GET /orders/<int:order_id>/", "server", False)
    assert request.attributes == {
        "fw.name": "django",
        "fw.layer": "request",
        "fw.native": "HTTP request",
        "http.request.method": "GET",
        "http.route": "/orders/<int:order_id>/",
        "http.response.status_code": 200,
        "http.response.body.size": 27,
        "server.address": "shop.test",
        "url.path": "/orders/:id/",
        "url.scheme": "http",
    }


@pytest.mark.parametrize(
    ("path", "name"),
    [
        ("/", "GET /"),
        ("/reports/2025/sales/", "GET /reports/<year>/"),
        ("/api/orders/", "GET /api/orders/"),
        ("/api/orders/1/", "GET /api/orders/<pk>/"),
        ("/ninja/orders/1", "GET /ninja/orders/<int:order_id>"),
        # Nothing took these, so they have no route
        ("/none/", "GET"),
        ("/orders/1", "GET"),
    ],
)
def test_a_route_is_written_like_the_app_wrote_it(trace: Trace, path: str, name: str) -> None:
    assert trace("GET", path).name == name


def test_a_request_that_middleware_answers_still_has_its_route(trace: Trace) -> None:
    request = trace("GET", "/orders/1/", b"", {"x-closed": "1"})
    assert (request.name, request["http.response.status_code"]) == ("GET /orders/<int:order_id>/", 503)
    assert request.tree().splitlines()[1:] == AROUND.splitlines()[1:3]


def test_each_part_of_a_request_is_a_step(trace: Trace) -> None:
    request = trace("GET", "/orders/1/")
    assert (
        inside(request)
        == """\
GET /orders/<int:order_id>/ [request: HTTP request]
  show_order [handler: view]
    OrderService.find [provider: service method]
      SELECT django_shop_order [db: Django ORM]"""
    )
    assert request.step("show_order")["fw.module"] == "apps.django_shop.views"
    query = request.step("SELECT django_shop_order")
    assert query.kind == "client"
    assert (query["db.system.name"], query["db.namespace"]) == ("sqlite", "shop.sqlite3")
    assert query["db.query.text"].endswith('WHERE "django_shop_order"."id" = %s LIMIT ?')


def test_what_middleware_does_after_the_view_is_a_step_of_its_own(trace: Trace) -> None:
    request = trace("GET", "/", b"", {"x-slow": "1"})
    assert request.children[-1].name == "add_time after next()"
    assert request.children[-1].ms > 20
    assert request.step("add_time").ms < 20


def test_who_answered_instead_of_the_view_shows_up(trace: Trace) -> None:
    assert "Maintenance.process_view [middleware" in trace("GET", "/", b"", {"x-moved": "1"}).tree()
    rejected = trace("POST", "/protected/a/")
    assert "CsrfViewMiddleware.process_view [guard: MIDDLEWARE]" in rejected.tree()
    assert not any(span.failed for span in rejected.walk())


@pytest.mark.parametrize(
    ("path", "view", "guard"),
    [
        ("/account/", "account [handler: view]", "login_required [guard: @user_passes_test]"),
        ("/close/", "close [handler: view]", "permission_required [guard: @user_passes_test]"),
        ("/ledger/", "ledger [handler: view]", "is_owner [guard: @user_passes_test]"),
        ("/cart/", "Cart.get [handler: class-based view]", "Cart [guard: AccessMixin]"),
    ],
)
def test_what_keeps_a_user_out_of_a_view_is_a_guard(trace: Trace, path: str, view: str, guard: str) -> None:
    request = trace("GET", path)
    assert inside(request).splitlines()[1:] == [f"  {view}", f"    {guard}"]
    assert not any(span.failed for span in request.walk())


def test_a_class_with_views_is_named_with_the_method(trace: Trace) -> None:
    assert trace("GET", "/shelves/a/").step("Shelf.get").layer == "handler"
    assert trace("HEAD", "/shelves/a/").step("Shelf.get").layer == "handler"
    # The caller can send any word as a method
    assert trace("PURGE", "/shelves/a/").step("Shelf").layer == "handler"


def test_an_exception_is_recorded_once_where_it_was_raised(trace: Trace, collector: Collector) -> None:
    request = trace("GET", "/orders/500/")
    assert (
        inside(request)
        == """\
GET /orders/<int:order_id>/ [request: HTTP request] !
  show_order [handler: view] !
    OrderService.find [provider: service method] !
  failed [middleware: handler500]"""
    )
    assert recorded(request) == [("OrderService.find", "RuntimeError", "the shelf broke")]
    stack = request.step("OrderService.find").errors[0]["exception.stacktrace"].splitlines()
    assert stack[-1] == "RuntimeError: the shelf broke"
    # Django and the SDK are around it, and the last place in the app comes last
    assert "apps/django_shop/services.py" in stack[-2]
    assert any("apps/django_shop/views.py" in line for line in stack)
    assert not any("vittas/_" in line for line in stack)


def test_what_the_caller_did_wrong_is_no_failure(trace: Trace) -> None:
    for path, kind in [
        ("/orders/9/", "apps.django_shop.models.Order.DoesNotExist"),
        ("/forbidden/", "django.core.exceptions.PermissionDenied"),
        ("/suspect/", "django.core.exceptions.SuspiciousOperation"),
        ("/none/", "django.urls.exceptions.Resolver404"),
        # Django makes a redirect from the exception
        ("/orders/1", "django.urls.exceptions.Resolver404"),
    ]:
        request = trace("GET", path)
        assert request["error.type"] == kind
        assert recorded(request) == []
        assert not any(span.failed for span in request.walk())


@pytest.mark.parametrize(
    ("path", "step", "message"),
    [
        ("/crash/", "crash", "the kettle broke"),
        ("/async-crash/", "crash_async", "the async kettle broke"),
        ("/late/", "late", "the kitchen is slow"),
        ("/broken-page/", "render view", "the page broke"),
        ("/taken/", "INSERT django_shop_order", "UNIQUE constraint failed: django_shop_order.email"),
        ("/check/", "check", "1 validation error\namount: wrong"),
        ("/stream/?broken", "write response", "the pot is empty"),
        (
            "/wrong-letter/",
            "GET /wrong-letter/",
            "'ascii' codec can't encode character '\\xe9' in position 3: ordinal not in range(128)",
        ),
        ("/async-stream/?broken", "write response", "the pot is empty"),
        (
            "/nothing/",
            "GET /nothing/",
            "The view apps.django_shop.views.nothing didn't return an HttpResponse object. It returned None instead.",
        ),
    ],
)
def test_a_failure_belongs_to_the_step_that_it_happened_in(trace: Trace, path: str, step: str, message: str) -> None:
    request = trace("GET", path)
    assert request.failed
    assert [(name, text) for name, _, text in recorded(request)] == [(step, message)]


def test_a_middleware_that_fails_is_the_one_with_the_exception(trace: Trace) -> None:
    request = trace("GET", "/", b"", {"x-broken": "1"})
    assert recorded(request) == [("Maintenance", "RuntimeError", "the middleware broke")]


def test_a_form_says_which_fields_are_wrong_and_never_the_value(trace: Trace) -> None:
    request = trace("POST", "/orders/", b"product=a very long name&amount=99", FORM)
    assert not any(span.failed for span in request.walk())
    assert request.step("OrderForm (body)")["fw.invalid"] == "product: max_length\namount: too_many"


def test_a_transaction_shows_how_it_ended(trace: Trace) -> None:
    placed = trace("POST", "/orders/", b"product=tea&amount=2", FORM)
    assert [step.name for step in placed.step("place_order").children][-3:] == [
        "BEGIN",
        "INSERT django_shop_order",
        "COMMIT",
    ]
    lost = trace("POST", "/orders/", b"product=lost&amount=2", FORM)
    assert [step.name for step in lost.step("place_order").children][-2:] == ["tell_kitchen", "ROLLBACK"]
    assert recorded(lost) == [("tell_kitchen", "RuntimeError", "the kitchen is closed")]


def test_values_in_a_query_are_not_sent(trace: Trace) -> None:
    query = trace("GET", "/raw/").step("SELECT django_shop_order")
    assert query["db.query.text"] == "SELECT product FROM django_shop_order WHERE email = ? AND id > %s"


def test_work_of_a_streamed_answer_belongs_to_its_request(trace: Trace) -> None:
    request = trace("GET", "/stream/")
    assert request["http.response.body.size"] == len(b"one two three")
    write = request.step("write response")
    assert write.children[-1].name == "SELECT django_shop_order"
    assert (request.kind, write.kind) == ("server", "internal")


def test_rest_framework_shows_guards_and_serializers(trace: Trace) -> None:
    listed = trace("GET", "/api/orders/1/")
    assert (
        inside(listed)
        == """\
GET /api/orders/<pk>/ [request: HTTP request]
  Key [guard: authentication class]
  Slowly [guard: throttle class]
  OrderViewSet.retrieve [handler: view set]
    SELECT django_shop_order [db: Django ORM]
    IsOwner [guard: permission class]
    OrderSerializer (response) [pipe: serializer]
      SELECT django_shop_order [db: Django ORM]"""
    )
    rejected = trace("DELETE", "/api/orders/1/", b"", {"x-key": "guest"})
    assert inside(rejected).splitlines()[1:] == [
        "  Key [guard: authentication class]",
        "  IsAdmin [guard: permission class]",
        "  answer_problem [middleware: EXCEPTION_HANDLER]",
    ]
    assert "IsAuthenticated [guard: permission class]" in trace("GET", "/api/status/").tree()


def test_rest_framework_says_which_fields_are_wrong(trace: Trace) -> None:
    request = trace("POST", "/api/orders/", b'{"product":"tea","amount":99}', JSON)
    assert request.step("OrderSerializer (body)")["fw.invalid"] == "amount: too_many"
    many = trace("POST", "/api/check/", b'[{"product":"tea","amount":"many"}]', JSON)
    assert many.step("list[OrderSerializer] (body)")["fw.invalid"] == "*.amount: invalid"
    assert trace("POST", "/api/orders/", b"{", JSON).step("parse body")["fw.invalid"] == "parse_error"


@pytest.mark.parametrize("path", ["/api/shelf/", "/api/shelf/?raise"])
def test_names_that_the_caller_chose_are_not_shown_as_fields(trace: Trace, path: str) -> None:
    shelf = {"amounts": {"somchai": "many"}, "orders": [{"product": "cup", "amount": 99}]}

    request = trace("POST", path, json.dumps(shelf).encode(), JSON)

    assert request.step("ShelfSerializer (body)")["fw.invalid"] == "amounts.*: invalid\norders.*.amount: too_many"
    assert "somchai" not in repr(request)


def test_a_failure_in_rest_framework_is_recorded_once(trace: Trace) -> None:
    assert recorded(trace("GET", "/api/check/")) == [("check_order", "RuntimeError", "the api broke")]


def test_ninja_shows_guards_and_the_input(trace: Trace) -> None:
    assert inside(trace("GET", "/ninja/orders/1")).splitlines()[1:] == [
        "  show [handler: operation]",
        "    SELECT django_shop_order [db: Django ORM]",
    ]
    rejected = trace("DELETE", "/ninja/orders/1").step("Token")
    assert (rejected.layer, rejected["error.type"], rejected.failed) == (
        "guard",
        "ninja.errors.AuthenticationError",
        False,
    )
    wrong = trace("POST", "/ninja/orders/", b'{"product":"tea","amount":"x"}', JSON).step("OrderIn (body)")
    assert (wrong.layer, wrong["fw.invalid"]) == ("pipe", "body.order.amount: int_parsing")
    assert "answer_sold_out [middleware: @api.exception_handler]" in trace("GET", "/ninja/orders/13").tree()


def test_a_failure_in_ninja_is_recorded_once(trace: Trace) -> None:
    assert recorded(trace("GET", "/ninja/orders/500")) == [("show", "RuntimeError", "the ninja broke")]
    broken = trace("DELETE", "/ninja/orders/1", b"", {"authorization": "Bearer broken"})
    assert recorded(broken) == [("Token", "RuntimeError", "the lock broke")]


def test_a_task_is_a_job_and_its_failure_is_not_the_one_of_the_request(trace: Trace) -> None:
    request = trace("GET", "/task/")
    good, bad = [span for span in request.walk() if span.name == "send_receipt"]
    assert (good.layer, good.failed, good.children[0].name) == ("job", False, "SELECT django_shop_order")
    assert (bad.layer, bad.failed, request.failed) == ("job", True, False)
    assert recorded(request) == [("send_receipt", "RuntimeError", "the printer broke")]


def test_logs_belong_to_the_step_that_wrote_them(trace: Trace, collector: Collector) -> None:
    request = trace("GET", "/orders/1/")
    (line,) = [line for line in collector.lines if line.logger == "shop"]
    assert (line.span, line.message) == (request.step("show_order").id, "Looking for order 1")


def test_a_trace_goes_on_from_another_service(trace: Trace) -> None:
    trace_id, span_id = "0af7651916cd43dd8448eb211c80319c", "b7ad6b7169203331"
    request = trace("GET", "/", b"", {"traceparent": f"00-{trace_id}-{span_id}-01"})
    assert (request.trace, request.parent) == (trace_id, span_id)


def test_the_next_request_of_a_thread_starts_a_trace_of_its_own(apps: Apps, collector: Collector) -> None:
    flush()
    collector.clear()
    for path in ("/", "/crash/", "/stream/?broken", "/"):
        wsgi.ask(apps["wsgi"], "GET", path)
    flush()
    assert len({request.trace for request in collector.traces()}) == 4


def test_every_message_of_a_consumer_is_a_job_next_to_the_request_that_opened_it(
    apps: Apps, collector: Collector
) -> None:
    from apps.django_shop.consumers import Chat, OldChat

    for app, kind, said in ((Chat.as_asgi(), "Chat", '"hello"'), (OldChat.as_asgi(), "OldChat", "hello")):
        flush()
        collector.clear()
        heard = asyncio.run(talk(app, "/chat", said))
        flush()
        assert [message["type"] for message in heard] == ["websocket.accept", "websocket.send"]
        opening, job = collector.traces()
        assert (opening.name, opening["http.response.status_code"], opening.failed) == ("GET", 101, False)
        assert opening["fw.answered_ms"] <= opening.ms
        assert opening.ended_at >= job.ended_at
        assert (job.name, job.layer, job.kind) == (f"{kind}.websocket_receive", "job", "consumer")
        assert job.children[-1].name == "SELECT django_shop_order"

    collector.clear()
    asyncio.run(talk(Chat.as_asgi(), "/chat", '"crash"'))
    flush()
    opening, job = collector.traces()
    assert recorded(job) == [("Chat.websocket_receive", "RuntimeError", "the chat broke")]
    assert not opening.failed


def test_a_caller_who_leaves_a_websocket_is_no_failure(apps: Apps, collector: Collector) -> None:
    from apps.django_shop.consumers import Chat, OldChat

    def broken_by(error: Exception, app: Any) -> Any:
        async def server(scope: Any, receive: Any, send: Any) -> None:
            async def tell(message: Any) -> None:
                if message["type"] == "websocket.send":
                    raise error
                await send(message)

            await app(scope, receive, tell)

        return server

    # Servers raise a kind of `OSError` for a caller who is gone, and other exceptions for mistakes of the app
    for error, is_failure in ((ConnectionResetError(), False), (RuntimeError("closed already"), True)):
        for app, said in ((Chat.as_asgi(), '"hello"'), (OldChat.as_asgi(), "hello")):
            flush()
            collector.clear()
            heard = asyncio.run(talk(broken_by(error, app), "/chat", said))
            flush()
            assert heard[-1].startswith(type(error).__name__)
            opening, job = collector.traces()
            assert not opening.failed
            assert job.failed == is_failure
            assert len(recorded(job)) == is_failure


def test_a_consumer_for_http_answers_one_request(apps: Apps, collector: Collector) -> None:
    from apps.django_shop.consumers import app

    trace_id, span_id = "ab" * 16, "cd" * 8

    def requested(body: bytes) -> Span:
        flush()
        collector.clear()
        headers = {"traceparent": f"00-{trace_id}-{span_id}-01"}
        # Servers hand over a long body in parts
        asyncio.run(ask(app, "POST", "/shops/tea/news/2/", body, headers, size_of_parts=2))
        flush()
        (found,) = collector.traces()
        return found

    request = requested(b"what is new")
    assert (request.trace, request.parent) == (trace_id, span_id)
    assert (request.name, request.kind) == ("POST /shops/<shop>/news/<int:page>/", "server")
    assert (request["http.response.status_code"], request.failed) == (200, False)
    # A part of the body is a step as well when it took long, such as when Python looks for circles meanwhile
    (step,) = [each for each in request.children if each.children]
    assert (step.name, step.layer) == ("News.http_request", "handler")
    assert [each.name for each in step.children] == ["SELECT django_shop_order"]

    request = requested(b"crash")
    assert (request["http.response.status_code"], request.failed) == (500, True)
    assert recorded(request) == [("News.http_request", "RuntimeError", "no news")]


def test_middleware_that_copies_the_name_of_the_next_one_keeps_its_own(apps: Apps, collector: Collector) -> None:
    from django.core.handlers.wsgi import WSGIHandler
    from django.test import override_settings

    names = ["choose_shop", "add_time", "choose_shop"]
    with override_settings(MIDDLEWARE=[f"apps.django_shop.middleware.{name}" for name in names]):
        app = WSGIHandler()
    flush()
    collector.clear()
    wsgi.ask(app, "GET", "/orders/1/")
    flush()
    (request,) = collector.traces()
    found = [step for step in request.children if step.layer == "middleware"]
    assert [step.name for step in found] == names
    assert {step["fw.module"] for step in found} == {"apps.django_shop.middleware"}


def test_a_request_that_the_app_makes_to_itself_does_not_change_the_one_around_it(trace: Trace) -> None:
    request = trace("GET", "/ask-itself/")
    assert (request.name, request["http.response.status_code"], request.failed) == ("GET /ask-itself/", 200, False)


def test_an_answer_that_several_requests_share_ends_each_of_them(apps: Apps, collector: Collector) -> None:
    flush()
    collector.clear()
    first = apps["wsgi"](wsgi.environ("GET", "/same/"), lambda *_: None)
    second = apps["wsgi"](wsgi.environ("GET", "/same/"), lambda *_: None)
    first.close()
    time.sleep(0.03)
    second.close()
    flush()
    assert sorted(request.ms > 30 for request in collector.traces()) == [False, True]


def test_the_view_is_looked_up_once(trace: Trace) -> None:
    from apps.django_shop.urls import NameConverter

    # `CommonMiddleware` looks for an address without a slash by itself
    for name, route in (("ann", "GET /people/<name:name>/"), ("nobody", "GET")):
        NameConverter.asked.clear()
        assert trace("GET", f"/people/{name}/").name == route
        assert NameConverter.asked == [name]


def test_views_that_make_their_own_request_have_all_steps(trace: Trace) -> None:
    assert inside(trace("GET", "/api/hours/")).splitlines()[1:] == ["  Hours.get [handler: API view]"]


def test_a_hook_that_another_library_replaced_is_still_a_step(trace: Trace) -> None:
    from apps.django_shop.middleware import Maintenance
    from django.core.handlers.wsgi import WSGIHandler

    hook = Maintenance(lambda _: None).process_view

    @functools.wraps(hook)
    def measured_by_others(*args: Any) -> Any:
        return hook(*args)

    measured_by_others.__self__ = hook.__self__  # type: ignore[attr-defined]
    adapted = WSGIHandler().adapt_method_mode(False, measured_by_others)
    assert adapted is not measured_by_others
    assert adapted.__self__ is hook.__self__


def test_a_stored_procedure_is_a_step(apps: Apps) -> None:
    from django.db import connection
    from django.db.backends.utils import CursorWrapper

    class Cursor:
        # SQLite has no procedures
        def callproc(self, name: str) -> str:
            step = current_step()
            assert step is not None
            return f"{step.options.name} {step.options.layer}"

    with job("close the books"):
        assert CursorWrapper(Cursor(), connection).callproc("close_books") == "CALL close_books db"


@pytest.fixture
def without_garbage_collection() -> Iterator[None]:
    gc.disable()
    yield
    gc.enable()


@pytest.mark.parametrize(
    ("kind", "path"),
    # Over ASGI, Django itself holds on to a request that crashed, and before version 6 to every one
    [("wsgi", "/crash/"), *[(kind, path) for kind in ("wsgi", "asgi") for path in ("/", "/signal/", "/stream/")]],
)
@pytest.mark.usefixtures("apps", "without_garbage_collection")
def test_a_request_is_let_go_when_it_has_ended(monkeypatch: pytest.MonkeyPatch, kind: str, path: str) -> None:
    """Python frees it at once, although a thread that it started goes on."""
    from django.core.handlers.asgi import ASGIHandler, ASGIRequest
    from django.core.handlers.wsgi import WSGIHandler, WSGIRequest
    from django.test import override_settings

    if kind == "asgi" and django.VERSION < (6,):
        pytest.skip("Django keeps every request until Python looks for circles")
    seen: list[weakref.ref[Any]] = []
    stop = threading.Event()
    request_class = WSGIRequest if kind == "wsgi" else ASGIRequest
    make = request_class.__init__

    def make_and_follow(self: Any, *args: Any) -> None:
        make(self, *args)
        seen.append(weakref.ref(self))
        threading.Thread(target=lambda: stop.wait(10)).start()

    monkeypatch.setattr(request_class, "__init__", make_and_follow)
    # Its lines hold the request, and pytest holds the lines
    monkeypatch.setattr(logging.getLogger("django.request"), "disabled", True)
    # The middleware for users makes a circle by itself
    with override_settings(MIDDLEWARE=[]):
        if kind == "wsgi":
            wsgi.ask(WSGIHandler(), "GET", path)
        else:
            asyncio.run(ask(ASGIHandler(), "GET", path))
    alive = [request() for request in seen]
    stop.set()
    assert alive == [None]


@pytest.mark.parametrize("kind", ["wsgi", "asgi"])
def test_the_app_answers_the_same_with_and_without_the_sdk(kind: str) -> None:
    assert_same_answers(f"django-{kind}")
