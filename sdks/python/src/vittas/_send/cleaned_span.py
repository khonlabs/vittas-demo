"""Gives spans of other instrumentation the same shape as the steps of the SDK, without personal data."""

import functools
import re
from urllib.parse import urlsplit

from opentelemetry.context import Context
from opentelemetry.sdk.trace import Event, ReadableSpan, Span, SpanProcessor
from opentelemetry.trace import SpanKind, Status
from opentelemetry.util.types import AttributeValue

from vittas._core.clean import MAX_SQL, clean_message, clean_path, clean_sql, clean_url, summarize_sql
from vittas._core.safely import report_mistake, safely
from vittas._core.step import current_step

SCOPE = "vittas"

# Attributes that instrumentation may send. Everything else is dropped, such as IP, user agent and query string.
_ALLOWED = {
    "db.namespace",
    "db.operation.name",
    "db.query.text",
    "db.response.status_code",
    "db.system.name",
    "error.type",
    "graphql.operation.name",
    "graphql.operation.type",
    "http.request.body.size",
    "http.request.method",
    "http.response.body.size",
    "http.response.status_code",
    "http.route",
    "server.address",
    "server.port",
    "url.full",
    "url.path",
    "url.scheme",
}
# The packages for Python still send the names from before 2023, unless the app asks for the new ones
_NEW_NAMES = {
    "db.name": "db.namespace",
    "db.statement": "db.query.text",
    "db.system": "db.system.name",
    "http.method": "http.request.method",
    "http.scheme": "url.scheme",
    "http.status_code": "http.response.status_code",
    "http.url": "url.full",
    "net.peer.name": "server.address",
    "net.peer.port": "server.port",
}
# Libraries that measure other libraries. Spans that the app makes itself are sent as they are.
_INSTRUMENTATION = re.compile(r"^opentelemetry\.instrumentation|otel|^(?:fastapi|starlette)$")


def _scope_of(span: ReadableSpan) -> str:
    return span.instrumentation_scope.name if span.instrumentation_scope else ""


@functools.lru_cache(maxsize=512)
def _read_query(query: str, system: str) -> tuple[str, str]:
    text = clean_sql(query, system)
    return text, summarize_sql(text)


def _clean_event(event: Event) -> Event:
    """What Python prints for an exception repeats the messages of all its causes, and lines of code."""
    if event.name != "exception":
        return event
    given = event.attributes or {}
    kind, message = str(given.get("exception.type", "")), clean_message(str(given.get("exception.message", "")))
    frames = [line for line in str(given.get("exception.stacktrace", "")).splitlines() if line.startswith('  File "')]
    cleaned = {
        "exception.type": kind,
        "exception.message": message,
        "exception.stacktrace": "\n".join(["Traceback (most recent call last):", *frames, f"{kind}: {message}"]),
    }
    return Event(event.name, cleaned, event.timestamp)


def _clean(span: ReadableSpan) -> ReadableSpan:
    """An address or a query that cannot be cleaned is not sent, instead of sending it as it is."""
    kept: dict[str, AttributeValue] = {}
    for given, value in (span.attributes or {}).items():
        name = _NEW_NAMES.get(given, given)
        if name in _ALLOWED:
            kept[name] = value
    name = span.name
    if (address := kept.pop("url.full", None)) is not None:
        cleaned = clean_url(urlsplit(str(address)))
        kept["url.full"] = cleaned.url
        name = f"{kept.get('http.request.method', '')} {cleaned.target}".strip()
    if "url.path" in kept:
        kept["url.path"] = clean_path(str(kept["url.path"]))
    if (query := kept.pop("db.query.text", None)) is not None:
        kept["db.query.text"], name = _read_query(str(query)[:MAX_SQL], str(kept.get("db.system.name", "")))
    kept["fw.native"] = "HTTP request" if span.kind is SpanKind.SERVER else _scope_of(span)
    return ReadableSpan(
        name=name,
        context=span.context,
        parent=span.parent,
        resource=span.resource,
        attributes=kept,
        events=[_clean_event(event) for event in span.events],
        links=span.links,
        kind=span.kind,
        status=Status(span.status.status_code, clean_message(span.status.description or "") or None),
        start_time=span.start_time,
        end_time=span.end_time,
        instrumentation_scope=span.instrumentation_scope,
    )


class Cleaner(SpanProcessor):
    def __init__(self, following: SpanProcessor) -> None:
        self._following = following

    @safely
    def on_start(self, span: Span, parent_context: Context | None = None) -> None:
        # Something ran inside the step, so it is sent however short it was
        if _scope_of(span) != SCOPE and (step := current_step(parent_context)) is not None:
            step.keep()

    def on_end(self, span: ReadableSpan) -> None:
        try:
            if _INSTRUMENTATION.search(_scope_of(span)):
                span = _clean(span)
        except Exception:
            report_mistake()
            return
        self._following.on_end(span)

    def shutdown(self) -> None:
        self._following.shutdown()

    def force_flush(self, timeout_millis: int = 30_000) -> bool:
        return self._following.force_flush(timeout_millis)
