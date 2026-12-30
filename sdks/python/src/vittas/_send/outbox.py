"""What waits until Vittas has it, and the one thread that sends it.

Vittas can be away for a while, such as for an update. Nothing is lost then, because a batch stays here until it was
accepted. Sending one twice is safe, because Vittas knows the bytes that it already has."""

import gzip
import threading
import time
from collections import deque
from collections.abc import Callable, Sequence
from typing import Any

from opentelemetry.context import _SUPPRESS_INSTRUMENTATION_KEY, Context, attach

from vittas._core.forks import is_only_copied
from vittas._core.safely import report_mistake, safely

from .bell import Bell
from .connection import Connection
from .settings import Signal

# The first trace should show up as soon as the user tries a request
_INTERVAL = 1.0
_MAX_BATCH = 2_048
# Vittas takes at most 16 MB at a time
_MAX_BODY = 4 * 1024 * 1024
# Dropping new data is better than using memory without end. Items are only this many when the thread gets no time,
# because the app needs all of it. The bytes are compressed, and enough for about 200,000 steps.
_MAX_ITEMS = 16_384
_MAX_WAITING = 16 * 1024 * 1024
# Most restarts of Vittas take a moment. Later tries come less often, but still notice soon that it is back.
_FIRST_REST = 0.5
_LONGEST_REST = 5.0

Encode = Callable[[Sequence[Any]], bytes]


class Outbox:
    """One kind of data. The app adds items, and the thread makes batches of them."""

    def __init__(self, signal: Signal, address: str, encode: Encode, connection: Connection) -> None:
        self._signal: Signal = signal
        self._address = address
        self._encode = encode
        self._connection = connection
        self._bell = Bell()
        self.clear()

    def clear(self) -> None:
        self._items: deque[Any] = deque()
        self._batches: deque[bytes] = deque()

    def belong_to(self, bell: Bell) -> None:
        self._bell = bell

    @property
    def is_empty(self) -> bool:
        return not self._items and not self._batches

    def add(self, item: Any) -> None:
        count = len(self._items)
        if count >= _MAX_ITEMS:
            self._connection.dropped()
            return
        self._items.append(item)
        if count == _MAX_BATCH:
            self._bell.ring()

    def pack(self, least: int = 1) -> bool:
        """Says whether there was room for everything."""
        while len(self._items) >= least:
            if sum(map(len, self._batches)) >= _MAX_WAITING:
                return False
            self._pack([self._items.popleft() for _ in range(min(len(self._items), _MAX_BATCH))])
        return True

    def _pack(self, items: Sequence[Any]) -> None:
        body = safely(self._encode)(items)
        if body is None:
            return
        if len(body) > _MAX_BODY and len(items) > 1:
            middle = len(items) // 2
            self._pack(items[:middle])
            self._pack(items[middle:])
            return
        # The fastest level is almost as small, because the items repeat themselves
        self._batches.append(gzip.compress(body, compresslevel=1, mtime=0))

    def deliver(self, meanwhile: Callable[[], None] = lambda: None) -> float | None:
        """Sends batch by batch. When Vittas is away, gives how long it wants to be left alone."""
        # Those that are made meanwhile come next time, or a busy app would keep the other kinds of data waiting
        batches = self._batches
        for _ in range(len(batches)):
            answer = self._connection.send(self._signal, self._address, batches[0])
            if answer.is_away:
                return answer.rest
            batches.popleft()
            if batches is not self._batches:
                # The process was copied meanwhile, and these belong to the original
                break
            meanwhile()
        return None


class Sender:
    """The thread that sends."""

    def __init__(self, connection: Connection, outboxes: Sequence[Outbox], *, look: Callable[[], None]) -> None:
        self._connection = connection
        self._outboxes = outboxes
        self._look = safely(look)
        self._start()

    def _start(self) -> None:
        self._bell = Bell()
        self._rests_until = 0.0
        self._tries = 0
        for outbox in self._outboxes:
            outbox.belong_to(self._bell)
        if is_only_copied():
            return
        threading.Thread(target=self._run, args=(self._bell,), name="vittas", daemon=True).start()

    def start_again(self) -> None:
        """In a copy of the process, which has no threads. What the original has not sent yet is not its own."""
        self._connection.open()
        for outbox in self._outboxes:
            outbox.clear()
        self._start()

    def flush(self, timeout: float) -> bool:
        """Says whether everything was sent."""
        return self._bell.ask(timeout) and not self._connection.is_away

    def _run(self, bell: Bell) -> None:
        # What the app uses to measure its HTTP requests is not for ours
        attach(Context({_SUPPRESS_INSTRUMENTATION_KEY: True}))
        while True:
            rest = self._rests_until - time.monotonic()
            pause = min(rest, _INTERVAL) if rest > 0 else _INTERVAL
            is_asked = bell.wait(0 if bell.is_awaited else pause)
            if bell is not self._bell:
                bell.sleep()
            is_done = False
            try:
                self._look()
                have_room = [outbox.pack() for outbox in self._outboxes]
                if is_asked or time.monotonic() >= self._rests_until:
                    is_done = self._deliver() and all(have_room)
            except Exception:
                report_mistake()
            # Something can wait again already, because an app that still works adds more all the time
            if is_done or self._connection.is_away:
                bell.tell()

    def _pack_full_batches(self) -> None:
        """While many batches are sent, such as after Vittas was away. Only so many items can wait outside of one."""
        for outbox in self._outboxes:
            outbox.pack(_MAX_BATCH)

    def _deliver(self) -> bool:
        """Says whether Vittas took all batches."""
        rests = []
        for outbox in self._outboxes:
            rest = outbox.deliver(self._pack_full_batches)
            if rest is not None:
                rests.append(rest)
            if self._connection.is_silent:
                # The others would not get through either
                break
        if not rests:
            self._tries = 0
            return True
        usual = min(_FIRST_REST * 2**self._tries, _LONGEST_REST)
        self._tries = min(self._tries + 1, 10)
        self._rests_until = time.monotonic() + max(usual, *rests)
        return False
