"""What Vittas gets from each kind of request to a Flask app."""

import gc
import logging
import threading
import weakref
from collections.abc import Callable, Iterator
from typing import Any

import pytest
import wsgi
from collector import Collector, Span
from compare import assert_same_answers
from flask import Flask, Request, Response, request, stream_with_context
from werkzeug.wsgi import FileWrapper

from vittas import flask as adapter
from vittas import flush
from vittas.flask import vittas

JSON = {"content-type": "application/json"}
FORM = {"content-type": "application/x-www-form-urlencoded"}
# What every request of the shop goes through
AROUND = """
  open_shop [middleware: before_request hook]
  check_closed [guard: before_request hook]"""

Trace = Callable[..., Span]


@pytest.fixture(scope="module")
def app(collector: Collector) -> Flask:
    from apps.flask_shop import make_app

    logging.getLogger("shop").setLevel(logging.INFO)
    return vittas(make_app(), endpoint=collector.endpoint, api_key="key")


@pytest.fixture
def trace(app: Flask, collector: Collector) -> Trace:
    """Sends one request, and gives what the receiver got for it."""

    def send(*asked: Any, app: Any = app) -> Span:
        flush()
        collector.clear()
        wsgi.ask(app, *asked)
        flush()
        (found,) = collector.traces()
        return found

    return send


def recorded(trace: Span) -> list[tuple[str, str, str]]:
    return [
        (span.name, error["exception.type"], error["exception.message"])
        for span in trace.walk()
        for error in span.errors
    ]


def test_a_request_is_named_after_its_route_and_says_how_it_ended(trace: Trace) -> None:
    found = trace("GET", "/orders/1?token=secret")
    assert found.name == "GET /orders/<int:order_id>"
    assert found.kind == "server"
    assert not found.failed
    assert found.attributes == {
        "fw.name": "flask",
        "fw.layer": "request",
        "fw.native": "HTTP request",
        "http.request.method": "GET",
        "http.route": "/orders/<int:order_id>",
        "http.response.status_code": 200,
        "http.response.body.size": 25,
        "server.address": "shop.test",
        "url.path": "/orders/:id",
        "url.scheme": "http",
    }


@pytest.mark.parametrize(
    ("method", "path", "name"),
    [
        ("GET", "/teas/green", "GET /teas/<kind>"),
        ("GET", "/admin/users/1", "GET /admin/users/<int:user_id>"),
        ("GET", "/static/nothing", "GET /static/<path:filename>"),
        ("DELETE", "/orders/1", "DELETE /orders/<int:order_id>"),
        ("DELETE", "/letters/z", "DELETE"),
        ("GET", "/none", "GET"),
        ("GET", "/wsgi/list", "GET"),
    ],
)
def test_a_route_is_written_like_the_app_wrote_it(trace: Trace, method: str, path: str, name: str) -> None:
    assert trace(method, path).name == name


def test_each_part_of_a_request_is_a_step(trace: Trace) -> None:
    assert (
        trace("GET", "/orders/1").tree()
        == f"""\
GET /orders/<int:order_id> [request: HTTP request]{AROUND}
  order [handler: view function]
    SELECT order [db: SQLAlchemy]
  SQLAlchemy._teardown_session [middleware: teardown hook]
    ROLLBACK [db: SQLAlchemy]"""
    )


@pytest.mark.parametrize(
    ("method", "path", "name"),
    [
        ("GET", "/shelves/a", "Shelf.get"),
        ("HEAD", "/shelves/a", "Shelf.get"),
        ("POST", "/shelves/a", "Shelf.post"),
        ("POST", "/pages", "Page"),
        ("GET", "/api/status/1", "Status.get"),
    ],
)
def test_a_class_with_views_is_named_with_the_method(trace: Trace, method: str, path: str, name: str) -> None:
    assert trace(method, path).step(name)["fw.native"] == "class-based view"


def test_an_async_view_is_measured_until_it_is_done(trace: Trace) -> None:
    assert trace("GET", "/async/1").step("later").layer == "handler"


def test_a_hook_that_answers_instead_of_the_view_shows_up(trace: Trace) -> None:
    found = trace("GET", "/", b"", {"x-closed": "1"})
    assert found.tree() == f"GET / [request: HTTP request] !{AROUND}"
    assert found["http.response.status_code"] == 503


def test_who_has_to_sign_in_first_is_stopped_by_a_guard(trace: Trace) -> None:
    found = trace("GET", "/account")
    assert found.step("account").step("login_required").layer == "guard"
    assert not any(span.failed for span in found.walk())


@pytest.mark.parametrize(
    ("asked", "step", "message"),
    [
        (("/orders/500",), "order", "No order"),
        (("/stock",), "stock", "No stock"),
        (("/broken-page",), "render view", "division by zero"),
        (("/stream?broken",), "write response", "No more parts"),
        (("/api/status/500",), "Status.get", "No status"),
        (("/admin/crash",), "crash", "No admin"),
        (("/taken",), "INSERT order", "UNIQUE constraint failed: order.id"),
        # Nothing of the app was running
        (("/letters/z",), "GET", "No letter"),
        (("/wsgi/crash",), "GET", "No middleware"),
        (("/", b"", {"x-broken": "1"}), "check_closed", "No door"),
        (("/", b"", {"x-teardown": "1"}), "clean_up", "No clean up after None"),
    ],
)
def test_a_failure_is_recorded_once_where_it_was_raised(trace: Trace, asked: Any, step: str, message: str) -> None:
    found = trace("GET", *asked)
    assert found.failed
    assert found["error.type"]
    ((name, _, said),) = recorded(found)
    assert (name, said) == (step, message)


def test_making_the_answer_is_not_a_request_of_its_own(trace: Trace) -> None:
    """Vittas counts what arrived at a server, and lists it next to the requests."""
    for asked, step in (("/broken-page", "render view"), ("/stream?broken", "write response")):
        assert trace("GET", asked).step(step).kind == "internal"


def test_a_view_that_returns_nothing_says_so(trace: Trace) -> None:
    ((name, kind, message),) = recorded(trace("GET", "/nothing"))
    assert (name, kind) == ("GET /nothing", "TypeError")
    assert "did not return a valid response" in message


def test_the_first_failure_is_the_cause_when_the_error_page_fails_too(trace: Trace) -> None:
    found = trace("GET", "/", b"", {"x-no-session": "1"})
    assert found["error.type"] == "ConnectionError"
    assert recorded(found)[0] == ("GET", "ConnectionError", "The sessions are away")


@pytest.mark.parametrize(
    ("path", "status"),
    # The last two raise an exception to send the caller somewhere else
    [("/orders/9", 404), ("/orders/2", 404), ("/teas/none", 410), ("/none", 404), ("/members", 302), ("/moved", 302)],
)
def test_an_exception_that_the_app_has_an_answer_for_is_no_failure(trace: Trace, path: str, status: int) -> None:
    found = trace("GET", path)
    # Flask 3.2 redirects with 303
    assert found["http.response.status_code"] in {status, status + 1}
    assert not any(span.failed for span in found.walk())
    assert recorded(found) == []


def test_a_form_says_which_fields_are_wrong_and_never_the_value(trace: Trace) -> None:
    form = trace("POST", "/form", b"amount=99", FORM).step("OrderForm (body)")
    assert form.layer == "pipe"
    assert form["fw.invalid"] == "product: invalid\namount: invalid"


def test_a_schema_says_which_fields_are_wrong_and_never_what_the_caller_chose(trace: Trace) -> None:
    body = (
        b'{"items":[{"product":"tea","howMany":1},{"howMany":99}],"address":[{"product":1}],'
        b'"prices":{"mine":"x"},"tags":["x"],"evil":1}'
    )
    found = trace("POST", "/orders", body, JSON)
    assert set(found.step("OrderSchema")["fw.invalid"].splitlines()) == {
        "items.*.product: required",
        "items.*.howMany: invalid",
        "address.*.product: invalid",
        "address.*.howMany: required",
        "prices.*: invalid",
        "tags.*: invalid",
        "undeclared field",
    }
    assert "evil" not in str([span.attributes for span in found.walk()])


def test_a_schema_that_nothing_answers_for_says_the_same_in_its_message(trace: Trace) -> None:
    ((step, _, message),) = recorded(trace("POST", "/import", b'[{"product":"tea","mine":1}]', JSON))
    assert step == "ItemSchema"
    assert message == "2 validation errors\n*.howMany: required\n*: undeclared field"


def test_work_of_a_streamed_answer_belongs_to_its_request(trace: Trace, collector: Collector) -> None:
    found = trace("GET", "/stream")
    assert found["http.response.body.size"] == len("one/stream")
    (line,) = collector.lines
    assert line.message == "In a part"
    assert line.trace == found.trace
    assert line.span == found.step("write response").id


def test_what_runs_after_the_answer_belongs_to_the_trace_and_not_to_the_request(
    trace: Trace, collector: Collector
) -> None:
    found = trace("GET", "/closing?broken")
    assert not found.failed
    closing = found.step("close response")
    assert closing.failed
    assert closing.started_at >= found.ended_at
    assert collector.lines[0].span == closing.id


@pytest.mark.parametrize(
    ("asked", "size"), [(("GET", "/wsgi/list"), 3), (("GET", "/wsgi/write"), 7), (("GET", "/wsgi/late"), 4)]
)
def test_middleware_can_answer_in_every_way_that_wsgi_has(trace: Trace, asked: Any, size: int) -> None:
    assert trace(*asked)["http.response.body.size"] == size


def test_a_server_gets_a_file_in_its_own_kind_of_object(app: Flask, collector: Collector) -> None:
    flush()
    collector.clear()
    environ = {**wsgi.environ("GET", "/file"), "wsgi.file_wrapper": FileWrapper}
    answer = app(environ, lambda *_: None)
    assert type(answer) is FileWrapper
    flush()
    (found,) = collector.traces()
    assert found["http.response.body.size"] == 10


def test_a_failed_request_does_not_send_its_path_with_the_line_of_flask(trace: Trace, collector: Collector) -> None:
    found = trace("GET", "/orders/500")
    (line,) = collector.lines
    assert line.message == "Exception on /orders/:id [GET]"
    assert line.trace == found.trace


def test_a_trace_goes_on_from_another_service(trace: Trace) -> None:
    found = trace("GET", "/", b"", {"traceparent": f"00-{'a' * 32}-{'b' * 16}-01"})
    assert (found.trace, found.parent) == ("a" * 32, "b" * 16)


def test_the_next_request_of_a_thread_starts_a_trace_of_its_own(app: Flask, collector: Collector) -> None:
    flush()
    collector.clear()
    for path in ("/stream", "/orders/500", "/wsgi/crash", "/"):
        wsgi.ask(app, "GET", path)
    flush()
    assert len(collector.traces()) == 4


def test_a_request_that_the_app_makes_to_itself_does_not_change_the_one_around_it(trace: Trace) -> None:
    found = trace("GET", "/ask-itself")
    assert found["http.route"] == "/ask-itself"
    assert found["http.response.status_code"] == 200
    inside = found.step("ask_itself").step("GET /orders/<int:order_id>")
    assert inside["http.response.status_code"] == 404


@pytest.mark.usefixtures("app")
def test_a_server_can_have_only_the_part_behind_the_middleware(trace: Trace) -> None:
    assert trace("GET", "/static/nothing", app=Flask("plain").wsgi_app).name == "GET /static/<path:filename>"


def test_a_websocket_is_no_request(app: Flask, collector: Collector) -> None:
    flush()
    collector.clear()
    assert wsgi.ask(app, "GET", "/", b"", {"upgrade": "websocket"}).status == 200
    flush()
    assert collector.traces() == []


def test_an_app_with_its_own_ways_has_the_same_steps(trace: Trace) -> None:
    class Own(Flask):
        def ensure_sync(self, func: Any) -> Any:
            return super().ensure_sync(func)

        def dispatch_request(self) -> Any:
            # As in APIFlask, which gives the arguments in another way
            view = self.view_functions[request.endpoint or ""]
            return self.ensure_sync(view)(*(request.view_args or {}).values())

    app = vittas(Own("own"))

    @app.get("/<name>")
    def hello(name: str) -> str:
        return name

    assert (
        trace("GET", "/ann", app=app).tree()
        == """\
GET /<name> [request: HTTP request]
  hello [handler: view function]"""
    )


@pytest.fixture
def without_garbage_collection() -> Iterator[None]:
    gc.disable()
    yield
    gc.enable()


@pytest.mark.usefixtures("app", "without_garbage_collection")
# Flask itself holds on to a request that has no route
@pytest.mark.parametrize("path", ["/", "/stream"])
def test_a_request_is_let_go_when_it_has_ended(path: str) -> None:
    """Python frees it at once, although a thread that it started goes on."""
    seen: list[weakref.ref[Any]] = []
    stop = threading.Event()

    class Followed(Request):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            seen.append(weakref.ref(self))
            threading.Thread(target=lambda: stop.wait(10)).start()

    plain = Flask("plain")
    plain.request_class = Followed

    @plain.get("/")
    def home() -> str:
        return "home"

    @plain.get("/stream")
    def stream() -> Response:
        return Response(stream_with_context(iter(["one", "two"])))

    wsgi.ask(plain, "GET", path)
    alive = [request() for request in seen]
    stop.set()
    assert alive == [None]


@pytest.mark.parametrize(
    ("arguments", "is_tool"),
    [
        (["run"], False),
        (["--app", "shell", "run", "--debug"], False),
        (["--app", "shop", "shell"], True),
        (["--debug", "routes"], True),
        (["db", "upgrade"], True),
        # A command of the app
        (["import-orders"], False),
        ([], False),
    ],
)
def test_commands_that_only_work_on_the_app_send_nothing(
    monkeypatch: pytest.MonkeyPatch, arguments: list[str], is_tool: bool
) -> None:
    monkeypatch.setattr("sys.argv", ["flask", *arguments])
    assert not adapter._is_tool()
    monkeypatch.setenv("FLASK_RUN_FROM_CLI", "true")
    assert adapter._is_tool() == is_tool


def test_the_app_answers_the_same_with_and_without_the_sdk() -> None:
    assert_same_answers("flask")
