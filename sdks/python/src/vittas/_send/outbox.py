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
# A batch has at most so many items, or so many letters of text
_MAX_BATCH = 2_048
_MAX_BATCH_WEIGHT = 2_000_000
# Vittas takes at most 16 MB at a time
_MAX_BODY = 4 * 1024 * 1024
# Dropping new data is better than using memory without end. So much only waits outside of a batch when the thread gets
# no time, because the app needs all of it, or when there is no room for another batch.
_MAX_ITEMS = 16_384
_MAX_WEIGHT = 32 * 1024 * 1024
# The same for batches. They are compressed, so this is enough for about 200,000 steps.
_MAX_WAITING = 16 * 1024 * 1024
# Most restarts of Vittas take a moment. Later tries come less often, but still notice soon that it is back.
_FIRST_REST = 0.5
_LONGEST_REST = 5.0

Encode = Callable[[Sequence[Any]], bytes]
Weigh = Callable[[Any], int]


class Outbox:
    """One kind of data. The app adds items, and the thread makes batches of them."""

    def __init__(self, signal: Signal, address: str, encode: Encode, weigh: Weigh, connection: Connection) -> None:
        self._signal: Signal = signal
        self._address = address
        self._encode = encode
        self._weigh = weigh
        self._connection = connection
        self._bell = Bell()
        self.clear()

    def clear(self) -> None:
        self._items: deque[tuple[Any, int]] = deque()
        # About how many letters the items keep in memory. Threads change this and the next number without a lock,
        # because the handler of a signal can interrupt whoever holds one, and then wait for the thread that sends.
        # Python without its global lock can count wrong here, so it starts again whenever nothing waits.
        self._weight = 0
        self._dropped = 0
        self._batches: deque[bytes] = deque()

    def belong_to(self, bell: Bell) -> None:
        self._bell = bell

    @property
    def is_empty(self) -> bool:
        return not self._items and not self._batches

    @property
    def _has_full_batch(self) -> bool:
        return len(self._items) >= _MAX_BATCH or self._weight >= _MAX_BATCH_WEIGHT

    @safely
    def add(self, item: Any) -> None:
        if len(self._items) >= _MAX_ITEMS or self._weight >= _MAX_WEIGHT:
            self._dropped += 1
            return
        had_full_batch = self._has_full_batch
        weight = self._weigh(item)
        self._items.append((item, weight))
        self._weight += weight
        if self._has_full_batch and not had_full_batch:
            self._bell.ring()

    def take_dropped(self) -> int:
        """How many items found no room since the last time someone asked."""
        dropped, self._dropped = self._dropped, 0
        return dropped

    def _take(self) -> list[Any]:
        """The oldest items, as many as fit into one batch."""
        taken: list[Any] = []
        weight = 0
        while self._items and len(taken) < _MAX_BATCH and weight < _MAX_BATCH_WEIGHT:
            item, its_weight = self._items.popleft()
            taken.append(item)
            weight += its_weight
        self._weight = self._weight - weight if self._items else 0
        return taken

    def pack(self, *, only_full: bool = False) -> bool:
        """Says whether there was room for everything."""
        while self._has_full_batch if only_full else self._items:
            if sum(map(len, self._batches)) >= _MAX_WAITING:
                return False
            self._pack(self._take())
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
                self._connection.dropped(sum(outbox.take_dropped() for outbox in self._outboxes))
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
            outbox.pack(only_full=True)

    def _deliver(self) -> bool:
        """Says whether Vittas took all batches."""
        rests = []
        for outbox in self._outboxes:
            rest = outbox.deliver(self._pack_full_batches)
            if rest is None:
                continue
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
