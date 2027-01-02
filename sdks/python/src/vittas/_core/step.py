"""One part of a request or job.

Most steps are too short to be worth sending. A lazy one is only sent when it took a millisecond, failed, or something
ran inside it, so its span is not made before one of these is known."""

import time
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from types import TracebackType
from typing import Any, Literal

from opentelemetry import trace
from opentelemetry.context import Context, create_key
from opentelemetry.trace import Span, SpanContext, SpanKind, Status, StatusCode
from opentelemetry.util.types import AttributeValue

from .caller_left import says_caller_left
from .context import attach, get_current
from .entry import Entry, Outcome
from .failure import Failure
from .layer import Layer
from .locks import make_lock
from .runtime import Runtime, running
from .safely import report_mistake, safely
from .thrown import remember

# Work that ends faster than this and calls nothing else does not help explain a slow request
_NOTABLE_NS = 1_000_000
# Work that starts itself again and again, such as polling, puts every round inside the one before it.
# Without an end, the first request that started it would keep every round in memory for as long as the app runs.
_MAX_DEPTH = 100


def is_notable(passed: int) -> bool:
    """In nanoseconds."""
    return passed >= _NOTABLE_NS


# Vittas counts each server span as a request. The layer of a request also has steps, such as writing the response,
# so only `start_request` makes a server span.
_KINDS: dict[Layer, SpanKind] = {
    "job": SpanKind.CONSUMER,
    "db": SpanKind.CLIENT,
    "external": SpanKind.CLIENT,
}
# A client that uses another client would show the same work twice
_CLIENTS = {"db", "external"}


@dataclass(frozen=True, slots=True)
class StepOptions:
    """What a step is. Most can be made once and used for every request."""

    name: str
    layer: Layer
    # What the framework calls this step
    native: str
    attributes: Mapping[str, AttributeValue] = field(default_factory=dict)
    is_lazy: bool = False
    # Only for a step whose layer does not say it
    kind: SpanKind | None = None
    # Where the step goes to, such as `db:5432`, for the message of a connection that was refused
    server: str | None = None
    # Exceptions that are a normal way for this work to end
    expected: tuple[type[BaseException], ...] = ()

    def lazy(self) -> "StepOptions":
        return replace(self, is_lazy=True)

    def named(self, name: str) -> "StepOptions":
        return replace(self, name=name)


_STEP = create_key("vittas-step")
# Where OpenTelemetry looks for the span that work belongs to
(SPAN,) = trace.set_span_in_context(trace.INVALID_SPAN, Context())
# Protects what threads change together, for much shorter than a lock of its own would take to make for each step
_lock = make_lock()


class Step:
    __slots__ = (
        "_around",
        "_depth",
        "_ended_at",
        "_failure",
        "_has_ended",
        "_is_kept",
        "_is_undecided",
        "_parent",
        "_runtime",
        "_span",
        "_started_at",
        "_ticks",
        "entry",
        "options",
    )

    def __init__(
        self,
        runtime: Runtime,
        options: StepOptions,
        *,
        entry: Entry | None = None,
        around: "Step | None" = None,
        parent: Span | None = None,
        started_at: int | None = None,
    ) -> None:
        self._runtime = runtime
        self.options = options
        self.entry = entry
        self._around = around
        self._depth: int = around._depth + 1 if around else 0
        # What the span goes under when that is not the step around it, because a library can make spans between the two
        self._parent = parent
        # The clock of the machine can jump, so the time that passes is counted apart
        self._ticks = time.perf_counter_ns()
        now = time.time_ns()
        self._started_at = now if started_at is None else started_at
        self._ticks -= now - self._started_at
        self._span: Span | None = None
        self._is_kept = False
        self._has_ended = False
        self._ended_at = 0
        # It failed, and nobody knows yet what the caller got for it
        self._is_undecided = False
        # What the app said about it with `record_error`
        self._failure: Failure | None = None

    @property
    def has_ended(self) -> bool:
        return self._has_ended

    @property
    def span(self) -> Span:
        """Most lazy steps are never sent, so the span is made when something first needs it."""
        if self._span is None:
            span = self._start_span()
            with _lock:
                self._span = self._span or span
        return self._span

    def _start_span(self) -> Span:
        options = self.options
        framework = self._runtime.framework
        above = self._parent or (None if self._around is None else self._around.span)
        parent = None if above is None else above.get_span_context()
        return self._runtime.tracer.start_span(
            options.name,
            parent if parent is not None and parent.is_valid else None,
            options.kind or _KINDS.get(options.layer, SpanKind.INTERNAL),
            {
                # The worker of a queue may have none
                **({"fw.name": framework} if framework else {}),
                "fw.layer": options.layer,
                "fw.native": options.native,
                **options.attributes,
            },
            start_time=self._started_at,
        )

    def context(self, within: Context) -> Context:
        """The context of work inside this step."""
        return StepSpan(self).context(within)

    def keep(self) -> None:
        """Makes sure that the step is sent, however short it was, because something ran inside it.
        It may already have ended when work it left behind starts."""
        with _lock:
            if self._is_kept:
                return
            self._is_kept = True
            is_ready = self._has_ended and not self._is_undecided
        if self._around:
            self._around.keep()
        if is_ready:
            self._send()

    def _send(self) -> None:
        self.span.end(self._ended_at)

    def report(self, failure: Failure) -> None:
        """Remembers what went wrong, for work that answers by itself instead of raising the exception."""
        self._failure = failure

    def reported(self) -> Failure | None:
        return self._failure

    @safely
    def end(self, error: BaseException | None = None) -> None:
        """An exception waits until it is known what the caller got for it."""
        if isinstance(error, self.options.expected):
            error = None
        failure = self._failure if error is None else self.failure_of(error)
        if failure is None:
            self._finish()
        else:
            self.fail(failure)

    def failure_of(self, error: BaseException, *, is_answer: bool = False) -> Failure:
        event = None if self.entry is None else self.entry.event_of(error)
        if self.entry is not None and event is not None and says_caller_left(error):
            self.entry.has_lost_caller = event.is_expected = True
        is_entry = self._around is None and self.entry is not None
        remember(error, self.span.get_span_context(), is_entry=is_entry)
        return Failure(error, self.options.server, event=event, is_answer=is_answer)

    @property
    def around(self) -> "Step | None":
        return self._around

    @property
    def passed(self) -> int:
        """How long it has been going on, in nanoseconds."""
        return max(time.perf_counter_ns() - self._ticks, 0)

    @safely
    def end_quietly(self, passed: int | None = None) -> None:
        """Ends the step after someone else has said how it went."""
        self._finish(passed)

    def _finish(self, passed: int | None = None, *, is_undecided: bool = False) -> bool:
        """Says whether this was the first time."""
        ended_at = self._started_at + (self.passed if passed is None else passed)
        with _lock:
            if self._has_ended:
                return False
            self._has_ended, self._is_undecided, self._ended_at = True, is_undecided, ended_at
            is_kept = self._is_kept
        if self.entry is not None:
            self.entry.leave(self)
        if is_undecided:
            return True
        if is_kept:
            self._send()
        elif is_notable(ended_at - self._started_at):
            self.keep()
        elif self.entry is not None:
            self.entry.count_quick(self.options.name)
        return True

    def fail(self, failure: Failure) -> None:
        if not self._finish(is_undecided=True):
            return

        def record(outcome: Outcome) -> None:
            try:
                failure.record(self.span, self.options.layer, outcome)
            finally:
                # Also when describing the exception goes wrong
                self._decide()

        if self.entry is None or not self.entry.when_decided(record):
            record(Outcome.UNKNOWN)

    def _decide(self) -> None:
        with _lock:
            self._is_undecided = False
            is_kept = self._is_kept
        if is_kept:
            self._send()
        else:
            self.keep()


class StepSpan(Span):
    """What a context knows about its step. Stands for the span of it until someone needs that one.
    The step itself decides when it ends."""

    __slots__ = ("_step",)

    def __init__(self, step: Step | None) -> None:
        self._step = step

    @property
    def step(self) -> Step | None:
        """Nothing when its request or job has long ended. Everything asks here where it belongs: steps, lines in the
        log, metrics, messages for a queue and spans of the app."""
        step = self._find()
        if step is None or step.entry is None or not step.entry.is_long_over(is_running=not step.has_ended):
            return step
        return None

    def _find(self) -> Step | None:
        return self._step

    def context(self, within: Context) -> Context:
        runtime = running()
        if runtime is not None and runtime.is_offered:
            return Context({**within, SPAN: self, _STEP: self})
        # The app has its own spans, and would find ours between them
        return Context({**within, _STEP: self})

    @property
    def _span(self) -> Span:
        step = self.step
        return trace.INVALID_SPAN if step is None else step.span

    def get_span_context(self) -> SpanContext:
        step = self.step
        if step is None:
            return trace.INVALID_SPAN_CONTEXT
        # Whoever asks for the ID can send it elsewhere, and then the span has to exist
        step.keep()
        return step.span.get_span_context()

    def is_recording(self) -> bool:
        return self.step is not None

    def end(self, end_time: int | None = None) -> None:
        pass

    def set_attributes(self, attributes: Mapping[str, AttributeValue]) -> None:
        self._span.set_attributes(attributes)

    def set_attribute(self, key: str, value: AttributeValue) -> None:
        self._span.set_attribute(key, value)

    def add_event(self, name: str, attributes: Mapping[str, Any] | None = None, timestamp: int | None = None) -> None:
        self._span.add_event(name, attributes, timestamp)

    def add_link(self, context: SpanContext, attributes: Mapping[str, Any] | None = None) -> None:
        self._span.add_link(context, attributes)

    def update_name(self, name: str) -> None:
        self._span.update_name(name)

    def set_status(self, status: Status | StatusCode, description: str | None = None) -> None:
        self._span.set_status(status, description)

    def record_exception(
        self,
        exception: BaseException,
        attributes: Mapping[str, Any] | None = None,
        timestamp: int | None = None,
        escaped: bool = False,
    ) -> None:
        self._span.record_exception(exception, attributes, timestamp, escaped)


def _place_in(context: Context) -> StepSpan | None:
    return context.get(_STEP)  # type: ignore[return-value]


def current_step(context: Context | None = None) -> Step | None:
    """The step that work in this context belongs to."""
    place = _place_in(get_current() if context is None else context)
    return None if place is None else place.step


def current_span(context: Context | None = None) -> Span | None:
    """What work in this context goes under: a step, or the span of a library that was offered the SDK."""
    context = get_current() if context is None else context
    runtime = running()
    if runtime is not None and runtime.is_offered and (span := trace.get_current_span(context)).is_recording():
        return span
    place = _place_in(context)
    return place if place is not None and place.is_recording() else None


def _is_part_of(options: StepOptions, around: Step) -> bool:
    """Says whether a client only does the work of the one around it. A queue can be a database as well."""
    is_same_kind = around.options.layer == options.layer or around.options.kind is SpanKind.PRODUCER
    return options.layer in _CLIENTS and is_same_kind


def is_inside(context: Context) -> bool:
    """Whether there is something that a step could be a part of."""
    return running() is not None and (_place_in(context) is not None or current_span(context) is not None)


def start_step(options: StepOptions, context: Context, started_at: int | None = None) -> Step | None:
    """Starts a step inside the request or job of the context. Outside of one there is nothing to measure."""
    runtime = running()
    if runtime is None:
        return None
    place = _place_in(context)
    around = None if place is None else place.step
    # Mostly nothing is in between, because no library made a span there
    between = None if context.get(SPAN) is place else current_span(context)
    if between is place:
        between = None
    if around is None and between is None:
        return None
    if around is not None:
        if around._depth >= _MAX_DEPTH or (_is_part_of(options, around) and not around.has_ended):
            return None
        if options.is_lazy and around.entry is not None and around.entry.is_always_quick(options.name):
            return None
    step = Step(
        runtime,
        options,
        entry=around.entry if around else None,
        around=around,
        parent=between,
        started_at=started_at,
    )
    if not options.is_lazy:
        step.span  # noqa: B018
        step.keep()
    return step


def go_back(outer: Context, inner: Context) -> None:
    """Leaves a step. What the app has put into the context inside of it stays, such as a span of its own that one
    hook starts and another one ends."""
    # Not `detach`, which complains when a generator goes on in another context
    context = get_current()
    if context is inner or context is outer:
        attach(outer)
        return
    ours = {key for key, each in inner.items() if each is not outer.get(key)}
    if not isinstance(context.get(SPAN), StepSpan):
        ours.discard(SPAN)
    of_app = {key: each for key, each in context.items() if key not in ours}
    attach(Context({**of_app, **{key: outer[key] for key in ours if key in outer}}))


class measure:  # noqa: N801
    """Makes a step of the work inside `with`. The step is nothing outside of a request or job.

    A class, because `contextlib` takes several times longer and adds itself to every stack trace."""

    __slots__ = ("_inner", "_options", "_outer", "step")

    def __init__(self, options: StepOptions | None) -> None:
        # There are none when something went wrong while they were made
        self._options = options
        self.step: Step | None = None

    def __enter__(self) -> Step | None:
        try:
            self._outer = get_current()
            if self._options is not None:
                self.step = start_step(self._options, self._outer)
            if self.step is not None:
                self._inner = self.step.context(self._outer)
                attach(self._inner)
        except Exception:
            report_mistake()
        return self.step

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> Literal[False]:
        if self.step is not None:
            go_back(self._outer, self._inner)
            self.step.end(error)
        return False


class measure_turns:  # noqa: N801
    """One step of work that takes turns with whoever uses it, such as an answer that is made in parts.
    Each turn runs inside `with`, and `end` says that there are no more."""

    __slots__ = ("_has_started", "_inner", "_is_always_ended", "_options", "_outer", "step")

    def __init__(self, options: StepOptions | None, *, is_always_ended: bool = False) -> None:
        self._options = options
        # Whether `end` is called even when the caller leaves in the middle. If not, the end of the request ends it.
        self._is_always_ended = is_always_ended
        self.step: Step | None = None
        self._has_started = False

    def __enter__(self) -> Step | None:
        try:
            self._outer = get_current()
            if not self._has_started:
                self._has_started = True
                if self._options is not None:
                    self.step = start_step(self._options, self._outer)
                if self.step is not None and self.step.entry is not None and not self._is_always_ended:
                    self.step.entry.end_at_the_latest(self.step)
            if self.step is not None:
                self._inner = self.step.context(self._outer)
                attach(self._inner)
        except Exception:
            report_mistake()
        return self.step

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> Literal[False]:
        if self.step is not None:
            go_back(self._outer, self._inner)
        return False

    def end(self, error: BaseException | None = None) -> None:
        if self.step is not None:
            self.step.end(error)
