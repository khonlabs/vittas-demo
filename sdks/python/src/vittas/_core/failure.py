"""An exception that a step ended with."""

import asyncio

from opentelemetry.trace import Span, Status, StatusCode

from .causes import Explanation, explain, name_of
from .entry import Event, Outcome
from .layer import Layer
from .safely import safely
from .stack import Frame, describe_stack, stack_of

# They stop work that nobody needs any more. What made them stop is recorded where it happened.
_STOPPED = (asyncio.CancelledError, GeneratorExit)


@safely
def _read(error: BaseException, server: str | None) -> tuple[Explanation, list[Frame]]:
    about, root = explain(error, server)
    return about, stack_of(error, root)


class Failure:
    """Reads the exception right away and lets go of it. Frameworks change it while they make an answer from it, and it
    holds on to all variables of the functions that it passed through."""

    __slots__ = ("_about", "_event", "_is_answer", "_is_stop", "_stack")

    def __init__(
        self,
        error: BaseException,
        server: str | None = None,
        *,
        event: Event | None = None,
        is_answer: bool = False,
    ) -> None:
        self._event = event or Event()
        # The exception passes through several steps, and the first one has read it already
        key = id(error), server
        if key not in self._event.read:
            # A mistake in reading it must not hide that something failed
            self._event.read[key] = _read(error, server) or (Explanation(name_of(type(error))), [])
        self._about: Explanation
        self._stack: list[Frame]
        self._about, self._stack = self._event.read[key]
        self._is_stop = isinstance(error, _STOPPED)
        # It was made for telling the caller what is wrong, over a protocol without a status
        self._is_answer = is_answer

    def record(self, span: Span, layer: Layer, outcome: Outcome) -> None:
        about = self._about
        span.set_attribute("error.type", about.type)
        if not self._is_failure(layer, Outcome.REJECTED if self._event.is_expected else outcome):
            if about.invalid:
                span.set_attribute("fw.invalid", about.invalid)
            return
        span.set_status(Status(StatusCode.ERROR, about.message))
        if not self._event.is_recorded:
            self._event.is_recorded = True
            span.add_event("exception", self.describe())

    def describe(self) -> dict[str, str]:
        kind, message = self._about.type, self._about.message
        return {
            "exception.type": kind,
            "exception.message": message,
            "exception.stacktrace": f"{describe_stack(self._stack)}\n{f'{kind}: {message}' if message else kind}",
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
                return outcome is not Outcome.REJECTED or not self._about.is_constraint
            case "provider":
                return outcome in {Outcome.FAILED, Outcome.UNKNOWN}
            case _:
                return outcome is not Outcome.REJECTED
