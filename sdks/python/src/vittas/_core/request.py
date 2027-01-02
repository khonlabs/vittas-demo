"""One request that the app received."""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field

from opentelemetry.context import Context
from opentelemetry.trace import Span, SpanKind, Status, StatusCode
from opentelemetry.util.types import AttributeValue

from .clean import clean_path
from .context import attach, get_current
from .entry import Entry, Outcome
from .open_ended import answered_ms
from .propagation import sender_in
from .runtime import running
from .safely import safely
from .step import Step, StepOptions, current_span, current_step

# Anyone can send any word here, and it becomes a part of the name of the request
_METHOD = re.compile(r"[A-Z]{1,20}")


@dataclass(frozen=True, slots=True)
class Incoming:
    """What is known about a request before the app has seen it."""

    method: str
    scheme: str
    path: str
    host: str | None = None
    port: int | None = None
    size: int | None = None
    # What carries the trace of whoever sent it, with names in lower case
    headers: Mapping[str, str] = field(default_factory=dict)

    @property
    def known_method(self) -> str:
        return self.method if _METHOD.fullmatch(self.method) else "_OTHER"

    def describe(self) -> dict[str, AttributeValue]:
        attributes: dict[str, AttributeValue] = {
            "http.request.method": self.known_method,
            # Such as `/reset-password/<token>`
            "url.path": clean_path(self.path),
            "url.scheme": self.scheme,
        }
        if self.host:
            attributes["server.address"] = self.host
        if self.port is not None:
            attributes["server.port"] = self.port
        if self.size is not None:
            attributes["http.request.body.size"] = self.size
        return attributes


def split_host(host: str) -> tuple[str, int | None]:
    """Takes `localhost:8000` and `[::1]:8000` apart."""
    name, colon, port = host.rpartition(":")
    if colon and port.isdecimal() and len(port) <= 5 and (":" not in name or name.endswith("]")):
        return name, int(port)
    return host, None


def size_in(length: str | None) -> int | None:
    """Reads the header `content-length`, which the caller can fill with anything."""
    return int(length) if length and length.isascii() and length.isdigit() and len(length) < 16 else None


class HTTPRequest:
    __slots__ = ("_first_part", "_headers", "_method", "content_type", "context", "outer", "step")

    def __init__(self, step: Step, method: str, outer: Context) -> None:
        self.step = step
        self._method = method
        self.outer = outer
        self.context = step.context(outer)
        # When these left the app, in milliseconds from the start
        self._headers: float | None = None
        self._first_part: float | None = None
        # Of the answer
        self.content_type: str | None = None

    def send_headers(self) -> None:
        """The headers leave the app now."""
        if self._headers is None:
            self._headers = self.step.passed / 1e6

    def send_part(self, size: int) -> None:
        """A part of the body leaves the app now, and the headers with it at the latest. An empty part is none."""
        if self._first_part is not None:
            return
        self.send_headers()
        if size:
            self._first_part = self.step.passed / 1e6

    def leave(self) -> None:
        """The work of the request is done here, although the answer may still be on its way."""
        attach(self.outer)

    @safely
    def end(self, status: int, route: str | None, size: int | None = None, *, has_left: bool = False) -> None:
        """Ends the request, and decides about every exception inside it.

        `has_left` says that the caller closed the connection before there was an answer."""
        step, entry = self.step, self.step.entry
        if step.has_ended or entry is None:
            return
        passed = step.passed
        # An app that goes on without the body has an answer like any other
        has_left = has_left or (entry.has_lost_caller and status >= 400)
        outcome = Outcome.ABANDONED if has_left else Outcome.of(status)
        if entry.hidden is not None and outcome is Outcome.SUCCEEDED:
            outcome = Outcome.FAILED
        # What the app said itself is the better explanation
        cause = entry.cause if outcome is Outcome.FAILED and entry.hidden is None and step.reported() is None else None
        failures = [failure for failure in (step.reported(), entry.hidden, cause) if failure is not None]
        entry.decide(outcome)
        span = step.span
        for failure in failures:
            failure.record(span, "request", outcome)
        if route:
            span.update_name(f"{self._method} {route}")
            span.set_attribute("http.route", route)
        if entry.name:
            span.update_name(entry.name)
            span.set_attributes(entry.attributes)
        # Nobody got the error page that the app made for a caller who was gone
        if not has_left:
            span.set_attribute("http.response.status_code", status)
            # An answer to HEAD tells how long the body would be, and leaves it out
            sent = 0 if self._method == "HEAD" else size
            if sent is not None:
                span.set_attribute("http.response.body.size", sent)
        began = answered_ms(
            self._method,
            None if has_left else status,
            self.content_type,
            headers=self._headers,
            first_part=self._first_part,
            end=passed / 1e6,
        )
        if began is not None:
            span.set_attribute("fw.answered_ms", began)
        if outcome is Outcome.FAILED and not failures:
            span.set_status(Status(StatusCode.ERROR))
        step.end_quietly(passed)


def _sender_of(incoming: Incoming, outer: Context) -> Span | None:
    """Another service, or the app itself, which can also send a request to itself without a server in between."""
    if (sender := sender_in(incoming.headers)) is not None:
        return sender
    around = current_step(outer)
    # A request that raised an exception does not clean up after itself, so that the log of the server finds it.
    # What comes next in the same task is another request.
    is_left_over = around is not None and around.options.layer == "request" and around.has_ended
    return None if is_left_over else current_span(outer)


@safely
def start_request(incoming: Incoming) -> HTTPRequest | None:
    """Starts the span that all steps of a request go under. The work of the request has to run in its context."""
    runtime = running()
    if runtime is None:
        return None
    runtime.settle()
    outer = get_current()
    # An app can call itself, from a step that is too short to be sent on its own
    if (enclosing := current_step(outer)) is not None:
        enclosing.keep()
    options = StepOptions(incoming.known_method, "request", "HTTP request", incoming.describe(), kind=SpanKind.SERVER)
    step = Step(runtime, options, entry=Entry(), parent=_sender_of(incoming, outer))
    step.keep()
    step.span  # noqa: B018
    request = HTTPRequest(step, incoming.known_method, outer)
    attach(request.context)
    return request
