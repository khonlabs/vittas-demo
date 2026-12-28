"""An exception that a step ended with."""

import asyncio

from opentelemetry.trace import Span, Status, StatusCode

from .causes import is_constraint, message_of, type_of
from .entry import Event, Outcome
from .invalid import invalid_fields
from .layer import Layer
from .stack import describe_stack, stack_of

# They stop work that nobody needs any more. What made them stop is recorded where it happened.
_STOPPED = (asyncio.CancelledError, GeneratorExit)


class Failure:
    """Reads the exception right away and lets go of it. Frameworks change it while they make an answer from it, and it
    holds on to all variables of the functions that it passed through."""

    __slots__ = ("_event", "_invalid", "_is_answer", "_is_constraint", "_is_stop", "_message", "_stack", "_type")

    def __init__(
        self,
        error: BaseException,
        server: str | None = None,
        *,
        event: Event | None = None,
        is_answer: bool = False,
    ) -> None:
        self._type = type_of(error)
        self._message = message_of(error, server)
        self._stack = stack_of(error)
        self._invalid = invalid_fields(error)
        self._is_constraint = is_constraint(error)
        self._is_stop = isinstance(error, _STOPPED)
        # It was made for telling the caller what is wrong, over a protocol without a status
        self._is_answer = is_answer
        self._event = event or Event()

    def record(self, span: Span, layer: Layer, outcome: Outcome) -> None:
        span.set_attribute("error.type", self._type)
        if not self._is_failure(layer, Outcome.REJECTED if self._event.is_expected else outcome):
            if self._invalid:
                span.set_attribute("fw.invalid", self._invalid)
            return
        span.set_status(Status(StatusCode.ERROR, self._message))
        if not self._event.is_recorded:
            self._event.is_recorded = True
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
        if self._is_answer or self._is_stop:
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
