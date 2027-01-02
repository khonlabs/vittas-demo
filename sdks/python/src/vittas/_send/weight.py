"""About how many letters something keeps in memory while it waits to be sent."""

from collections.abc import Mapping, Sequence

from opentelemetry.sdk.metrics.export import MetricsData
from opentelemetry.sdk.trace import ReadableSpan

from .encode import Line

# What an item has besides its texts
_FRAME = 200
# A number, or what is around a text
_VALUE = 8


def _weight_of(value: object) -> int:
    if isinstance(value, str | bytes):
        return _VALUE + len(value)
    if isinstance(value, Mapping):
        return _VALUE + _weight_of_all(value)
    if isinstance(value, Sequence):
        return _VALUE + sum(map(_weight_of, value))
    return _VALUE


def _weight_of_all(values: Mapping[str, object]) -> int:
    weight = 0
    for value in values.values():
        # Most are texts, and the app waits for this at every step
        weight += len(value) if type(value) is str else _weight_of(value)
    return weight


def weight_of_span(span: ReadableSpan) -> int:
    weight = _FRAME + _weight_of_all(span.attributes or {})
    for event in span.events:
        weight += _FRAME + _weight_of_all(event.attributes or {})
    return weight


def weight_of_line(line: Line) -> int:
    return _FRAME + len(line.message) + _weight_of_all(line.values)


def weight_of_metrics(collected: MetricsData) -> int:
    return _FRAME * sum(
        len(metric.data.data_points)
        for resource in collected.resource_metrics
        for scope in resource.scope_metrics
        for metric in scope.metrics
    )
