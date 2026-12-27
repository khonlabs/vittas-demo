"""The request or job that steps belong to."""

import enum
import threading
from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING

from opentelemetry.util.types import AttributeValue

from .causes import is_same
from .safely import safely

if TYPE_CHECKING:
    from .failure import Failure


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


class Entry:
    """Whether an exception in a step is a failure depends on how its request ends: a service that finds nothing
    raises one as well, and the caller gets a 404 for it. So the steps wait for the end."""

    __slots__ = ("_expected", "_lock", "_recorded", "_waiting", "attributes", "has_ended", "hidden", "name")

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._waiting: list[Callable[[Outcome], None]] = []
        # The same exception passes through several steps but is a single event
        self._recorded: list[BaseException] = []
        self._expected: list[BaseException] = []
        self.has_ended = False
        # What went wrong although the answer says that all is well, as in GraphQL
        self.hidden: Failure | None = None
        # What the caller asked for, when the address does not say it, as in GraphQL
        self.name = ""
        self.attributes: Mapping[str, AttributeValue] = {}

    def when_decided(self, work: Callable[[Outcome], None]) -> bool:
        """Does the work when it is known how the request or job ended. Says no when it already has."""
        with self._lock:
            if not self.has_ended:
                self._waiting.append(work)
            return not self.has_ended

    def decide(self, outcome: Outcome) -> None:
        """Work that failed first goes first, so an exception is recorded in the deepest step."""
        with self._lock:
            waiting, self._waiting, self.has_ended = self._waiting, [], True
        for work in waiting:
            safely(work)(outcome)

    def answer(self, error: BaseException, status: int) -> None:
        """Remembers that the framework told the caller what is wrong, because a middleware can make another answer
        from that, such as a redirect."""
        if Outcome.of(status) is Outcome.REJECTED:
            with self._lock:
                self._expected.append(error)

    def is_expected(self, error: BaseException) -> bool:
        return any(is_same(error, known) for known in self._expected)

    def is_new(self, error: BaseException) -> bool:
        """Says whether this exception is a new event, and remembers it."""
        with self._lock:
            if any(is_same(error, known) for known in self._recorded):
                return False
            self._recorded.append(error)
            return True
