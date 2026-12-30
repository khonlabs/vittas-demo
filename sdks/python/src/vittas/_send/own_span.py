"""The spans of the SDK itself.

The ones of OpenTelemetry protect every attribute with a lock and copy the span when it ends. A step is written by one
thread and then never again, so it needs neither, and a request has many of them."""

import random
import time
from collections.abc import Callable, Mapping
from typing import Any

from opentelemetry import trace
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import Event, ReadableSpan
from opentelemetry.sdk.util.instrumentation import InstrumentationScope
from opentelemetry.trace import Link, SpanContext, SpanKind, Status, StatusCode, TraceFlags
from opentelemetry.util.types import AttributeValue

from vittas._core.failure import Failure
from vittas._core.forks import in_each_copy

_SAMPLED = TraceFlags(TraceFlags.SAMPLED)
# An app can make the numbers of `random` repeat themselves, such as for a model, and a copy of the process would go on
# with the same ones
_ids = random.Random()
in_each_copy(_ids.seed)


class OwnSpan(ReadableSpan, trace.Span):
    def __init__(
        self, on_end: Callable[[ReadableSpan], None], attributes: dict[str, AttributeValue], **about: Any
    ) -> None:
        super().__init__(attributes=attributes, **about)
        self._on_end = on_end
        self._own_attributes = attributes
        self._own_events: list[Event] = []
        self._own_links: list[Link] = []
        self._events, self._links = self._own_events, self._own_links

    def get_span_context(self) -> SpanContext:
        return self._context  # type: ignore[return-value]

    def is_recording(self) -> bool:
        return self._end_time is None

    def end(self, end_time: int | None = None) -> None:
        if self.is_recording():
            self._end_time = time.time_ns() if end_time is None else end_time
            self._on_end(self)

    def set_attribute(self, key: str, value: AttributeValue) -> None:
        self._own_attributes[key] = value

    def set_attributes(self, attributes: Mapping[str, AttributeValue]) -> None:
        self._own_attributes.update(attributes)

    def add_event(self, name: str, attributes: Mapping[str, Any] | None = None, timestamp: int | None = None) -> None:
        self._own_events.append(Event(name, dict(attributes or {}), timestamp))

    def add_link(self, context: SpanContext, attributes: Mapping[str, Any] | None = None) -> None:
        self._own_links.append(Link(context, dict(attributes or {})))

    def update_name(self, name: str) -> None:
        self._name = name

    def set_status(self, status: Status | StatusCode, description: str | None = None) -> None:
        # When someone says that all is well, that is the last word
        if self._status.status_code is not StatusCode.OK:
            self._status = status if isinstance(status, Status) else Status(status, description)

    def record_exception(
        self,
        exception: BaseException,
        attributes: Mapping[str, Any] | None = None,
        timestamp: int | None = None,
        escaped: bool = False,
    ) -> None:
        self.add_event("exception", {**Failure(exception).describe(), **(attributes or {})}, timestamp)


class OwnTracer:
    def __init__(self, on_end: Callable[[ReadableSpan], None], resource: Resource, scope: InstrumentationScope) -> None:
        self._on_end = on_end
        self._resource = resource
        self._scope = scope

    def start_span(
        self,
        name: str,
        parent: SpanContext | None,
        kind: SpanKind,
        attributes: dict[str, AttributeValue],
        *,
        start_time: int,
    ) -> OwnSpan:
        return OwnSpan(
            self._on_end,
            attributes,
            name=name,
            context=SpanContext(
                parent.trace_id if parent else _ids.getrandbits(128) or 1,
                _ids.getrandbits(64) or 1,
                is_remote=False,
                # Services that keep only a part of their traces go by this, so whoever starts a trace decides.
                # Vittas gets every step anyway.
                trace_flags=parent.trace_flags if parent else _SAMPLED,
                trace_state=parent.trace_state if parent else None,
            ),
            parent=parent,
            resource=self._resource,
            kind=kind,
            start_time=start_time,
            instrumentation_scope=self._scope,
        )
