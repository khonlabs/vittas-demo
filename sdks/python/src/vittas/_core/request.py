"""One request that the app received."""

from collections.abc import Mapping
from dataclasses import dataclass, field

from opentelemetry import trace
from opentelemetry.context import Context, attach, get_current
from opentelemetry.trace import Status, StatusCode
from opentelemetry.util.types import AttributeValue

from .clean import clean_path
from .entry import Entry, Outcome
from .propagation import received_context
from .runtime import running
from .safely import safely
from .step import Step, StepOptions, current_step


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

    def describe(self) -> dict[str, AttributeValue]:
        attributes: dict[str, AttributeValue] = {
            "http.request.method": self.method,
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
    if colon and port.isdecimal() and (":" not in name or name.endswith("]")):
        return name, int(port)
    return host, None


def size_in(length: str | None) -> int | None:
    """Reads the header `content-length`, which the caller can fill with anything."""
    return int(length) if length and length.isascii() and length.isdigit() and len(length) < 16 else None


class HTTPRequest:
    __slots__ = ("_is_foreign", "_method", "context", "outer", "step")

    def __init__(self, step: Step, method: str, outer: Context, *, is_foreign: bool) -> None:
        self.step = step
        self._method = method
        self.outer = outer
        # The app measures its requests with OpenTelemetry by itself
        self._is_foreign = is_foreign
        self.context = step.context(outer)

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
        outcome = Outcome.ABANDONED if has_left else Outcome.of(status)
        if entry.hidden is not None and outcome is Outcome.SUCCEEDED:
            outcome = Outcome.FAILED
        entry.decide(outcome)
        for failure in (step.reported(), entry.hidden):
            if failure is not None:
                failure.record(step.span, "request", outcome)
        if self._is_foreign:
            step.discard()
            return
        span = step.span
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
        if outcome is Outcome.FAILED and step.reported() is None and entry.hidden is None:
            span.set_status(Status(StatusCode.ERROR))
        step.end_quietly()


@safely
def start_request(incoming: Incoming) -> HTTPRequest | None:
    """Starts the span that all steps of a request go under. The work of the request has to run in its context."""
    runtime = running()
    if runtime is None:
        return None
    outer = get_current()
    options = StepOptions(incoming.method, "request", "HTTP request", incoming.describe())
    around = trace.get_current_span(outer)
    if around.is_recording() and not runtime.owns_provider:
        step = Step(runtime, options, entry=Entry(), parent=outer)
        step.adopt(around)
        request = HTTPRequest(step, incoming.method, outer, is_foreign=True)
    else:
        # An app can call itself, from a step that is too short to be sent on its own
        if (enclosing := current_step(outer)) is not None:
            enclosing.keep()
        step = Step(runtime, options, entry=Entry(), parent=received_context(incoming.headers, outer))
        step.keep()
        step.span  # noqa: B018
        request = HTTPRequest(step, incoming.method, outer, is_foreign=False)
    attach(request.context)
    return request
