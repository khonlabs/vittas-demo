"""One function of the chain that a request passes through, such as a middleware.

A middleware works twice, before it calls what is behind it and after that returns. Those are two steps, so neither of
them counts the time of the others. The second one is only sent when it did something."""

import enum
import time
from types import TracebackType
from typing import Literal, NamedTuple

from opentelemetry.context import Context, create_key

from .causes import is_same
from .context import attach, get_current
from .locks import make_lock
from .safely import report_mistake
from .step import SPAN, Step, StepOptions, StepSpan, current_step, go_back, is_inside, is_notable, start_step

_PASSAGE = create_key("vittas-passage")
_lock = make_lock()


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


class Passage(StepSpan):
    """Goes around the function with `with`. What the function calls next has to be inside `behind`.

    Its context stands for the half that is running. A function can wait for the others in a task or thread of its own,
    and the one that it started in would never hear about the second half.

    Most middleware comes from libraries and is done in no time. A lazy half only notes when it started, and the step
    is made when something needs it."""

    __slots__ = ("_halves", "_inner", "_options", "_outer", "_passing", "_state", "_ticks")

    is_changing = True

    def __init__(self, halves: Halves) -> None:
        super().__init__(None)
        self._halves = halves
        # The half that is running. Nothing outside of a request, and while the functions behind this one run.
        self._options: StepOptions | None = None
        self._ticks = 0
        self._inner: Context | None = None
        self._state = _State.BEFORE
        # What went wrong behind this function, which passes through it on the way out
        self._passing: BaseException | None = None

    @property
    def step(self) -> Step | None:
        if self._step is None:
            with _lock:
                if self._options is None:
                    # The middleware left some work behind that goes on by itself
                    return current_step(self._outer)
                if self._step is None:
                    passed = time.perf_counter_ns() - self._ticks
                    self._step = start_step(self._options, self._outer, time.time_ns() - passed)
        return self._step

    def __enter__(self) -> "Passage":
        try:
            self._outer = get_current()
            if is_inside(self._outer):
                self._inner = Context({**self.context(self._outer), _PASSAGE: self})
                self._begin(self._halves.before)
        except Exception:
            report_mistake()
        return self

    def _enter(self) -> None:
        """Goes into the context of this function, with what it has put there itself."""
        if self._inner is None:
            return
        context = get_current()
        if context is self._outer:
            attach(self._inner)
            return
        within = {**self.context(context), _PASSAGE: self}
        if (span := context.get(SPAN)) is not self._outer.get(SPAN):
            within[SPAN] = span
        attach(Context(within))

    def _begin(self, options: StepOptions) -> None:
        self._ticks = time.perf_counter_ns()
        self._step, self._options = None, options
        if not options.is_lazy:
            self._step = start_step(options, self._outer)
        self._enter()

    def _end(self, error: BaseException | None = None) -> None:
        """Ends the half that is running."""
        is_wanted = error is not None or is_notable(time.perf_counter_ns() - self._ticks)
        step = self.step if is_wanted else self._step
        self._options = None
        if step is not None:
            step.end(error)

    def __exit__(  # type: ignore[override]
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> Literal[False]:
        try:
            if self._inner is not None:
                go_back(self._outer, self._inner)
                self._leave(error)
        except Exception:
            report_mistake()
        return False

    def _leave(self, error: BaseException | None) -> None:
        state, self._state = self._state, _State.LEFT
        passing, self._passing = self._passing, None
        # It leads here, so Python could not free both until it looks for such circles
        self._inner = None
        if error is not None and passing is not None and is_same(error, passing):
            error = None
        if state is _State.WAITING:
            # It failed without waiting for the functions behind it, as a timeout does
            if error is not None and (step := start_step(self._halves.after, self._outer)) is not None:
                step.end(error)
            return
        # Who answered the request is worth knowing, however fast it was
        if state is _State.BEFORE and error is None and self.step is not None:
            self.step.keep()
        self._end(error)

    def _pause(self) -> None:
        if self._state is not _State.LEFT:
            self._end()
            self._state = _State.WAITING
        if self._inner is not None:
            go_back(self._outer, self._inner)

    def _resume(self, error: BaseException | None) -> None:
        # After a timeout, the functions behind this one still run
        if self._state is _State.WAITING:
            self._passing = error
            self._state = _State.AFTER
            self._begin(self._halves.after)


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
