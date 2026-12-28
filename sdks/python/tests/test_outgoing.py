"""What Vittas gets from the libraries that send requests to other services."""

import asyncio
import gc
import threading
import time
from collections.abc import Callable, Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import aiohttp
import httpx
import pytest
import requests
import urllib3
from collector import Collector, Span

from vittas import flush, job, start
from vittas._core.step import Step


class Stock:
    """Another service. It remembers the headers that it got."""

    def __init__(self) -> None:
        self.headers: list[tuple[str, dict[str, str]]] = []
        stock = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self) -> None:
                stock.headers.append((self.path, {name.lower(): value for name, value in self.headers.items()}))
                match self.path.partition("?")[0]:
                    case "/moved":
                        self._answer(302, b"", location="/teas/48213")
                    case "/slow":
                        self.send_response(200)
                        self.send_header("content-length", "8")
                        self.end_headers()
                        self.wfile.write(b"half")
                        time.sleep(0.05)
                        self.wfile.write(b"half")
                    case "/sold-out":
                        self._answer(409, b"none left")
                    case _:
                        self._answer(200, b"oolong")

            def do_POST(self) -> None:
                self.do_GET()

            def _answer(self, status: int, body: bytes, **headers: str) -> None:
                self.rfile.read(int(self.headers.get("content-length", 0)))
                self.send_response(status)
                for name, value in {**headers, "content-length": str(len(body))}.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.address = f"127.0.0.1:{self.server.server_port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


# Each asks for a page, and gives the status and the body. They all follow redirects.


def _httpx(method: str, url: str, headers: Any) -> tuple[int, bytes]:
    with httpx.Client(follow_redirects=True) as client:
        answer = client.request(method, url, headers=headers)
        return answer.status_code, answer.content


def _async_httpx(method: str, url: str, headers: Any) -> tuple[int, bytes]:
    async def run() -> tuple[int, bytes]:
        async with httpx.AsyncClient(follow_redirects=True) as client:
            answer = await client.request(method, url, headers=headers)
            return answer.status_code, answer.content

    return asyncio.run(run())


def _requests(method: str, url: str, headers: Any) -> tuple[int, bytes]:
    answer = requests.request(method, url, headers=headers, timeout=5)
    return answer.status_code, answer.content


def _urllib3(method: str, url: str, headers: Any) -> tuple[int, bytes]:
    answer = urllib3.PoolManager(retries=urllib3.Retry(connect=0, redirect=3)).request(method, url, headers=headers)
    return answer.status, answer.data


def _aiohttp(method: str, url: str, headers: Any) -> tuple[int, bytes]:
    async def run() -> tuple[int, bytes]:
        async with aiohttp.ClientSession() as session, session.request(method, url, headers=headers) as answer:
            return answer.status, await answer.read()

    return asyncio.run(run())


Ask = Callable[[str, str, Any], tuple[int, bytes]]
CLIENTS = {"httpx": [_httpx, _async_httpx], "requests": [_requests], "urllib3": [_urllib3], "aiohttp": [_aiohttp]}
every_client = pytest.mark.parametrize(
    ("library", "ask"), [(library, ask) for library, asks in CLIENTS.items() for ask in asks]
)


@pytest.fixture(scope="module")
def stock(collector: Collector) -> Iterator[Stock]:
    start(service="shop", endpoint=collector.endpoint, api_key="key")
    stock = Stock()
    yield stock
    stock.server.shutdown()


Measure = Callable[..., tuple[Span, Any]]


@pytest.fixture
def measure(stock: Stock, collector: Collector) -> Measure:
    def run(ask: Ask, method: str, path: str, headers: Any = None) -> tuple[Span, Any]:
        collector.clear()
        stock.headers.clear()
        answer: Any = None
        with job("work"):
            try:
                answer = ask(method, path if path.startswith("http") else f"http://{stock.address}{path}", headers)
            except Exception as error:
                answer = error
        flush()
        (trace,) = collector.traces()
        return trace, answer

    return run


@every_client
def test_a_request_shows_the_shape_of_its_address_and_the_status(
    measure: Measure, stock: Stock, library: str, ask: Ask
) -> None:
    trace, answer = measure(ask, "POST", "/teas/48213?token=secret")
    (step,) = trace.children
    assert answer == (200, b"oolong")
    assert (step.name, step.layer, step["fw.native"], step.kind) == (
        f"POST {stock.address}/teas/:id",
        "external",
        library,
        "client",
    )
    assert {name: value for name, value in step.attributes.items() if not name.startswith("fw.")} == {
        "http.request.method": "POST",
        "http.response.status_code": 200,
        "url.full": f"http://{stock.address}/teas/:id",
        "server.address": "127.0.0.1",
        "server.port": stock.server.server_port,
    }
    assert "secret" not in str(trace)


@every_client
def test_the_other_service_continues_the_trace(measure: Measure, stock: Stock, library: str, ask: Ask) -> None:
    trace, _ = measure(ask, "GET", "/teas", {"x-shop": "bangkok"})
    ((_, headers),) = stock.headers
    assert headers["traceparent"] == f"00-{trace.trace}-{trace.children[0].id}-01"
    assert headers["x-shop"] == "bangkok"


@every_client
def test_an_app_that_says_which_trace_it_belongs_to_is_left_alone(
    measure: Measure, stock: Stock, library: str, ask: Ask
) -> None:
    own = f"00-{'a' * 32}-{'b' * 16}-01"
    given = {"Traceparent": own}
    measure(ask, "GET", "/teas", given)
    assert stock.headers[0][1]["traceparent"] == own
    assert given == {"Traceparent": own}


@every_client
def test_a_status_that_says_no_makes_the_step_red_and_not_the_job(measure: Measure, library: str, ask: Ask) -> None:
    trace, answer = measure(ask, "GET", "/sold-out")
    (step,) = trace.children
    assert answer == (409, b"none left")
    assert (step.failed, step["error.type"], step["http.response.status_code"]) == (True, "409", 409)
    assert not step.errors
    assert not trace.failed


@every_client
def test_the_step_lasts_until_the_body_has_arrived(measure: Measure, library: str, ask: Ask) -> None:
    trace, answer = measure(ask, "GET", "/slow")
    assert answer == (200, b"halfhalf")
    assert trace.children[0].ms >= 45


@every_client
def test_a_redirect_still_ends_at_the_same_page(measure: Measure, stock: Stock, library: str, ask: Ask) -> None:
    trace, answer = measure(ask, "GET", "/moved")
    assert answer == (200, b"oolong")
    assert [path for path, _ in stock.headers] == ["/moved", "/teas/48213"]
    assert trace.children[0].name == f"GET {stock.address}/moved"
    assert not any(step.failed for step in trace.walk())


@every_client
def test_a_service_that_does_not_answer_says_which_one(measure: Measure, library: str, ask: Ask) -> None:
    trace, answer = measure(ask, "GET", "http://127.0.0.1:1/teas?key=secret")
    (step,) = trace.children
    assert isinstance(answer, Exception)
    assert step.failed
    assert step.message == "Connection refused: 127.0.0.1:1"
    (error,) = step.errors
    assert "vittas" not in error["exception.stacktrace"]
    assert "secret" not in str(trace)


def test_httpx_leaves_the_request_of_the_app_as_it_is(stock: Stock, collector: Collector) -> None:
    with httpx.Client() as client, job("work"):
        request = client.build_request("GET", f"http://{stock.address}/teas")
        before = request.headers.raw
        answer = client.send(request)
    assert request.headers.raw == before
    assert answer.request is request


def test_an_answer_that_nobody_reads_ends_with_its_request(collector: Collector, stock: Stock) -> None:
    flush()
    collector.clear()
    with httpx.Client() as client, job("work"):
        client.send(client.build_request("GET", f"http://{stock.address}/slow"), stream=True)
    flush()
    (trace,) = collector.traces()
    assert trace.step(f"GET {stock.address}/slow")["http.response.status_code"] == 200


@every_client
def test_a_long_job_lets_go_of_the_requests_that_are_over(stock: Stock, library: str, ask: Ask) -> None:
    with job("work"):
        for _ in range(20):
            ask("GET", f"http://{stock.address}/teas", None)
        gc.collect()
        assert sum(isinstance(each, Step) for each in gc.get_objects()) < 5


def test_outside_of_a_request_nothing_is_added(stock: Stock) -> None:
    stock.headers.clear()
    for asks in CLIENTS.values():
        for ask in asks:
            ask("GET", f"http://{stock.address}/teas", None)
    assert all("traceparent" not in headers for _, headers in stock.headers)
