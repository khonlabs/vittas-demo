"""Our encoder has to write what the one of OpenTelemetry writes, only faster."""

import warnings
from typing import Any

import pytest
from opentelemetry.exporter.otlp.proto.common.trace_encoder import encode_spans as encode_officially
from opentelemetry.proto.collector.logs.v1.logs_service_pb2 import ExportLogsServiceRequest
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import Event, ReadableSpan
from opentelemetry.sdk.util.instrumentation import InstrumentationScope
from opentelemetry.trace import Link, SpanContext, SpanKind, Status, StatusCode, TraceFlags, TraceState

from vittas._send.encode import Line, encode_lines, encode_spans

RESOURCE = Resource({"service.name": "shop"})
SCOPE = InstrumentationScope("vittas", "1.0")


def context(span: int = 0xAB, **about: Any) -> SpanContext:
    return SpanContext(0x1234, span, **{"is_remote": False, "trace_flags": TraceFlags(1), **about})


def span(**about: Any) -> ReadableSpan:
    given = {
        "name": "read_order",
        "context": context(),
        "resource": RESOURCE,
        "instrumentation_scope": SCOPE,
        "start_time": 1_800_000_000_000_000_000,
        "end_time": 1_800_000_000_000_500_000,
        "status": Status(StatusCode.UNSET),
    }
    return ReadableSpan(**{**given, **about})


@pytest.mark.parametrize(
    "spans",
    [
        [span()],
        [span(kind=kind) for kind in SpanKind],
        [span(parent=context(0xCD)), span(parent=context(0xCD, is_remote=True))],
        [span(context=context(trace_state=TraceState([("a", "1"), ("b", "2")])))],
        [span(attributes={"text": "ไทย", "yes": True, "no": False, "one": 1, "float": 1.0, "empty": ""})],
        [
            span(
                attributes={
                    "minus": -1,
                    "large": 2**62,
                    "300": 300,
                    "list": ("a", "b"),
                    "numbers": [1, 2.5],
                    "none": [],
                }
            )
        ],
        [span(status=Status(StatusCode.ERROR, "broken")), span(status=Status(StatusCode.OK))],
        [span(events=[Event("exception", {"exception.type": "KeyError"}, 5), Event("empty", None, 6)])],
        [span(links=[Link(context(0xEF, is_remote=True), {"why": "retry"})])],
        [span(name=f"step {number}") for number in range(100)],
        [span(attributes={"long": "x" * 5000})],
        [
            span(),
            span(instrumentation_scope=InstrumentationScope("other")),
            span(resource=Resource({"a": "b"})),
            span(),
        ],
    ],
)
def test_spans_are_written_like_opentelemetry_writes_them(spans: list[ReadableSpan]) -> None:
    ours = ExportTraceServiceRequest.FromString(encode_spans(spans))
    assert ours == ExportTraceServiceRequest.FromString(encode_officially(spans).SerializeToString())


def test_one_strange_value_does_not_cost_the_whole_batch() -> None:
    values = {"half": "\ud800", "huge": 2**80, "object": object, "long": "x" * 20_000}
    with warnings.catch_warnings(action="error"):
        sent = ExportTraceServiceRequest.FromString(encode_spans([span(attributes=values)]))
    attributes = {
        each.key: each.value.string_value for each in sent.resource_spans[0].scope_spans[0].spans[0].attributes
    }
    assert attributes == {"half": "?", "huge": str(2**80), "object": "<class 'object'>", "long": "x" * 16_384}


def test_a_span_that_cannot_be_written_costs_only_itself() -> None:
    broken = span()
    broken._start_time = "now"  # type: ignore[assignment]
    sent = ExportTraceServiceRequest.FromString(encode_spans([span(name="first"), broken, span(name="last")]))
    assert [each.name for each in sent.resource_spans[0].scope_spans[0].spans] == ["first", "last"]


def test_lines_of_the_log_are_grouped_by_who_wrote_them() -> None:
    def line(logger: str, message: str, **about: Any) -> Line:
        return Line(logger, 5, 13, "warn", message, about, context() if about else None)

    sent = ExportLogsServiceRequest.FromString(
        encode_lines(
            RESOURCE, [line("shop", "one", tea="oolong", weight={"g": 2}), line("db", "two"), line("shop", "3")]
        )
    )
    (resource,) = sent.resource_logs
    assert resource.resource.attributes[0].value.string_value == "shop"
    assert [(scope.scope.name, len(scope.log_records)) for scope in resource.scope_logs] == [("shop", 2), ("db", 1)]
    first, last = resource.scope_logs[0].log_records
    assert (first.body.string_value, first.severity_text, first.severity_number, first.time_unix_nano) == (
        "one",
        "warn",
        13,
        5,
    )
    assert (int.from_bytes(first.trace_id), int.from_bytes(first.span_id)) == (0x1234, 0xAB)
    assert first.attributes[1].value.kvlist_value.values[0].value.int_value == 2
    assert (last.trace_id, last.span_id) == (b"", b"")
