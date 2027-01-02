"""Answers that end when someone closes them. Real servers answer a real caller, who stays connected."""

import http.client
import json
import secrets
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from apps.open_parts import FIRST_PART, LATER_WORK
from collector import Collector, Line, Span
from server import run
from websockets.sync.client import connect

from vittas._core.open_ended import answered_ms, is_open_ended

EXAMPLES = json.loads((Path(__file__).parents[2] / "open-ended.json").read_text())
SERVERS = {
    "FastAPI": ["uvicorn", "apps.open_fastapi:app", "--port", "PORT"],
    "Django over ASGI": ["uvicorn", "apps.open_django:asgi", "--port", "PORT", "--lifespan", "off"],
    "Django over WSGI": ["gunicorn", "apps.open_django:wsgi", "--bind", "127.0.0.1:PORT", "--threads", "20"],
    "Flask": ["gunicorn", "apps.open_flask:app", "--bind", "127.0.0.1:PORT", "--threads", "20"],
}
# When the callers leave the connections without an end
LEAVE = 0.2
# The app and its caller start their clocks at different moments, and the machine can be busy
TOLERANCE_MS = FIRST_PART * 1000 / 2


def near(ms: float) -> Any:
    return pytest.approx(ms, abs=TOLERANCE_MS)


@pytest.mark.parametrize("content_type", EXAMPLES["openEndedTypes"])
def test_an_answer_with_this_type_stays_open(content_type: str) -> None:
    assert is_open_ended(200, content_type)


@pytest.mark.parametrize("content_type", EXAMPLES["otherTypes"])
def test_an_answer_with_another_type_ends_when_the_app_is_done(content_type: str | None) -> None:
    assert not is_open_ended(200, content_type)


@pytest.mark.parametrize("example", [pytest.param(each, id=each["name"]) for each in EXAMPLES["answers"]])
def test_an_answer_began_when_the_examples_of_all_sdks_say(example: dict[str, Any]) -> None:
    began = answered_ms(
        example["method"],
        example["statusCode"],
        example["contentType"],
        headers=example["headersMs"],
        first_part=example["firstPartMs"],
        end=example["endMs"],
    )
    assert began == example["answeredMs"]


@dataclass
class Call:
    """When each thing came to the caller, in milliseconds, and what the span says."""

    trace: str = field(default_factory=lambda: secrets.token_hex(16))
    headers: float = float("inf")
    first_part: float = float("inf")
    end: float = float("inf")
    span: Span = None  # type: ignore[assignment]
    lines: list[Line] = field(default_factory=list)

    @property
    def traceparent(self) -> dict[str, str]:
        return {"traceparent": f"00-{self.trace}-00f067aa0ba902b7-01"}


def _call(port: int, method: str, path: str, leave: float | None) -> Call:
    call, started_at = Call(), time.perf_counter()

    def passed() -> float:
        return (time.perf_counter() - started_at) * 1000

    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    connection.request(method, path, headers=call.traceparent)
    assert connection.sock is not None
    connection.sock.settimeout(leave or 5)
    try:
        answer = connection.getresponse()
        call.headers = passed()
        while answer.read1():
            call.first_part = min(call.first_part, passed())
            if leave is not None and passed() > leave * 1000:
                break
    except (TimeoutError, http.client.IncompleteRead):
        pass
    call.end = passed()
    connection.sock and connection.sock.close()
    connection.close()
    return call


def _chat(port: int, path: str) -> Call:
    call = Call()
    with connect(f"ws://127.0.0.1:{port}{path}", proxy=None, additional_headers=call.traceparent) as socket:
        socket.send("tea")
        assert socket.recv() == "tea"
        time.sleep(LEAVE)
    return call


CALLS = [
    ("GET", "/events", None),
    ("HEAD", "/events", None),
    ("GET", "/silence", LEAVE),
    ("GET", "/order", None),
    ("GET", "/export", None),
    ("GET", "/broken", None),
    ("POST", "/tools", None),
    ("POST", "/words", None),
    ("POST", "/order", None),
]

Calls = dict[str, Call]


@pytest.fixture(scope="module", params=SERVERS)
def calls(request: pytest.FixtureRequest, collector: Collector) -> Calls:
    """Everything that is asked below, all at the same time."""
    made: Calls = {}
    prefix = "/async" if request.param == "Django over ASGI" else ""

    def ask(port: int) -> None:
        jobs: dict[str, Callable[[], Call]] = {
            f"{method} {path}": lambda method=method, path=path, leave=leave: _call(  # type: ignore[misc]
                port, method, path if path == "/order" else prefix + path, leave
            )
            for method, path, leave in CALLS
        }
        if request.param != "Django over WSGI":
            jobs["chat"] = lambda: _chat(port, f"{prefix}/chat")
        # The first request is slower, because the app puts itself together
        _call(port, "GET", "/order", None)
        with ThreadPoolExecutor(len(jobs)) as pool:
            made.update(zip(jobs, pool.map(lambda job: job(), jobs.values()), strict=True))
        traces = {call.trace for call in made.values()}
        collector.wait_for(lambda: traces <= {span.trace for span in collector.spans if span.kind == "server"})

    run(SERVERS[request.param], collector, ask)
    for call in made.values():
        (call.span,) = [span for span in collector.spans if span.trace == call.trace and span.kind == "server"]
        call.lines = [line for line in collector.lines if line.trace == call.trace]
    return made


def test_a_subscription_began_when_its_headers_went_out_and_lasts_until_its_end(calls: Calls) -> None:
    call = calls["GET /events"]
    assert call.span["http.response.status_code"] == 200
    assert call.span["fw.answered_ms"] == near(call.headers)
    assert call.span.ms == near(call.end)


def test_the_headers_of_a_subscription_are_its_answer_to_head(calls: Calls) -> None:
    call = calls["HEAD /events"]
    assert call.span["fw.answered_ms"] == near(call.headers)
    assert call.span.ms >= call.span["fw.answered_ms"]


@pytest.mark.parametrize("name", ["POST /tools", "POST /words"])
def test_an_answer_to_post_began_with_its_first_part(calls: Calls, name: str) -> None:
    call = calls[name]
    assert call.span["fw.answered_ms"] == near(call.first_part)
    assert call.span.ms == near(call.end)


def test_what_the_app_does_for_a_later_part_belongs_to_the_request(calls: Calls) -> None:
    assert [line.message for line in calls["POST /tools"].lines] == [LATER_WORK]


def test_a_caller_that_leaves_a_subscription_ends_it_and_that_is_no_failure(calls: Calls) -> None:
    call = calls["GET /silence"]
    assert not call.span.failed
    assert call.span["fw.answered_ms"] == near(min(call.headers, call.end))
    assert call.span.ms == near(call.end)


def test_a_subscription_that_breaks_halfway_fails(calls: Calls) -> None:
    span = calls["GET /broken"].span
    assert (span.failed, span.message) == (True, "The model stopped")
    assert span["fw.answered_ms"] < span.ms


@pytest.mark.parametrize("name", ["GET /order", "POST /order", "GET /export"])
def test_nothing_says_when_an_ordinary_answer_began(calls: Calls, name: str) -> None:
    span = calls[name].span
    assert (span["http.response.status_code"], span["fw.answered_ms"]) == (200, None)


def test_a_websocket_began_when_it_was_accepted_and_lasts_until_it_is_closed(calls: Calls) -> None:
    if "chat" not in calls:
        pytest.skip("WSGI has no WebSockets")
    span = calls["chat"].span
    assert (span["http.response.status_code"], span.failed) == (101, False)
    assert span.ms - span["fw.answered_ms"] > LEAVE * 1000 / 2
