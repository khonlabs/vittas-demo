"""What runs while the SDK is on."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Protocol

from opentelemetry.context import Context
from opentelemetry.trace import Span, SpanKind

from .layer import Layer, layer_of


class Tracer(Protocol):
    """Makes the spans of steps, such as a tracer of OpenTelemetry."""

    def start_span(
        self, name: str, context: Context, kind: SpanKind, attributes: dict[str, Any], *, start_time: int
    ) -> Span: ...


@dataclass(slots=True)
class Runtime:
    framework: str
    tracer: Tracer
    # Whether the SDK set up OpenTelemetry itself. If not, the app decides what is sent and where to.
    owns_provider: bool
    layers: Mapping[str, Layer] = field(default_factory=dict)
    flush: Callable[[], None] = lambda: None


_running: Runtime | None = None


def running() -> Runtime | None:
    return _running


def run(runtime: Runtime | None) -> None:
    global _running
    _running = runtime


def layer_named(name: str, fallback: Layer) -> Layer:
    """What the app says about a step, or else what its name says."""
    declared = _running.layers.get(name) if _running else None
    return declared or layer_of(name, fallback)
