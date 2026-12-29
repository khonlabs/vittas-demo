"""Numbers that the app or the SDK measures. The ones that are made before the SDK starts count once it has."""

from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any, TypeVar

from opentelemetry import trace
from opentelemetry.context import Context
from opentelemetry.metrics import CallbackOptions, Meter, Observation

from vittas._core.locks import make_lock
from vittas._core.safely import report_mistake, safely
from vittas._core.step import current_span

Attributes = Mapping[str, str | bool | int | float]

_lock = make_lock()
_meter: Meter | None = None


class _Instrument:
    """Lives as long as the process. What it writes to is made anew when the SDK starts, and in each copy of the
    process, because every one of them counts from zero."""

    def __init__(self, make: Callable[[Meter], Any]) -> None:
        self._make = make
        self._real: Any = None

    @safely
    def connect(self, meter: Meter) -> None:
        self._real = self._make(meter)


def _around() -> Context | None:
    """Leads from a number to the request that it was measured in."""
    span = current_span()
    return None if span is None else trace.set_span_in_context(span, Context())


class Counter(_Instrument):
    @safely
    def add(self, amount: float, attributes: Attributes | None = None) -> None:
        if self._real is not None:
            self._real.add(amount, attributes, _around())


class Histogram(_Instrument):
    @safely
    def record(self, amount: float, attributes: Attributes | None = None) -> None:
        if self._real is not None:
            self._real.record(amount, attributes, _around())


Kind = TypeVar("Kind", bound=_Instrument)
_known: dict[tuple[type[_Instrument], str], _Instrument] = {}


def _instrument(kind: type[Kind], name: str, make: Callable[[Meter], Any]) -> Kind:
    """The same one for the same name, because an app can ask for it in every request."""
    with _lock:
        found = _known.get((kind, name))
        if found is None:
            found = _known[kind, name] = kind(make)
            if _meter is not None:
                found.connect(_meter)
    return found  # type: ignore[return-value]


def connect(meter: Meter) -> None:
    global _meter
    with _lock:
        _meter = meter
        for each in _known.values():
            each.connect(meter)


def counter(name: str, *, unit: str = "", description: str = "") -> Counter:
    """Counts something that happens in the app."""
    return _instrument(Counter, name, lambda meter: meter.create_counter(name, unit, description))


def histogram(
    name: str, *, unit: str = "", description: str = "", boundaries: Sequence[float] | None = None
) -> Histogram:
    """Measures something whose size matters. Vittas shows its percentiles."""
    return _instrument(
        Histogram,
        name,
        lambda meter: meter.create_histogram(name, unit, description, explicit_bucket_boundaries_advisory=boundaries),
    )


def observe(name: str, read: Callable[[], Iterable[Observation]], *, unit: str = "", description: str = "") -> None:
    """Reads values that go up and down each time metrics are sent."""

    def callback(_: CallbackOptions) -> Iterable[Observation]:
        try:
            return list(read())
        except Exception:
            report_mistake()
            return []

    _instrument(_Instrument, name, lambda meter: meter.create_observable_gauge(name, [callback], unit, description))


def gauge(
    name: str,
    read: Callable[[], float],
    *,
    unit: str = "",
    description: str = "",
    attributes: Attributes | None = None,
) -> None:
    """Reads a value that goes up and down each time metrics are sent."""
    # The same number can be read for several parts of the app, each with attributes of its own
    observe(name, lambda: [Observation(read(), attributes)], unit=unit, description=description)
