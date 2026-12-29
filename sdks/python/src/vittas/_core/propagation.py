"""Lets a trace go on in another service or in a job."""

import time
from collections.abc import Mapping

from opentelemetry import trace
from opentelemetry.context import Context, create_key
from opentelemetry.trace import NonRecordingSpan, Span, SpanContext, TraceFlags
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

from .context import get_current
from .step import StepSpan, current_span

# When a message was sent, in milliseconds since 1970
_SENT_AT = "vittas-sent-at"
# A trace with a longer gap in the middle says little about either end, so the job gets a trace of its own
_MAX_WAIT_MS = 60_000

_DECISION = create_key("vittas-decision")

_format = TraceContextTextMapPropagator()
# Everything that a message can carry
MESSAGE_HEADERS = ("traceparent", "tracestate", _SENT_AT)


def sender_in(headers: Mapping[str, str]) -> Span | None:
    """The span in another service or process that a request or message comes from."""
    sender = trace.get_current_span(_format.extract(headers, Context()))
    return sender if sender.get_span_context().is_valid else None


def waited_ms(headers: Mapping[str, str]) -> int | None:
    """How long ago a message was sent. Nothing when it does not say."""
    try:
        return max(int(time.time() * 1000) - int(headers.get(_SENT_AT, "")), 0)
    except ValueError:
        return None


def sender_of_message(headers: Mapping[str, str]) -> Span | None:
    return None if (waited_ms(headers) or 0) > _MAX_WAIT_MS else sender_in(headers)


def _decision() -> TraceFlags | None:
    """Whether an app with an OpenTelemetry of its own records what it does now. The next service follows that."""
    span = trace.get_current_span()
    # A step of ours decided nothing, and asking for its ID would send one that has nothing to say
    if not isinstance(span, StepSpan) and (own := span.get_span_context()).is_valid:
        return own.trace_flags
    return get_current().get(_DECISION)  # type: ignore[return-value]


def with_decision(context: Context) -> Context:
    """For a thread, which has our context and not the one of the app."""
    decision = _decision()
    return context if decision is None else Context({**context, _DECISION: decision})


def _as_decided(ours: SpanContext) -> SpanContext:
    decision = _decision()
    if decision is None or decision.sampled == ours.trace_flags.sampled:
        return ours
    flags = TraceFlags(ours.trace_flags ^ TraceFlags.SAMPLED)
    return SpanContext(ours.trace_id, ours.span_id, ours.is_remote, flags, ours.trace_state)


def trace_headers() -> dict[str, str]:
    """What a request to another service has to carry so that it continues this trace."""
    headers: dict[str, str] = {}
    if (span := current_span()) is not None:
        sender = NonRecordingSpan(_as_decided(span.get_span_context()))
        _format.inject(headers, trace.set_span_in_context(sender, Context()))
    return headers


def message_headers() -> dict[str, str]:
    """The same for a message, which can wait before someone handles it."""
    headers = trace_headers()
    if headers:
        headers[_SENT_AT] = str(int(time.time() * 1000))
    return headers
