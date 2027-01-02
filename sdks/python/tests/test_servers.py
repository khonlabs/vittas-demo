"""Real servers with real processes. Every trace arrives, also when the server stops right after it answered."""

import http.client
import signal
import socket
import struct
import time

import pytest
from collector import Collector
from server import run
from socketio import SimpleClient
from socketio.exceptions import ConnectionError as Refused
from websockets.exceptions import ConnectionClosed, InvalidStatus
from websockets.sync.client import connect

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


def _status(port: int, path: str) -> int:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        connection.request("GET", path)
        return connection.getresponse().status
    finally:
        connection.close()


@pytest.mark.parametrize("server", SERVERS)
def test_every_request_arrives_when_the_server_stops_right_after_it(server: str, collector: Collector) -> None:
    path = "/" if any("django_live" in option for option in SERVERS[server]) else "/orders/1"

    def ask(port: int) -> None:
        assert [_status(port, path) for _ in range(3)] == [200, 200, 200]
        if "uwsgi" in SERVERS[server]:
            # It runs nothing at the end of a worker that has not finished, and the caller has the answer before that
            time.sleep(0.3)

    said = run(SERVERS[server], collector, ask)
    assert len(collector.traces()) == 3, said


@pytest.mark.parametrize(
    "command",
    [
        ["gunicorn", "apps.upload_flask:app", "--bind", "127.0.0.1:PORT"],
        ["gunicorn", "apps.upload_flask:app", "--bind", "127.0.0.1:PORT", "--threads", "4"],
        [
            *("uwsgi", "--http-socket", "127.0.0.1:PORT", "--module", "apps.upload_flask:app"),
            *("--enable-threads", "--die-on-term", "--master"),
        ],
        ["gunicorn", "apps.upload_django:application", "--bind", "127.0.0.1:PORT"],
    ],
    ids=["gunicorn", "gunicorn with threads", "uWSGI", "gunicorn with Django"],
)
def test_a_caller_who_leaves_during_an_upload_is_no_failure(command: list[str], collector: Collector) -> None:
    def send(port: int, path: str, *, leaves: bool) -> None:
        with socket.create_connection(("127.0.0.1", port), 5) as connection:
            length = 1_000 if leaves else 0
            connection.sendall(f"POST {path} HTTP/1.1\r\nhost: a\r\ncontent-length: {length}\r\n\r\n".encode())
            if leaves:
                connection.sendall(b"a part")
                time.sleep(0.2)
                # Without an end, as when a phone loses its network
                connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            else:
                connection.recv(1_000)

    def ask(port: int) -> None:
        send(port, "/uploads", leaves=True)
        send(port, "/moves", leaves=False)
        time.sleep(0.3)

    run(command, collector, ask)
    requests = {request["http.route"]: request for request in collector.traces()}
    upload, move = requests["/uploads"], requests["/moves"]
    assert upload["http.response.status_code"] is None
    assert [step for step in upload.walk() if step.failed or step.errors] == []
    assert (move["http.response.status_code"], move.failed) == (500, True)


def test_only_the_process_of_flask_that_runs_the_app_sends_something(collector: Collector) -> None:
    """The other one only watches the files."""

    def ask(port: int) -> None:
        assert _status(port, "/orders/1") == 200

    run(["flask", "--app", FLASK, "run", "--debug", "--port", "PORT"], collector, ask, signal.SIGINT)
    assert [trace.name for trace in collector.traces()] == ["GET /orders/<int:order_id>"]
    assert len({resource["service.instance.id"] for *_, resource in collector.metrics}) == 1


def test_the_address_of_a_websocket_stays_in_the_app(collector: Collector) -> None:
    def ask(port: int) -> None:
        with connect(f"ws://127.0.0.1:{port}/chat/tea?ticket=oolong", proxy=None) as socket:
            assert socket.recv() == "welcome to tea"

    said = run(SERVERS["uvicorn"], collector, ask)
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
def test_every_message_of_flask_sock_is_a_job_and_the_request_lasts_as_long_as_the_chat(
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

    run(command, collector, ask)
    refused, opened, *messages = [trace for trace in collector.traces() if "open" not in trace.name]
    assert (refused.name, refused["http.response.status_code"]) == ("GET /chat/<room>", 401)
    assert (opened.name, opened["http.response.status_code"]) == ("GET /chat/<room>", 101)
    assert not opened.failed
    assert opened["fw.answered_ms"] < 40
    assert opened.ended_at >= messages[-1].ended_at
    assert [message.name for message in messages] == ["WS /chat/<room> message"] * 3
    assert [[step.name for step in message.children] for message in messages] == [["look_up"], ["look_up"], []]
    assert [message.failed for message in messages] == [False, False, True]
    assert messages[2].errors[0]["exception.message"] == "No chat"
    # The app waited between the messages, and that belongs to none of them
    assert all(trace.ended_at - trace.started_at < 40_000_000 for trace in messages)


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

    run(["gunicorn", CHAT, "--bind", "127.0.0.1:PORT", "--threads", "16"], collector, ask)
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
