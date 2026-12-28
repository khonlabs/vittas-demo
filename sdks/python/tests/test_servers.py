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
from websockets.sync.client import connect

TOOLS = Path(sys.executable).parent
FASTAPI = "apps.fastapi_live:app"
DJANGO = "apps.django_live:application"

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


def _run(server: str, collector: Collector, ask: Callable[[int], None]) -> str:
    """Starts a server, asks it for something, stops it, and gives what it said."""
    collector.clear()
    port = _free_port()
    tool, *options = SERVERS[server]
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
    )
    try:
        _wait_until_ready(port)
        ask(port)
    finally:
        process.send_signal(signal.SIGTERM)
        said, _ = process.communicate(timeout=15)
    assert "[vittas]" not in said
    return said


@pytest.mark.parametrize("server", SERVERS)
def test_every_request_arrives_when_the_server_stops_right_after_it(server: str, collector: Collector) -> None:
    path = "/" if "django_live" in SERVERS[server][1] else "/orders/1"

    def ask(port: int) -> None:
        assert [_status(port, path) for _ in range(3)] == [200, 200, 200]

    said = _run(server, collector, ask)
    assert len(collector.traces()) == 3, said


def test_the_address_of_a_websocket_stays_in_the_app(collector: Collector) -> None:
    def ask(port: int) -> None:
        with connect(f"ws://127.0.0.1:{port}/chat/tea?ticket=oolong", proxy=None) as socket:
            assert socket.recv() == "welcome to tea"

    said = _run("uvicorn", collector, ask)
    assert "ticket=oolong" in said
    assert collector.lines
    assert "oolong" not in str(collector.lines + collector.spans)
