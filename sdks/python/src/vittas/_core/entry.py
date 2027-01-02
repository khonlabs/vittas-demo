"""The request or job that steps belong to."""

import enum
import threading
import time
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from opentelemetry.util.types import AttributeValue

from .causes import causes_of
from .safely import safely
from .thrown import watch

if TYPE_CHECKING:
    from .failure import Failure
    from .step import Step

# Work that goes on for hours can fail again and again. One exception passes through at most 100 steps, so when more
# than this are waiting, the app has long dealt with the first ones.
_MAX_UNDECIDED = 200
# Enough for as many parts of a request to fail at the same time.
_MAX_KNOWN = 32
# A small method can run thousands of times in one request. When it was too quick to be sent this often, measuring it
# again only costs time.
_MANY = 1_000
# Work that starts this long after its request or job is not a part of it anymore. A thread or timer that it started can
# run for as long as the app does.
_MAX_LEFTOVER_NS = 5_000_000_000
# A step that began before can take longer, such as an import. But one with a loop in it may never end either.
_MAX_LONG_WORK_NS = 600_000_000_000


class Outcome(enum.Enum):
    """What the caller of a request or job got."""

    UNKNOWN = enum.auto()
    """The work goes on after the caller got its answer, or nobody asked for it."""
    SUCCEEDED = enum.auto()
    REJECTED = enum.auto()
    """The app works correctly, and says that the caller made a mistake."""
    FAILED = enum.auto()
    ABANDONED = enum.auto()
    """The caller did not wait for the answer."""

    @staticmethod
    def of(status: int) -> "Outcome":
        if status >= 500:
            return Outcome.FAILED
        return Outcome.REJECTED if status >= 400 else Outcome.SUCCEEDED


@dataclass(slots=True)
class Event:
    """Something that went wrong once. Its exception passes through several steps, and others are made from it."""

    is_expected: bool = False
    is_recorded: bool = False
    # What was read from each exception. The app can have a slow or a strange way to turn one into text.
    read: dict[object, Any] = field(default_factory=dict)


class Entry:
    """Whether an exception in a step is a failure depends on how its request ends: a service that finds nothing
    raises one as well, and the caller gets a 404 for it. So the steps wait for the end."""

    __slots__ = (
        "_around",
        "_ended_at",
        "_known",
        "_lock",
        "_open",
        "_quick",
        "_undecided",
        "attributes",
        "cause",
        "has_lost_caller",
        "hidden",
        "name",
    )

    def __init__(self, around: "Entry | None" = None) -> None:
        """`around` is the request that a job is done in, when it is not done somewhere else."""
        self._around = around
        # See `make_lock`
        self._lock = threading.RLock()
        self._undecided: deque[Callable[[Outcome], None]] = deque()
        # The ID of each exception and those of its causes, which nothing else can get while the first one is there
        self._known: deque[tuple[Callable[[], object], int, set[int], Event]] = deque(maxlen=_MAX_KNOWN)
        # Steps that nobody else ends for sure, in the order in which they started
        self._open: dict[Step, None] = {}
        # How often each lazy step was not worth sending
        self._quick: dict[str, int] = {}
        self._ended_at: int | None = None
        # What went wrong although the answer says that all is well, as in GraphQL
        self.hidden: Failure | None = None
        # What went wrong before the framework made an answer from it. It only counts when the answer is a failure.
        self.cause: Failure | None = None
        # The app could not read all of the body, because the caller is gone
        self.has_lost_caller = False
        # What the caller asked for, when the address does not say it, as in GraphQL
        self.name = ""
        self.attributes: Mapping[str, AttributeValue] = {}

    @property
    def has_ended(self) -> bool:
        return self._ended_at is not None

    def is_long_over(self, *, is_running: bool) -> bool:
        """Whether what runs now only has the context of the request or job because nothing replaced it. `is_running`
        says that the step around the work has not ended."""
        if self._ended_at is None:
            return False
        limit = _MAX_LONG_WORK_NS if is_running else _MAX_LEFTOVER_NS
        return time.perf_counter_ns() - self._ended_at > limit

    def when_decided(self, work: Callable[[Outcome], None]) -> bool:
        """Does the work when it is known how the request or job ended. Says no when it already has."""
        with self._lock:
            if self.has_ended:
                return False
            self._undecided.append(work)
            oldest = self._undecided.popleft() if len(self._undecided) > _MAX_UNDECIDED else None
        if oldest is not None:
            safely(oldest)(Outcome.SUCCEEDED)
        return True

    def end_at_the_latest(self, step: "Step") -> None:
        """Ends the step together with the request or job, if nothing ends it before."""
        with self._lock:
            if not self.has_ended:
                self._open[step] = None

    def count_quick(self, name: str) -> None:
        self._quick[name] = self._quick.get(name, 0) + 1

    def is_always_quick(self, name: str) -> bool:
        return self._quick.get(name, 0) >= _MANY

    def leave(self, step: "Step") -> None:
        self._open.pop(step, None)

    def decide(self, outcome: Outcome) -> None:
        """Work that failed first goes first, so an exception is recorded in the deepest step."""
        with self._lock:
            undecided, still_open = [*self._undecided], [*self._open]
            self._undecided.clear()
            self._open.clear()
            self._known.clear()
            self._ended_at = time.perf_counter_ns()
        for work in undecided:
            safely(work)(outcome)
        for step in still_open:
            step.end()

    def event_of(self, error: BaseException) -> Event:
        causes = {id(cause) for cause in causes_of(error)}
        with self._lock:
            for is_there, known, its_causes, event in self._known:
                if (known in causes or id(error) in its_causes) and is_there() is not None:
                    return event
            # An exception of a job goes on to the request around it, and still went wrong only once
            event = Event() if self._around is None or self._around.has_ended else self._around.event_of(error)
            # One that can't be watched is kept until then
            self._known.append((watch(error) or (lambda: error), id(error), causes, event))
            return event

    def answer(self, error: BaseException, status: int) -> None:
        """Remembers that the framework told the caller what is wrong, because a middleware can make another answer
        from that, such as a redirect."""
        if Outcome.of(status) is Outcome.REJECTED:
            self.event_of(error).is_expected = True
