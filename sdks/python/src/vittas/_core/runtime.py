"""What runs while the SDK is on."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

from opentelemetry.trace import Span, SpanContext, SpanKind

from .layer import Layer, layer_of


class Tracer(Protocol):
    """Makes the spans of steps."""

    def start_span(
        self, name: str, parent: SpanContext | None, kind: SpanKind, attributes: dict[str, Any], *, start_time: int
    ) -> Span: ...


@dataclass(slots=True)
class Runtime:
    framework: str
    tracer: Tracer
    layers: Mapping[str, Layer] = field(default_factory=dict)
    flush: Callable[[], None] = lambda: None
    # For a process that turns out not to run the app
    stop: Callable[[], None] = lambda: None
    # Lets libraries that use OpenTelemetry send to Vittas, unless the app has set it up for itself. Says whether
    # they do.
    offer: Callable[[], bool | None] = lambda: False
    # Whether spans of others belong between our steps. If not, neither of the two sees the other.
    is_offered: bool = False
    _is_settled: bool = False

    def settle(self) -> None:
        """Before the first request or job. An app can set up OpenTelemetry after it started the SDK, until then."""
        if not self._is_settled:
            self.is_offered = bool(self.offer())
            self._is_settled = True

    def stay_apart(self) -> None:
        """For an app that uses OpenTelemetry without setting it up for the whole process, which nobody else can see."""
        self._is_settled = True


_running: Runtime | None = None


def running() -> Runtime | None:
    return _running


def settle() -> None:
    """Has to come before a request or job reads the context, because which one it is depends on this."""
    if _running is not None:
        _running.settle()


def run(runtime: Runtime | None) -> None:
    global _running
    _running = runtime


def layer_named(name: str, fallback: Layer) -> Layer:
    """What the app says about a step, or else what its name says."""
    declared = _running.layers.get(name) if _running else None
    return declared or layer_of(name, fallback)
