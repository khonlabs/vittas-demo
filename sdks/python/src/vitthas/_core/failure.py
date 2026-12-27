"""An exception that a step ended with."""

import asyncio

from opentelemetry.trace import Span, Status, StatusCode

from .causes import is_constraint, is_same, message_of, type_of
from .entry import Entry, Outcome
from .invalid import invalid_fields
from .layer import Layer
from .stack import describe_stack, stack_of

# They stop work that nobody needs any more. What made them stop is recorded where it happened.
_STOPPED = (asyncio.CancelledError, GeneratorExit)


class Failure:
    """Reads the exception right away, because frameworks change it while they make an answer from it."""

    __slots__ = ("_is_answer", "_is_constraint", "_message", "_stack", "_type", "error")

    def __init__(self, error: BaseException, server: str | None = None, *, is_answer: bool = False) -> None:
        self.error = error
        self._type = type_of(error)
        self._message = message_of(error, server)
        self._stack = stack_of(error)
        self._is_constraint = is_constraint(error)
        # It was made for telling the caller what is wrong, over a protocol without a status
        self._is_answer = is_answer

    def record(self, span: Span, layer: Layer, outcome: Outcome, entry: Entry | None) -> None:
        span.set_attribute("error.type", self._type)
        if entry is not None and entry.is_expected(self.error):
            outcome = Outcome.REJECTED
        if not self._is_failure(layer, outcome):
            if fields := invalid_fields(self.error):
                span.set_attribute("fw.invalid", fields)
            return
        span.set_status(Status(StatusCode.ERROR, self._message))
        if entry is None or entry.is_new(self.error):
            span.add_event("exception", self.describe())

    def describe(self) -> dict[str, str]:
        about = f"{self._type}: {self._message}" if self._message else self._type
        return {
            "exception.type": self._type,
            "exception.message": self._message,
            "exception.stacktrace": f"{describe_stack(self._stack)}\n{about}",
        }

    def _is_failure(self, layer: Layer, outcome: Outcome) -> bool:
        """Python raises exceptions for things that are expected too, such as an order that does not exist.
        Whether it was expected shows in what the app made of it."""
        if self._is_answer or isinstance(self.error, _STOPPED):
            return False
        match layer:
            case "external":
                return True
            case "db":
                # Such as an email address that is already taken
                return outcome is not Outcome.REJECTED or not self._is_constraint
            case "provider":
                return outcome in {Outcome.FAILED, Outcome.UNKNOWN}
            case _:
                return outcome is not Outcome.REJECTED

    def is_same(self, other: "Failure") -> bool:
        return is_same(self.error, other.error)
