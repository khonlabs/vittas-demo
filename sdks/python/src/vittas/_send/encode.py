"""Writes spans and lines of the log the way OTLP wants them, as protobuf.

The encoder of OpenTelemetry makes an object for every attribute, which costs an app more than measuring the request
did. Most of what our spans say is the same every time, so here each attribute is written once and then used again.
The numbers are those of the fields in `opentelemetry/proto/trace/v1/trace.proto` and `logs/v1/logs.proto`, which never
change."""

import functools
import struct
import time
from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any, NamedTuple, TypeVar

from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.util.instrumentation import InstrumentationScope
from opentelemetry.trace import SpanContext, Status, StatusCode

from vittas._core.safely import safely

Item = TypeVar("Item")

# Longer text is a payload that slipped in, not a description of the problem
MAX_LENGTH = 16_384
# While one thread works, no other can, also not the one that answers requests. So it stops after this many.
_TURN = 128
# Whether the parent of a span is in another process
_IS_LOCAL = 0x100
_IS_REMOTE = 0x300

_times = struct.Struct("<BQBQ").pack
_flags = struct.Struct("<BI").pack
_bits = struct.Struct("<I").pack
_kind = struct.Struct("<BB").pack
_time = struct.Struct("<BQ").pack
_float = struct.Struct("<Bd").pack


def _varint(number: int) -> bytes:
    written = bytearray()
    while number > 0x7F:
        written.append(number & 0x7F | 0x80)
        number >>= 7
    written.append(number)
    return bytes(written)


_SMALL = [_varint(number) for number in range(2048)]


def _number(number: int) -> bytes:
    return _SMALL[number] if number < 2048 else _varint(number)


def _bytes(tag: bytes, value: bytes) -> bytes:
    return b"%b%b%b" % (tag, _number(len(value)), value)


def _text(tag: bytes, value: str) -> bytes:
    # Half of a character can't be written, and must not cost the whole batch
    return _bytes(tag, value[:MAX_LENGTH].encode("utf-8", "replace"))


def _value(value: Any) -> bytes:
    if isinstance(value, str):
        return _text(b"\x0a", value)
    if isinstance(value, bool):
        return b"\x10\x01" if value else b"\x10\x00"
    if isinstance(value, int):
        # Negative numbers count down from the largest one
        fits = -(2**63) <= value < 2**63
        return b"\x18" + _number(value & 0xFFFFFFFFFFFFFFFF) if fits else _text(b"\x0a", str(value))
    if isinstance(value, float):
        return _float(0x21, value)
    if isinstance(value, bytes):
        return _bytes(b"\x3a", value[:MAX_LENGTH])
    if isinstance(value, Mapping):
        return _bytes(b"\x32", b"".join(_attributes(b"\x0a", value)))
    if isinstance(value, Sequence):
        return _bytes(b"\x2a", b"".join(_bytes(b"\x0a", _value(item)) for item in value))
    return b"" if value is None else _text(b"\x0a", str(value))


def _attribute(tag: bytes, name: str, value: Any) -> bytes:
    return _bytes(tag, _text(b"\x0a", name) + _bytes(b"\x12", _value(value)))


# `1`, `1.0` and `True` are the same key without `typed`
_known_attribute = functools.lru_cache(maxsize=2048, typed=True)(_attribute)


def _attributes(tag: bytes, attributes: Mapping[str, Any]) -> Iterable[bytes]:
    for name, value in attributes.items():
        # Long text is seldom the same twice, and would only take up memory
        is_common = type(value) is str and len(value) < 100
        yield (_known_attribute if is_common else _attribute)(tag, name, value)


def _event(event: Any) -> bytes:
    parts = [_time(0x09, event.timestamp), _text(b"\x12", event.name)]
    return _bytes(b"\x5a", b"".join([*parts, *_attributes(b"\x1a", event.attributes or {})]))


def _state(context: SpanContext) -> bytes:
    return _text(b"\x1a", context.trace_state.to_header()) if context.trace_state else b""


def _link(link: Any) -> bytes:
    context = link.context
    ids = b"\x0a\x10%b\x12\x08%b%b" % (_trace_id(context), _span_id(context), _state(context))
    flags = _flags(0x35, _IS_REMOTE if context.is_remote else _IS_LOCAL)
    return _bytes(b"\x6a", b"".join([ids, *_attributes(b"\x22", link.attributes or {}), flags]))


def _trace_id(context: SpanContext) -> bytes:
    return context.trace_id.to_bytes(16)


def _span_id(context: SpanContext) -> bytes:
    return context.span_id.to_bytes(8)


def _status(status: Status) -> bytes:
    if status.status_code is StatusCode.UNSET:
        return b"\x7a\x00"
    message = _text(b"\x12", status.description) if status.description else b""
    return _bytes(b"\x7a", b"%b\x18%b" % (message, _number(status.status_code.value)))


def _span(span: ReadableSpan) -> bytes:
    context, parent = span.context, span.parent
    if context is None:
        return b""
    parts = [b"\x0a\x10", _trace_id(context), b"\x12\x08", _span_id(context)]
    if context.trace_state:
        parts.append(_state(context))
    if parent is not None:
        parts += b"\x22\x08", _span_id(parent)
    parts += (
        _text(b"\x2a", span.name),
        _kind(0x30, span.kind.value + 1),
        _times(0x39, span.start_time or 0, 0x41, span.end_time or 0),
        *_attributes(b"\x4a", span.attributes or {}),
        *map(_event, span.events),
        *map(_link, span.links),
        _status(span.status),
        b"\x85\x01",
        _bits(_IS_REMOTE if parent is not None and parent.is_remote else _IS_LOCAL),
    )
    return _bytes(b"\x12", b"".join(parts))


def _scope(scope: InstrumentationScope | None) -> bytes:
    if scope is None:
        return b""
    return _bytes(b"\x0a", _text(b"\x0a", scope.name) + _text(b"\x12", scope.version or ""))


def encode_spans(spans: Sequence[ReadableSpan]) -> bytes:
    """Writes what one request to the receiver holds. Spans of the same library stay together."""
    resources: dict[int, dict[int, list[ReadableSpan]]] = defaultdict(lambda: defaultdict(list))
    for span in spans:
        resources[id(span.resource)][id(span.instrumentation_scope)].append(span)
    message = []
    for scopes in resources.values():
        ((first, *_), *_) = scopes.values()
        groups = [(group[0].instrumentation_scope, _in_turns(_span, group)) for group in scopes.values()]
        message.append(_group(first.resource, groups))
    return b"".join(message)


def _group(resource: Resource, scopes: Iterable[tuple[InstrumentationScope | None, Iterable[bytes]]]) -> bytes:
    """What one app sends, by the library that it comes from."""
    parts = [_bytes(b"\x0a", b"".join(_attributes(b"\x0a", resource.attributes)))]
    parts += (_bytes(b"\x12", b"".join([_scope(scope), *items])) for scope, items in scopes)
    return _bytes(b"\x0a", b"".join(parts))


def _in_turns(write: Callable[[Item], bytes], items: Iterable[Item]) -> Iterable[bytes]:
    # One that can't be written must not cost the others
    write_safely = safely(write)
    for index, item in enumerate(items, 1):
        yield write_safely(item) or b""
        if index % _TURN == 0:
            time.sleep(0)


class Line(NamedTuple):
    """One line of a log."""

    logger: str
    at: int
    """In nanoseconds since 1970."""
    severity: int
    """The number that OpenTelemetry has for the level."""
    level: str
    message: str
    values: Mapping[str, Any]
    span: SpanContext | None
    """Where it was written."""


def _line(line: Line) -> bytes:
    parts = [
        _times(0x09, line.at, 0x59, line.at),
        _kind(0x10, line.severity),
        _text(b"\x1a", line.level),
        _bytes(b"\x2a", _value(line.message)),
        *_attributes(b"\x32", line.values),
    ]
    if line.span is not None:
        parts.append(b"\x4a\x10%b\x52\x08%b" % (_trace_id(line.span), _span_id(line.span)))
    return _bytes(b"\x12", b"".join(parts))


def encode_lines(resource: Resource, lines: Iterable[Line]) -> bytes:
    """The same for a log. Lines of the same logger stay together."""
    by_logger: dict[str, list[Line]] = defaultdict(list)
    for line in lines:
        by_logger[line.logger].append(line)
    return _group(
        resource, [(InstrumentationScope(logger), _in_turns(_line, some)) for logger, some in by_logger.items()]
    )
