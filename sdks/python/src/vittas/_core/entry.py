"""The request or job that steps belong to."""

import enum
import threading
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING

from opentelemetry.util.types import AttributeValue

from .causes import causes_of
from .safely import safely

if TYPE_CHECKING:
    from .failure import Failure
    from .step import Step

# Work that goes on for hours can fail again and again. One exception passes through at most 100 steps, so when more
# than this are waiting, the app has long dealt with the first ones.
_MAX_UNDECIDED = 200
# An exception holds on to all variables of the functions that it passed through, so only the latest ones are kept.
# That is enough for as many parts of a request to fail at the same time.
_MAX_KNOWN = 32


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


class Entry:
    """Whether an exception in a step is a failure depends on how its request ends: a service that finds nothing
    raises one as well, and the caller gets a 404 for it. So the steps wait for the end."""

    __slots__ = ("_known", "_lock", "_open", "_undecided", "attributes", "has_ended", "hidden", "name")

    def __init__(self) -> None:
        # See `make_lock`
        self._lock = threading.RLock()
        self._undecided: deque[Callable[[Outcome], None]] = deque()
        # Exceptions with the IDs of those that caused them, which nothing else can get while they are kept here
        self._known: deque[tuple[BaseException, set[int], Event]] = deque(maxlen=_MAX_KNOWN)
        # Steps that nobody else ends for sure, in the order in which they started
        self._open: dict[Step, None] = {}
        self.has_ended = False
        # What went wrong although the answer says that all is well, as in GraphQL
        self.hidden: Failure | None = None
        # What the caller asked for, when the address does not say it, as in GraphQL
        self.name = ""
        self.attributes: Mapping[str, AttributeValue] = {}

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

    def leave(self, step: "Step") -> None:
        self._open.pop(step, None)

    def decide(self, outcome: Outcome) -> None:
        """Work that failed first goes first, so an exception is recorded in the deepest step."""
        with self._lock:
            undecided, still_open = [*self._undecided], [*self._open]
            self._undecided.clear()
            self._open.clear()
            # They lead to this entry as well, so Python could not free them until it looks for such circles
            self._known.clear()
            self.has_ended = True
        for work in undecided:
            safely(work)(outcome)
        for step in still_open:
            step.end()

    def event_of(self, error: BaseException) -> Event:
        causes = {id(cause) for cause in causes_of(error)}
        with self._lock:
            for known, its_causes, event in self._known:
                if id(known) in causes or id(error) in its_causes:
                    return event
            event = Event()
            self._known.append((error, causes, event))
            return event

    def answer(self, error: BaseException, status: int) -> None:
        """Remembers that the framework told the caller what is wrong, because a middleware can make another answer
        from that, such as a redirect."""
        if Outcome.of(status) is Outcome.REJECTED:
            self.event_of(error).is_expected = True
