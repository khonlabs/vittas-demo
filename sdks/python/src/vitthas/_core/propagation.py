"""Lets a trace go on in another service or in a job."""

import time
from collections.abc import Mapping

from opentelemetry import trace
from opentelemetry.context import Context, get_current
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

# When a message was sent, in milliseconds since 1970
_SENT_AT = "vitthas-sent-at"
# A trace with a longer gap in the middle says little about either end, so the job gets a trace of its own
_MAX_WAIT_MS = 60_000

_format = TraceContextTextMapPropagator()
# Everything that a message can carry
MESSAGE_HEADERS = ("traceparent", "tracestate", _SENT_AT)


def received_context(headers: Mapping[str, str], outer: Context | None = None) -> Context:
    """The trace that a request or message belongs to. Without a sender, it is the one that `outer` is in."""
    return _format.extract(headers, outer or Context())


def waited_ms(headers: Mapping[str, str]) -> int | None:
    """How long ago a message was sent. Nothing when it does not say."""
    try:
        return max(int(time.time() * 1000) - int(headers.get(_SENT_AT, "")), 0)
    except ValueError:
        return None


def context_of_message(headers: Mapping[str, str]) -> Context:
    return Context() if (waited_ms(headers) or 0) > _MAX_WAIT_MS else received_context(headers)


def is_measured() -> bool:
    return trace.get_current_span().is_recording()


def trace_headers() -> dict[str, str]:
    """What a request to another service has to carry so that it continues this trace."""
    headers: dict[str, str] = {}
    if is_measured():
        _format.inject(headers, get_current())
    return headers


def message_headers() -> dict[str, str]:
    """The same for a message, which can wait before someone handles it."""
    headers = trace_headers()
    if headers:
        headers[_SENT_AT] = str(int(time.time() * 1000))
    return headers
