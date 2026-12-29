"""Lets a trace go on in another service or in a job."""

import time
from collections.abc import Mapping

from opentelemetry import trace
from opentelemetry.context import Context
from opentelemetry.trace import Span
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

from .step import current_span

# When a message was sent, in milliseconds since 1970
_SENT_AT = "vittas-sent-at"
# A trace with a longer gap in the middle says little about either end, so the job gets a trace of its own
_MAX_WAIT_MS = 60_000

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


def trace_headers() -> dict[str, str]:
    """What a request to another service has to carry so that it continues this trace."""
    headers: dict[str, str] = {}
    if (span := current_span()) is not None:
        _format.inject(headers, trace.set_span_in_context(span, Context()))
    return headers


def message_headers() -> dict[str, str]:
    """The same for a message, which can wait before someone handles it."""
    headers = trace_headers()
    if headers:
        headers[_SENT_AT] = str(int(time.time() * 1000))
    return headers
