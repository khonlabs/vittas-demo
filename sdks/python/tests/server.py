"""Runs an app on a real server, in processes of its own."""

import os
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

from collector import Collector

_TOOLS = Path(sys.executable).parent


def _free_port() -> int:
    with socket.create_server(("127.0.0.1", 0)) as server:
        port: int = server.getsockname()[1]
        return port


def _wait_until_ready(port: int) -> None:
    until = time.monotonic() + 15
    while True:
        try:
            socket.create_connection(("127.0.0.1", port), 1).close()
            return
        except OSError:
            assert time.monotonic() < until, "The server did not start"
            time.sleep(0.05)


def run(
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
        [_TOOLS / tool, *(option.replace("PORT", str(port)) for option in options)],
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
