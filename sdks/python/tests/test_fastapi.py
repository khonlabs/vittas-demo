"""What Vittas gets from each kind of request to a FastAPI app."""

import asyncio
import contextlib
import gc
import logging
import weakref
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from apps import fastapi_corners
from apps.fastapi_shop import make_app
from asgi import Answer, ask, talk
from collector import Collector, Span
from compare import assert_same_answers
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect

from vittas import flush
from vittas import trace as measured
from vittas._core import entry, safely
from vittas._fastapi import middleware
from vittas.fastapi import vittas

JSON = {"content-type": "application/json"}
# What every request of the shop goes through
AROUND = """
  add_time [middleware: @app.middleware("http")]
  Maintenance [middleware: ASGI middleware]
  Stamp [middleware: ASGI middleware]"""

Trace = Callable[..., Span]


@pytest.fixture(scope="module")
def app(collector: Collector) -> Iterator[Any]:
    logging.getLogger("shop").setLevel(logging.INFO)
    yield vittas(
        make_app(), service="shop", endpoint=collector.endpoint, api_key="key", layers={"get_service": "provider"}
    )


@pytest.fixture
def trace(app: Any, collector: Collector) -> Trace:
    """Sends one request, and gives what the receiver got for it."""

    def send(*request: Any, **scope: Any) -> Span:
        collector.clear()
        asyncio.run(ask(app, *request, **scope))
        flush()
        (found,) = collector.traces()
        return found

    return send


def inside(trace: Span) -> str:
    """The steps after the middleware, without the time that they are sent for."""
    title, _, steps = trace.tree().partition("\n")
    around = AROUND.removeprefix("\n")
    assert steps.startswith(around), steps
    return "\n".join([title, *steps.removeprefix(around).lstrip("\n").splitlines()])


def test_a_request_is_named_after_its_route_and_says_how_it_ended(trace: Trace) -> None:
    request = trace("GET", "/orders/1?token=secret")
    assert (request.name, request.kind, request.failed) == ("GET /orders/{order_id}", "server", False)
    assert request.attributes == {
        "fw.name": "fastapi",
        "fw.layer": "request",
        "fw.native": "HTTP request",
        "http.request.method": "GET",
        "http.route": "/orders/{order_id}",
        "http.response.status_code": 200,
        "http.response.body.size": 35,
        "server.address": "shop.test",
        "url.path": "/orders/:id",
        "url.scheme": "http",
    }


@pytest.mark.parametrize(
    ("path", "name"),
    [
        ("/v2/orders/1", "GET /v2/orders/{order_id}"),
        ("/reports/2025/sales", "GET /reports/{year}/sales"),
        ("/static/logo.txt", "GET /static/{path}"),
        ("/openapi.json", "GET /openapi.json"),
        # Nothing took these, so they have no route
        ("/nothing", "GET"),
        ("/reports/nothing", "GET"),
    ],
)
def test_a_route_has_the_whole_path_also_in_a_part_of_the_app(trace: Trace, path: str, name: str) -> None:
    assert trace("GET", path).name == name


def test_a_request_that_middleware_answers_still_has_its_route(trace: Trace) -> None:
    request = trace("GET", "/v2/orders/1", b"", {"x-closed": "1"})
    assert request.name == "GET /v2/orders/{order_id}"
    assert request["http.response.status_code"] == 503
    assert request.tree().splitlines()[1:] == AROUND.splitlines()[1:3]


def test_library_middleware_only_shows_up_when_it_answered(trace: Trace) -> None:
    asked = {"origin": "https://shop.test", "access-control-request-method": "GET"}
    assert "CORSMiddleware" in trace("OPTIONS", "/", b"", asked).tree()
    assert "CORSMiddleware" not in trace("GET", "/", b"", {"origin": "https://shop.test"}).tree()


def test_steps_have_the_layer_of_what_they_do(trace: Trace) -> None:
    request = trace("DELETE", "/orders/1", b"", {"x-key": "admin"})
    assert (
        inside(request)
        == """\
DELETE /orders/{order_id} [request: HTTP request]
  APIKeyHeader [guard: Security dependency]
  get_current_user [guard: Security dependency]
  RequireRole [guard: Security dependency]
  delete_order [handler: path operation]"""
    )
    assert request.step("RequireRole")["fw.module"] == "apps.fastapi_shop"


def test_who_rejected_a_request_is_the_last_step_and_no_failure(trace: Trace) -> None:
    request = trace("DELETE", "/orders/1", b"", {"x-key": "guest"})
    last = request.children[-1]
    assert (last.name, last.failed, last["error.type"]) == ("RequireRole", False, "fastapi.exceptions.HTTPException")
    assert not any(span.failed or span.errors for span in request.walk())


def test_an_exception_is_recorded_once_where_it_was_raised(trace: Trace) -> None:
    request = trace("POST", "/orders", b'{"product":"tea","amount":13}', JSON)
    assert (
        inside(request)
        == """\
POST /orders [request: HTTP request] !
  place_order [handler: path operation] !
    OrderService.place [provider: service method] !
      Orders.reserve [provider: service method] !"""
    )
    recorded = [(span.name, error) for span in request.walk() for error in span.errors]
    assert [name for name, _ in recorded] == ["Orders.reserve"]
    error = recorded[0][1]
    assert (error["exception.type"], error["exception.message"]) == ("RuntimeError", "the shelf broke")
    lines = error["exception.stacktrace"].splitlines()
    assert [line.split(", in ")[1] for line in lines if "apps/" in line] == [
        "Stamp.__call__",
        "place_order",
        "OrderService.place",
        "Orders.reserve",
    ]
    assert "vittas" not in error["exception.stacktrace"]


def test_an_exception_that_the_app_answers_with_a_4xx_is_no_failure(trace: Trace) -> None:
    request = trace("POST", "/orders", b'{"product":"tea","amount":60}', JSON)
    assert request["http.response.status_code"] == 409
    assert not any(span.failed or span.errors for span in request.walk())
    assert request.step("Orders.reserve")["error.type"] == "apps.fastapi_shop.OutOfStockError"


def test_rejected_fields_come_with_the_rule_and_never_with_the_value(trace: Trace, collector: Collector) -> None:
    body = trace("POST", "/orders", b'{"product":"my-secret-tea","amount":0}', JSON)
    assert body.step("NewOrder (body)")["fw.invalid"] == "body.product: string_too_long\nbody.amount: greater_than"
    assert "secret" not in repr(collector.spans)
    assert trace("GET", "/connection?size=99").step("check parameters")["fw.invalid"] == "query.size: less_than_equal"
    broken = trace("POST", "/orders", b'{"product', JSON)
    assert broken.step("parse body")["fw.invalid"] == "json_invalid"
    assert not any(span.failed for span in broken.walk())


def test_an_answer_that_does_not_fit_its_model_fails_without_showing_it(trace: Trace, collector: Collector) -> None:
    request = trace("GET", "/wrong")
    step = request.step("Order (response)")
    assert step.failed
    assert step.message == "2 validation errors\nresponse.id: int_parsing\nresponse.product: missing"
    assert "secret-value" not in repr(collector.spans)


def test_what_a_dependency_does_after_the_request_is_a_step_of_its_own(trace: Trace) -> None:
    assert inside(trace("GET", "/tenant")).splitlines()[1:] == [
        "  read_tenant [handler: path operation]",
        "  get_session after yield [provider: Depends()]",
    ]
    assert "get_connection after yield" in trace("GET", "/connection").tree()


def test_an_exception_that_passes_through_a_dependency_belongs_to_the_endpoint(trace: Trace) -> None:
    request = trace("GET", "/orders/500")
    assert request["http.response.status_code"] == 404
    assert request.step("get_session after yield")["error.type"] is None
    assert request.step("read_order")["error.type"] == "fastapi.exceptions.HTTPException"


def test_an_answer_that_breaks_off_is_a_failure_although_its_status_is_good(trace: Trace) -> None:
    request = trace("GET", "/crash/late")
    assert (request["http.response.status_code"], request.failed) == (200, True)
    assert [error["exception.message"] for error in request.errors] == ["the other half is gone"]


def test_background_tasks_are_steps_that_do_not_count_for_the_time_of_the_request(trace: Trace) -> None:
    request = trace("GET", "/count")
    task = request.step("count_stock")
    assert (task["fw.native"], task.failed, request.failed) == ("background task", True, False)
    assert [error["exception.message"] for error in task.errors] == ["cannot count"]
    assert task.ended_at > request.ended_at


def test_a_background_task_belongs_to_its_request_however_long_the_ones_before_it_take(
    trace: Trace, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(entry, "_MAX_LEFTOVER_NS", 50_000_000)
    request = trace("GET", "/count/slowly")
    assert [task.name for task in request.step("background tasks").children] == ["sleep", "count_stock"]
    assert request.step("count_stock").failed


def test_each_message_of_a_websocket_is_a_job(app: Any, collector: Collector) -> None:
    collector.clear()
    asyncio.run(talk(app, "/chat/tea", "1", "crash"))
    flush()
    opening, message, crash = collector.traces()
    assert (opening.name, opening["http.response.status_code"]) == ("GET /chat/{room}", 101)
    # It lasts until the connection is closed, and what went wrong belongs to the message
    assert opening.ended_at >= crash.ended_at
    assert not opening.failed
    assert (message.name, message.layer, message.kind, message.failed) == (
        "WS /chat/{room} message",
        "job",
        "consumer",
        False,
    )
    assert crash.failed
    assert [error["exception.message"] for error in crash.errors] == ["the chat broke"]
    assert len({opening.trace, message.trace, crash.trace}) == 3


def test_a_websocket_that_breaks_between_two_messages_is_a_failed_request(collector: Collector) -> None:
    prices = vittas(FastAPI())

    @prices.websocket("/prices")
    async def send_prices(socket: WebSocket) -> None:
        await socket.accept()
        await socket.send_text("12")
        raise RuntimeError("the prices are gone")

    collector.clear()
    asyncio.run(talk(prices, "/prices"))
    flush()
    (opening,) = collector.traces()
    assert (opening["http.response.status_code"], opening.failed) == (101, True)
    assert [error["exception.message"] for error in opening.errors] == ["the prices are gone"]


def test_work_belongs_to_its_message_whichever_task_receives_it_and_does_it(app: Any, collector: Collector) -> None:
    desk = vittas(FastAPI())

    async def answer(text: str) -> None:
        await asyncio.sleep(0)
        with measured(f"answer {text}"):
            await asyncio.sleep(0.025)

    @desk.websocket("/in a task")
    async def in_a_task(socket: WebSocket) -> None:
        await socket.accept()
        await socket.send_text("welcome")
        while True:
            waiting = asyncio.create_task(socket.receive_text())
            await asyncio.wait({waiting}, timeout=5)
            await answer(waiting.result())

    @desk.websocket("/with a timeout")
    async def with_a_timeout(socket: WebSocket) -> None:
        await socket.accept()
        while True:
            await answer(await asyncio.wait_for(socket.receive_text(), 5))

    @desk.websocket("/at the same time")
    async def at_the_same_time(socket: WebSocket) -> None:
        await socket.accept()
        async with asyncio.TaskGroup() as answers:
            with contextlib.suppress(WebSocketDisconnect):
                while True:
                    answers.create_task(answer(await socket.receive_text()))

    for path in ("/in a task", "/with a timeout", "/at the same time"):
        collector.clear()
        asyncio.run(talk(desk, path, "a", "b"))
        flush()
        work = {trace.name: [] for trace in collector.traces()}
        for trace in collector.traces():
            work[trace.name].append([step.name for step in trace.children])
        assert work[f"WS {path} message"] == [["answer a"], ["answer b"]]
        assert work[f"GET {path}"] == [[]]


def test_a_websocket_without_a_route_shows_no_one_from_its_path(app: Any, collector: Collector) -> None:
    class Live:
        """Such as the servers for Socket.IO, which answer in front of the routes."""

        def __init__(self, app: Any) -> None:
            self._app = app

        async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
            if scope["type"] != "websocket":
                await self._app(scope, receive, send)
                return
            await send({"type": "websocket.accept"})
            while (await receive())["type"] != "websocket.disconnect":
                with measured("answer"):
                    await asyncio.sleep(0.001)

    desk = vittas(FastAPI())
    desk.add_middleware(Live)
    collector.clear()
    asyncio.run(talk(desk, "/live/ada@shop.test", "hello"))
    flush()
    assert "WS /live/:id message" in {trace.name for trace in collector.traces()}
    assert "ada@shop.test" not in str(collector.spans)


def test_a_websocket_that_the_app_refuses_is_a_rejected_request(app: Any, collector: Collector) -> None:
    collector.clear()
    asyncio.run(talk(app, "/chat/closed"))
    flush()
    (opening,) = collector.traces()
    assert (opening["http.response.status_code"], opening.failed) == (403, False)


def test_logs_belong_to_the_step_that_wrote_them(trace: Trace, collector: Collector) -> None:
    request = trace("GET", "/orders/1")
    (line,) = collector.lines
    assert (line.message, line.logger, line.trace) == ("reading order 1", "shop", request.trace)
    assert line.span == request.step("read_order").id


def test_a_trace_goes_on_from_the_service_that_asked(trace: Trace) -> None:
    sender = "4bf92f3577b34da6a3ce929d0e0e4736", "00f067aa0ba902b7"
    request = trace("GET", "/", b"", {"traceparent": f"00-{sender[0]}-{sender[1]}-01"})
    assert (request.trace, request.parent) == sender


def test_a_caller_that_leaves_before_the_answer_is_no_failure(app: Any, collector: Collector) -> None:
    async def leave() -> None:
        asking = asyncio.create_task(ask(app, "GET", "/slow"))
        await asyncio.sleep(0.05)
        asking.cancel()
        await asyncio.gather(asking, return_exceptions=True)

    async def slow() -> None:
        await asyncio.sleep(5)

    app.get("/slow")(slow)
    collector.clear()
    asyncio.run(leave())
    flush()
    (request,) = collector.traces()
    assert (request.name, request.failed, request["http.response.status_code"]) == ("GET /slow", False, None)


def test_waiting_for_a_thread_shows_up(app: Any, collector: Collector) -> None:
    async def rush() -> list[Answer]:
        # FastAPI has 40 threads for functions without `async`
        return await asyncio.gather(*(ask(app, "GET", "/sleep") for _ in range(50)))

    def sleep() -> None:
        import time

        time.sleep(0.05)

    app.get("/sleep")(sleep)
    collector.clear()
    asyncio.run(rush())
    flush()
    waits = [span for trace in collector.traces() for span in trace.walk() if span.name == "wait for a thread"]
    assert len([wait for wait in waits if wait.ms > 20]) >= 10
    # Vittas would show a second request for each of them when one arrives before its own request does
    assert {wait.kind for wait in waits} == {"internal"}


@pytest.mark.parametrize("app", ["fastapi", "fastapi-corners"])
def test_the_app_answers_the_same_with_and_without_the_sdk(app: str) -> None:
    assert_same_answers(app)


CORNERS = {
    "/tenants/a/users/1": "GET /tenants/{tenant}/users/{user}",
    "/shops/a/teas/oolong": "GET /shops/{shop}/teas/{tea}",
    "/given/twice": "GET /given/twice",
}


@pytest.fixture(scope="module")
def corners(app: Any) -> Any:
    return vittas(fastapi_corners.make_app())


def _send(app: Any, collector: Collector, *request: Any) -> Span:
    collector.clear()
    asyncio.run(ask(app, *request))
    flush()
    (found,) = collector.traces()
    return found


@pytest.mark.parametrize("path", CORNERS)
def test_a_route_is_found_behind_middleware_that_passes_a_copy_of_the_request(
    corners: Any, collector: Collector, path: str
) -> None:
    assert _send(corners, collector, "GET", path).name == CORNERS[path]


def test_a_route_of_another_host_has_its_path(corners: Any, collector: Collector) -> None:
    assert _send(corners, collector, "GET", "/part/4", b"", {"host": "north.shop.test"}).name == "GET /part/{number}"


def test_a_name_that_the_caller_chose_is_not_shown_in_a_rejected_field(corners: Any, collector: Collector) -> None:
    request = _send(corners, collector, "POST", "/prices", b'{"prices":{"my-secret-tea":"x"}}', JSON)
    assert request.step("Prices (body)")["fw.invalid"] == "body.prices.*: int_parsing"
    assert "secret" not in repr(collector.spans)


def test_a_caller_that_leaves_while_it_sends_its_body_is_no_failure(app: Any, collector: Collector) -> None:
    async def read(request: Request) -> int:
        return len(await request.body())

    async def leave(_: Any = None) -> Any:
        return {"type": "http.disconnect"}

    async def nothing(_: Any) -> None:
        pass

    app.post("/leaves")(read)
    collector.clear()
    about = {
        "type": "http",
        "method": "POST",
        "path": "/leaves",
        "query_string": b"",
        "headers": [],
        "http_version": "1.1",
    }
    with contextlib.suppress(Exception):
        asyncio.run(app(about, leave, nothing))
    flush()
    (request,) = collector.traces()
    assert not any(step.failed or step.errors for step in request.walk())


def test_a_request_that_is_over_is_freed_right_away(app: Any, collector: Collector) -> None:
    """Without waiting for the garbage collector, which stops the whole app while it works."""
    alive: weakref.WeakSet[Request] = weakref.WeakSet()

    async def hold(request: Request) -> None:
        alive.add(request)

    app.get("/hold")(hold)

    async def run() -> int:
        for _ in range(5):
            await ask(app, "GET", "/hold")
        return len(alive)

    gc.collect()
    gc.disable()
    try:
        assert asyncio.run(run()) == 0
    finally:
        gc.enable()


def test_an_app_whose_middleware_we_cannot_measure_runs_with_its_own(
    app: Any, collector: Collector, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(middleware._Innermost, "__init__", None)
    monkeypatch.setattr(safely, "_has_reported", False)
    shop = vittas(make_app())
    answer = asyncio.run(ask(shop, "GET", "/orders/1"))
    assert (answer.status, dict(answer.headers)["x-stamp"]) == (200, "one")
    assert "Please report this" in capfd.readouterr().err
    flush()
    assert _send(shop, collector, "GET", "/orders/1").name == "GET /orders/{order_id}"


def test_middleware_that_cannot_be_made_fails_as_it_does_without_us(
    app: Any, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    def broken(app: Any) -> Any:
        raise ValueError("not this way")

    monkeypatch.setattr(safely, "_has_reported", False)
    shop = vittas(FastAPI())
    shop.add_middleware(broken)
    answer = asyncio.run(ask(shop, "GET", "/"))
    assert (answer.status, answer.error) == (0, "ValueError: not this way")
    assert capfd.readouterr().err == ""
