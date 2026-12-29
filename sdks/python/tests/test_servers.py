"""Real servers with real processes. Every trace arrives, also when the server stops right after it answered."""

import http.client
import os
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest
from collector import Collector
from socketio import SimpleClient
from socketio.exceptions import ConnectionError as Refused
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

TOOLS = Path(sys.executable).parent
FASTAPI = "apps.fastapi_live:app"
DJANGO = "apps.django_live:application"
FLASK = "apps.flask_live:app"
CHAT = "apps.flask_chat:app"

SERVERS = {
    "uvicorn": ["uvicorn", FASTAPI, "--port", "PORT"],
    "uvicorn with copies": ["uvicorn", FASTAPI, "--port", "PORT", "--workers", "2"],
    "uvicorn with Django": ["uvicorn", "apps.django_live:async_application", "--port", "PORT", "--lifespan", "off"],
    "gunicorn": ["gunicorn", DJANGO, "--bind", "127.0.0.1:PORT", "--workers", "2"],
    "gunicorn with threads": ["gunicorn", DJANGO, "--bind", "127.0.0.1:PORT", "--threads", "4"],
    "gunicorn that copies a loaded app": [
        "gunicorn",
        DJANGO,
        "--bind",
        "127.0.0.1:PORT",
        "--workers",
        "2",
        "--preload",
    ],
    "uWSGI that copies a loaded app": [
        *("uwsgi", "--http-socket", "127.0.0.1:PORT", "--module", FLASK, "--master", "--processes", "2"),
        *("--enable-threads", "--die-on-term"),
    ],
    "gunicorn with Flask": ["gunicorn", FLASK, "--bind", "127.0.0.1:PORT", "--workers", "2", "--preload"],
    "gunicorn with Flask and threads": ["gunicorn", FLASK, "--bind", "127.0.0.1:PORT", "--threads", "4"],
}


def _free_port() -> int:
    with socket.create_server(("127.0.0.1", 0)) as server:
        port: int = server.getsockname()[1]
        return port


def _status(port: int, path: str) -> int:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request("GET", path)
        return connection.getresponse().status
    finally:
        connection.close()


def _wait_until_ready(port: int) -> None:
    until = time.monotonic() + 15
    while True:
        try:
            socket.create_connection(("127.0.0.1", port), 1).close()
            return
        except OSError:
            assert time.monotonic() < until, "The server did not start"
            time.sleep(0.05)


def _run(
    command: list[str], collector: Collector, ask: Callable[[int], None], stop: signal.Signals = signal.SIGTERM
) -> str:
    """Starts a server, asks it for something, stops it, and gives what it said."""
    collector.clear()
    port = _free_port()
    tool, *options = command
    if tool == "gunicorn":
        # It loses the signal to stop for a worker that it has only just started, also without the SDK, and then waits
        # this long before it ends that one by force. Such a worker has not answered anything yet.
        options += "--graceful-timeout", "3"
    process = subprocess.Popen(
        [TOOLS / tool, *(option.replace("PORT", str(port)) for option in options)],
        cwd=Path(__file__).parent,
        env={
            "PATH": os.environ["PATH"],
            "OTEL_EXPORTER_OTLP_ENDPOINT": collector.endpoint,
            "OTEL_EXPORTER_OTLP_HEADERS": "x-vittas-key=key",
        },
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        start_new_session=True,
    )
    try:
        _wait_until_ready(port)
        ask(port)
    finally:
        if stop is signal.SIGINT:
            # Ctrl-C reaches every process of a terminal
            os.killpg(process.pid, stop)
        else:
            process.send_signal(stop)
        said, _ = process.communicate(timeout=15)
    assert "[vittas]" not in said
    return said


@pytest.mark.parametrize("server", SERVERS)
def test_every_request_arrives_when_the_server_stops_right_after_it(server: str, collector: Collector) -> None:
    path = "/" if any("django_live" in option for option in SERVERS[server]) else "/orders/1"

    def ask(port: int) -> None:
        assert [_status(port, path) for _ in range(3)] == [200, 200, 200]
        if "uwsgi" in SERVERS[server]:
            # It runs nothing at the end of a worker that has not finished, and the caller has the answer before that
            time.sleep(0.3)

    said = _run(SERVERS[server], collector, ask)
    assert len(collector.traces()) == 3, said


def test_only_the_process_of_flask_that_runs_the_app_sends_something(collector: Collector) -> None:
    """The other one only watches the files."""

    def ask(port: int) -> None:
        assert _status(port, "/orders/1") == 200

    _run(["flask", "--app", FLASK, "run", "--debug", "--port", "PORT"], collector, ask, signal.SIGINT)
    assert [trace.name for trace in collector.traces()] == ["GET /orders/<int:order_id>"]
    assert len({resource["service.instance.id"] for *_, resource in collector.metrics}) == 1


def test_the_address_of_a_websocket_stays_in_the_app(collector: Collector) -> None:
    def ask(port: int) -> None:
        with connect(f"ws://127.0.0.1:{port}/chat/tea?ticket=oolong", proxy=None) as socket:
            assert socket.recv() == "welcome to tea"

    said = _run(SERVERS["uvicorn"], collector, ask)
    assert "ticket=oolong" in said
    assert collector.lines
    assert "oolong" not in str(collector.lines + collector.spans)


@pytest.mark.parametrize(
    "command",
    [
        ["gunicorn", CHAT, "--bind", "127.0.0.1:PORT", "--threads", "8"],
        ["flask", "--app", CHAT, "run", "--port", "PORT"],
    ],
    ids=["gunicorn", "flask run"],
)
def test_every_message_of_flask_sock_is_a_job_and_the_request_ends_when_it_is_accepted(
    command: list[str], collector: Collector
) -> None:
    def ask(port: int) -> None:
        address = f"ws://127.0.0.1:{port}/chat/tea"
        with pytest.raises(InvalidStatus, match="401"):
            connect(address, proxy=None)
        with connect(f"{address}?ticket=1", proxy=None, close_timeout=0.2) as socket:
            assert socket.recv() == "welcome to tea"
            for word in ("oolong", "sencha"):
                socket.send(word)
                assert socket.recv() == word.upper()
                time.sleep(0.05)
            # What was said so far arrives while the chat goes on
            collector.wait_for(lambda: len([span for span in collector.spans if span.name == "look_up"]) == 2)
            socket.send("crash")
            # The server of Werkzeug leaves the connection open
            with pytest.raises((ConnectionClosed, TimeoutError)):
                socket.recv(timeout=0.5)

    _run(command, collector, ask)
    refused, opened, *messages = [trace for trace in collector.traces() if "open" not in trace.name]
    assert (refused.name, refused["http.response.status_code"]) == ("GET /chat/<room>", 401)
    assert (opened.name, opened["http.response.status_code"]) == ("GET /chat/<room>", 101)
    assert not opened.failed
    assert [message.name for message in messages] == ["WS /chat/<room> message"] * 3
    assert [[step.name for step in message.children] for message in messages] == [["look_up"], ["look_up"], []]
    assert [message.failed for message in messages] == [False, False, True]
    assert messages[2].errors[0]["exception.message"] == "No chat"
    # The app waited between the messages, and that belongs to none of them
    assert all(trace.ended_at - trace.started_at < 40_000_000 for trace in (opened, *messages))


@pytest.mark.parametrize("transport", ["polling", "websocket"])
def test_every_event_of_socketio_is_a_job_and_waiting_for_one_is_no_request(
    transport: str, collector: Collector
) -> None:
    def ask(port: int) -> None:
        address = f"http://127.0.0.1:{port}"
        with SimpleClient() as client:
            client.connect(address, namespace="/orders", transports=[transport])
            assert client.call("add", "tea") == "TEA"
            client.emit("add", "rock")
            collector.wait_for(lambda: [span for span in collector.spans if span.failed])
        with SimpleClient() as client, pytest.raises(Refused):
            client.connect(f"{address}?closed=1", namespace="/orders", transports=[transport])
        assert _status(port, "/chat/tea") == 401

    _run(["gunicorn", CHAT, "--bind", "127.0.0.1:PORT", "--threads", "16"], collector, ask)
    traces = collector.traces()
    assert sorted((trace.name, trace.failed) for trace in traces) == [
        ("GET /chat/<room>", False),
        ("WS /orders add", False),
        ("WS /orders add", True),
        ("WS /orders connect", False),
        ("WS /orders connect", False),
    ]
    (added,) = [trace for trace in traces if trace.children and trace.name == "WS /orders add"]
    assert [step.name for step in added.children] == ["look_up"]
