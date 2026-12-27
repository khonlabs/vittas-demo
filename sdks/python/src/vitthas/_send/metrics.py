"""Numbers that the app or the SDK measures. The ones that are made before the SDK starts work once it has."""

from collections.abc import Callable, Iterable, Mapping, Sequence

from opentelemetry import metrics
from opentelemetry.metrics import CallbackOptions, Counter, Histogram, Meter, Observation

from vitthas._core.safely import report_mistake
from vitthas._version import SDK_VERSION

Attributes = Mapping[str, str | bool | int | float]


def meter() -> Meter:
    return metrics.get_meter("vitthas", SDK_VERSION)


def counter(name: str, *, unit: str = "", description: str = "") -> Counter:
    """Counts something that happens in the app."""
    return meter().create_counter(name, unit, description)


def histogram(
    name: str, *, unit: str = "", description: str = "", boundaries: Sequence[float] | None = None
) -> Histogram:
    """Measures something whose size matters. Vitthas shows its percentiles."""
    return meter().create_histogram(name, unit, description, explicit_bucket_boundaries_advisory=boundaries)


def gauge(
    name: str,
    read: Callable[[], float],
    *,
    unit: str = "",
    description: str = "",
    attributes: Attributes | None = None,
) -> None:
    """Reads a value that goes up and down each time metrics are sent."""

    def observe(_: CallbackOptions) -> Iterable[Observation]:
        try:
            return [Observation(read(), attributes)]
        except Exception:
            report_mistake()
            return []

    meter().create_observable_gauge(name, [observe], unit, description)
