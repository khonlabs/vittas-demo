"""What happens to data on its way to Vittas, also when Vittas is away or says no."""

import gzip
import signal
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from typing import Any

import pytest
from collector import Collector

from vittas._send import connection as connections
from vittas._send import outbox as outboxes
from vittas._send.bell import Bell
from vittas._send.connection import Answer, Connection
from vittas._send.outbox import Outbox, Sender
from vittas._send.settings import Signal

SIGNALS: tuple[Signal, ...] = ("traces", "logs", "metrics")


@pytest.fixture(autouse=True)
def _working(collector: Collector) -> Iterator[None]:
    collector.clear()
    yield
    collector.status, collector.headers = 200, {}


@pytest.fixture
def warnings(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """What the app hears."""
    said: list[str] = []
    monkeypatch.setattr(connections, "warn", said.append)
    return said


@pytest.fixture
def connection(collector: Collector, warnings: list[str]) -> Connection:
    return Connection(collector.endpoint, "key")


def _encode(items: Sequence[Any]) -> bytes:
    return b"".join(items)


def _outbox(connection: Connection, collector: Collector, encode: Callable[..., bytes] = _encode) -> Outbox:
    return Outbox("traces", f"{collector.endpoint}/none", encode, len, connection)


def _nothing() -> None:
    pass


def test_a_batch_waits_until_vittas_is_back_and_then_comes_with_the_same_bytes(
    collector: Collector, connection: Connection, warnings: list[str]
) -> None:
    outbox = _outbox(connection, collector)
    collector.status = 503
    for number in range(4):
        outbox.add(b"%d" % number)
        outbox.pack()
        assert outbox.deliver() == 0
    assert warnings == [
        f"Vittas at {collector.endpoint} is busy or restarting. The data is kept and sent again until it gets through. "
        "Your app keeps working as usual."
    ]
    first = collector.bodies[0]
    assert collector.bodies == [first] * 4

    collector.status = 200
    assert outbox.deliver() is None
    assert outbox.is_empty
    # Vittas knows by the bytes which batches it already has
    assert collector.bodies[4] == first
    assert len(collector.bodies) == 8
    assert warnings[1:] == ["Sending data works again"]


def test_a_short_restart_is_not_worth_a_warning(
    collector: Collector, connection: Connection, warnings: list[str]
) -> None:
    collector.status = 502
    assert connection.send("traces", collector.endpoint, b"").is_away
    assert connection.send("traces", collector.endpoint, b"").is_away
    collector.status = 200
    assert not connection.send("traces", collector.endpoint, b"").is_away
    assert (warnings, connection.is_away) == ([], False)


@pytest.mark.parametrize("status", [400, 401, 413, 500])
def test_a_batch_that_vittas_refuses_does_not_keep_the_next_one_waiting(
    collector: Collector, connection: Connection, warnings: list[str], status: int
) -> None:
    outbox = _outbox(connection, collector)
    outbox.add(b"bad")
    outbox.pack()
    collector.status = status
    assert outbox.deliver() is None
    assert outbox.is_empty
    assert len(warnings) == 1


@pytest.mark.parametrize(("asked", "rest"), [("7", 7), ("9999", 60), ("soon", 0), ("-1", 0)])
def test_a_proxy_can_ask_for_a_rest_but_not_for_one_without_end(
    collector: Collector, connection: Connection, asked: str, rest: float
) -> None:
    collector.status, collector.headers = 429, {"retry-after": asked}
    assert connection.send("traces", collector.endpoint, b"") == Answer(is_away=True, rest=rest)


def test_a_redirect_is_not_followed_and_says_where_the_data_belongs(
    collector: Collector, connection: Connection, warnings: list[str]
) -> None:
    collector.status, collector.headers = 301, {"location": "https://vittas.test/v1/traces"}
    connection.send("traces", collector.endpoint, b"")
    assert len(collector.requests) == 1
    assert warnings == [
        f"{collector.endpoint} answered HTTP 301 instead of accepting data. "
        "It wants the data at https://vittas.test/v1/traces"
    ]


def test_a_batch_that_is_refused_is_said_once_and_not_for_every_kind_of_data_and_after_each_success(
    collector: Collector, connection: Connection, warnings: list[str]
) -> None:
    for status in (413, 200, 413, 200, 400):
        collector.status = status
        for kind in SIGNALS:
            connection.send(kind, collector.endpoint, b"")
    assert warnings == [
        f"{collector.endpoint} answered HTTP 413 instead of accepting data",
        f"{collector.endpoint} answered HTTP 400 instead of accepting data",
    ]


@pytest.mark.parametrize("status", [404, 503])
def test_a_receiver_that_is_away_for_every_kind_of_data_is_said_once(
    collector: Collector, connection: Connection, warnings: list[str], status: int
) -> None:
    for answer in (status, status, status, 200):
        collector.status = answer
        for kind in SIGNALS:
            connection.send(kind, collector.endpoint, b"")
    assert len(warnings) == 2
    assert warnings[1] == "Sending data works again"


def test_a_wrong_key_is_said_once_for_every_kind_of_data(
    collector: Collector, connection: Connection, warnings: list[str]
) -> None:
    collector.status = 401
    connection.send("traces", collector.endpoint, b"")
    connection.send("logs", collector.endpoint, b"")
    assert len(warnings) == 1
    collector.status = 200
    connection.send("traces", collector.endpoint, b"")
    assert len(warnings) == 1
    connection.send("logs", collector.endpoint, b"")
    assert warnings[1:] == ["Sending data works again"]


def test_a_password_in_the_address_is_never_shown(warnings: list[str]) -> None:
    connection = Connection("http://shop:hunter2@127.0.0.1:1", "key")
    connection.give_up()
    assert "http://127.0.0.1:1" in warnings[0]
    assert "hunter2" not in warnings[0]


def test_lines_of_a_log_arrive_after_nobody_answered_although_there_are_no_traces(
    collector: Collector, connection: Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_: object) -> tuple[None, dict[str, str]]:
        monkeypatch.undo()
        return None, {}

    traces, lines = _outbox(connection, collector), _outbox(connection, collector)
    monkeypatch.setattr(connection, "_post", refuse)
    sender = Sender(connection, [traces, lines], look=_nothing)
    lines.add(b"line")
    assert sender.flush(5)
    assert lines.is_empty
    assert len(collector.bodies) == 1


def test_what_the_app_does_while_a_backlog_is_sent_is_not_lost(
    collector: Collector, connection: Connection, warnings: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(outboxes, "_MAX_ITEMS", 10)
    monkeypatch.setattr(outboxes, "_MAX_BATCH", 6)
    outbox = _outbox(connection, collector)
    lines = _outbox(connection, collector)

    def send(*_: object) -> Answer:
        # The app goes on while each batch is on its way
        if len(sent) < 5:
            for number in range(6):
                outbox.add(b"step %d" % number)
                lines.add(b"line %d" % number)
        sent.append(1)
        return Answer(is_away=False)

    sent: list[int] = []
    monkeypatch.setattr(connection, "send", send)
    for number in range(5):
        outbox.add(b"%d" % number)
        outbox.pack()
    sender = Sender(connection, [outbox, lines], look=_nothing)
    assert sender.flush(5)
    assert warnings == []


@pytest.mark.parametrize("limit", ["_MAX_ITEMS", "_MAX_WEIGHT"])
def test_memory_has_an_end_while_vittas_is_away(
    collector: Collector,
    connection: Connection,
    warnings: list[str],
    monkeypatch: pytest.MonkeyPatch,
    limit: str,
) -> None:
    monkeypatch.setattr(outboxes, limit, 10)
    monkeypatch.setattr(outboxes, "_MAX_WAITING", 1)
    collector.status = 503
    outbox = _outbox(connection, collector)
    sender = Sender(connection, [outbox], look=_nothing)
    outbox.add(b"0")
    sender.flush(5)
    for _ in range(3):
        for _ in range(20):
            outbox.add(b"1")
        sender.flush(5)
    assert len(warnings) == 2
    assert "new data is dropped for now" in warnings[1]

    collector.status = 200
    collector.bodies.clear()
    while not outbox.is_empty:
        sender.flush(5)
    # What came first is kept, because it says how the trouble began
    assert b"".join(map(gzip.decompress, collector.bodies)) == b"0" + b"1" * 10
    assert warnings[2:] == ["Sending data works again, and 50 steps, lines or numbers are lost"]


def test_long_texts_are_sent_in_several_batches(
    collector: Collector, connection: Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(outboxes, "_MAX_BATCH_WEIGHT", 10)
    outbox = _outbox(connection, collector)
    for _ in range(4):
        outbox.add(b"x" * 9)
    outbox.pack()
    outbox.deliver()
    assert [len(gzip.decompress(body)) for body in collector.bodies] == [18, 18]


def test_a_batch_that_is_too_large_is_split(
    collector: Collector, connection: Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(outboxes, "_MAX_BODY", 10)
    outbox = _outbox(connection, collector)
    for _ in range(8):
        outbox.add(b"abcd")
    outbox.pack()
    outbox.deliver()
    assert len(collector.bodies) == 4


def test_flush_sends_everything_and_says_so(collector: Collector, connection: Connection) -> None:
    outbox = _outbox(connection, collector)
    sender = Sender(connection, [outbox], look=_nothing)
    for number in range(5_000):
        outbox.add(b"%d" % number)
    assert sender.flush(5)
    assert outbox.is_empty


def test_flush_does_not_wait_for_what_the_app_adds_later(
    collector: Collector, connection: Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    outbox = _outbox(connection, collector)

    def send(_signal: str, _address: str, body: bytes) -> Answer:
        # Lines of the log come faster than the network
        outbox.add(b"later")
        sent.append(gzip.decompress(body))
        return Answer(is_away=False)

    sent: list[bytes] = []
    monkeypatch.setattr(connection, "send", send)
    sender = Sender(connection, [outbox], look=_nothing)
    outbox.add(b"first")
    began = time.monotonic()
    assert sender.flush(5)
    assert time.monotonic() - began < 0.5
    assert sent[0] == b"first"


def test_a_thread_that_a_copy_of_the_process_still_has_sends_nothing(
    collector: Collector, connection: Connection, monkeypatch: pytest.MonkeyPatch
) -> None:
    outbox = _outbox(connection, collector)

    def send(_signal: str, _address: str, body: bytes) -> Answer:
        sent.append(gzip.decompress(body))
        if len(sent) == 1:
            # What happens in a copy while the original waits for Vittas. With gevent, its threads go on there.
            sender.start_again()
            outbox.add(b"of the copy")
        return Answer(is_away=False)

    sent: list[bytes] = []
    monkeypatch.setattr(outboxes, "_MAX_BATCH", 1)
    monkeypatch.setattr(connection, "send", send)
    sender = Sender(connection, [outbox], look=_nothing)
    for number in range(3):
        outbox.add(b"%d" % number)
    while not sent:
        time.sleep(0.01)
    assert sender.flush(5)
    assert sent == [b"0", b"of the copy"]
    # Also not when it would look for new work again
    outbox.add(b"later")
    time.sleep(1.2)
    assert sent == [b"0", b"of the copy", b"later"]


def test_flush_does_not_wait_for_a_receiver_that_is_known_to_be_away(warnings: list[str]) -> None:
    connection = Connection("http://127.0.0.1:1", "key")
    outbox = Outbox("traces", "http://127.0.0.1:1/v1/traces", _encode, len, connection)
    sender = Sender(connection, [outbox], look=_nothing)
    outbox.add(b"1")
    assert not sender.flush(5)
    began = time.monotonic()
    assert not sender.flush(5)
    assert time.monotonic() - began < 1
    assert not outbox.is_empty


def test_the_thread_goes_on_after_a_batch_that_cannot_be_encoded(collector: Collector, connection: Connection) -> None:
    def encode(items: Sequence[Any]) -> bytes:
        if b"bad" in items:
            raise ValueError("no")
        return _encode(items)

    outbox = _outbox(connection, collector, encode)
    sender = Sender(connection, [outbox], look=_nothing)
    outbox.add(b"bad")
    assert sender.flush(5)
    outbox.add(b"good")
    assert sender.flush(5)
    assert len(collector.bodies) == 1


def test_a_signal_can_ask_while_it_interrupts_the_ringing() -> None:
    """As when an app has to stop, which can happen at any point of our code."""
    bell, is_over = Bell(), threading.Event()

    def answer() -> None:
        while not is_over.is_set():
            bell.wait(1)
            bell.tell()

    def ask(*_: Any) -> None:
        asked.append(bell.ask(5))
        signal.setitimer(signal.ITIMER_REAL, 0.0005)

    asked: list[bool] = []
    before = signal.signal(signal.SIGALRM, ask)
    threading.Thread(target=answer, daemon=True).start()
    signal.setitimer(signal.ITIMER_REAL, 0.0005)
    while len(asked) < 200:
        bell.ring()
    signal.setitimer(signal.ITIMER_REAL, 0)
    signal.signal(signal.SIGALRM, before)
    is_over.set()
    assert all(asked)
