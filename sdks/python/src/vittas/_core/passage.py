"""One function of the chain that a request passes through, such as a middleware.

A middleware works twice, before it calls what is behind it and after that returns. Those are two steps, so neither of
them counts the time of the others. The second one is only sent when it did something."""

import enum
from types import TracebackType
from typing import Literal, NamedTuple

from opentelemetry.context import Context, attach, create_key, get_current

from .causes import is_same
from .safely import report_mistake
from .step import Step, StepOptions, start_step

_PASSAGE = create_key("vittas-passage")


class _State(enum.Enum):
    BEFORE = enum.auto()
    WAITING = enum.auto()
    AFTER = enum.auto()
    LEFT = enum.auto()


class Halves(NamedTuple):
    before: StepOptions
    after: StepOptions


def halves_of(options: StepOptions) -> Halves:
    """What a function does before and after the others. Made once for each function."""
    return Halves(options, options.named(f"{options.name} after next()").lazy())


class Passage:
    """Goes around the function with `with`. What the function calls next has to be inside `behind`."""

    __slots__ = ("_after", "_before", "_outer", "_passing", "_state", "_step")

    def __init__(self, halves: Halves) -> None:
        self._before, self._after = halves
        self._step: Step | None = None
        self._state = _State.BEFORE
        # What went wrong behind this function, which passes through it on the way out
        self._passing: BaseException | None = None

    def __enter__(self) -> "Passage":
        try:
            self._outer = get_current()
            self._begin(self._before)
        except Exception:
            report_mistake()
        return self

    def _begin(self, options: StepOptions) -> None:
        self._step = start_step(options, self._outer)
        if self._step is not None:
            attach(Context({**self._step.context(self._outer), _PASSAGE: self}))

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> Literal[False]:
        try:
            attach(self._outer)
            self._leave(error)
        except Exception:
            report_mistake()
        return False

    def _leave(self, error: BaseException | None) -> None:
        state, self._state = self._state, _State.LEFT
        passing, self._passing = self._passing, None
        if self._step is None:
            return
        if error is not None and passing is not None and is_same(error, passing):
            error = None
        # Who answered the request is worth knowing, however fast it was
        if state is _State.BEFORE and error is None:
            self._step.keep()
        # It failed without waiting for the functions behind it, as a timeout does
        if state is _State.WAITING and error is not None:
            self._step = start_step(self._after, self._outer)
        if self._step is not None:
            self._step.end(error)

    def _pause(self) -> None:
        if self._step is not None and self._state is not _State.LEFT:
            self._step.end()
            self._state = _State.WAITING
        attach(self._outer)

    def _resume(self, error: BaseException | None) -> None:
        # After a timeout, the functions behind this one still run
        if self._step is not None and self._state is _State.WAITING:
            self._passing = error
            self._state = _State.AFTER
            self._begin(self._after)


class behind:  # noqa: N801
    """Around everything that comes after a middleware. What runs in here is next to the middleware, not inside it."""

    __slots__ = ("_passage",)

    def __enter__(self) -> None:
        self._passage: Passage | None = get_current().get(_PASSAGE)  # type: ignore[assignment]
        if self._passage is not None:
            try:
                self._passage._pause()
            except Exception:
                report_mistake()

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> Literal[False]:
        if self._passage is not None:
            try:
                self._passage._resume(error)
            except Exception:
                report_mistake()
        return False
