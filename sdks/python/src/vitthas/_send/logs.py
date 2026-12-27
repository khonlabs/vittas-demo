"""Sends the lines that the app writes to its log, at the step that wrote them."""

import datetime
import decimal
import enum
import json
import logging
import math
import threading
import uuid
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager
from typing import Any

from opentelemetry.context import get_current

from vitthas._core.clean import HIDDEN, hide_secrets, is_secret
from vitthas._core.failure import Failure
from vitthas._core.imports import when_imported
from vitthas._core.safely import safely

try:
    from opentelemetry.exporter.otlp.proto.http.log_exporter import OTLPLogExporter
    from opentelemetry.logs import SeverityNumber, set_logger_provider
    from opentelemetry.sdk.logs import LoggerProvider
    from opentelemetry.sdk.logs.export import BatchLogRecordProcessor
except ImportError:
    # Before OpenTelemetry 1.46
    from opentelemetry._logs import SeverityNumber, set_logger_provider  # type: ignore[assignment]
    from opentelemetry.exporter.otlp.proto.http._log_exporter import OTLPLogExporter  # type: ignore[assignment]
    from opentelemetry.sdk._logs import LoggerProvider  # type: ignore[assignment]
    from opentelemetry.sdk._logs.export import BatchLogRecordProcessor  # type: ignore[assignment]

__all__ = ["BatchLogRecordProcessor", "LoggerProvider", "OTLPLogExporter", "capture", "unheard"]

# Longer than this is a payload that someone printed whole
_MAX_MESSAGE = 8_192
# How deep to look for secrets in what was logged
_MAX_NESTING = 6

# Lines about requests, which are sent as requests already. These also have IP addresses and query strings in them.
_ACCESS_LOGS = {
    "daphne.access",
    "django.channels.server",
    "django.server",
    "granian.access",
    "gunicorn.access",
    "hypercorn.access",
    "uvicorn.access",
}
# What Python itself, servers and frameworks put on a line, which is not what the app wanted to say with it
_NOT_FROM_APP = {
    *logging.LogRecord("", 0, "", 0, "", (), None).__dict__,
    "asctime",
    "color_message",
    "message",
    "request",
    "server_time",
    "status_code",
    "taskName",
}

_LEVELS = [
    (logging.CRITICAL, "fatal", SeverityNumber.FATAL),
    (logging.ERROR, "error", SeverityNumber.ERROR),
    (logging.WARNING, "warn", SeverityNumber.WARN),
    (logging.INFO, "info", SeverityNumber.INFO),
    (logging.DEBUG, "debug", SeverityNumber.DEBUG),
    (-math.inf, "trace", SeverityNumber.TRACE),
]


class _Thread(threading.local):
    # A line goes from one library to another, such as from `logging` to Loguru, but it is one line
    is_taken = False
    # The SDK sends data, and what the HTTP client says about it does not belong into the log of the app
    is_unheard = False


_thread = _Thread()


@contextmanager
def unheard() -> Iterator[None]:
    _thread.is_unheard = True
    try:
        yield
    finally:
        _thread.is_unheard = False


def _without_secrets(value: object, name: str = "", depth: int = 0) -> Any:
    """What an app logged can be any value. Gives nothing for objects, because what they say about themselves can be
    private."""
    match value:
        case bool() | int() | float():
            return value
        case str() if not isinstance(value, enum.Enum):
            return HIDDEN if is_secret(name) else hide_secrets(value)
        case enum.Enum():
            return _without_secrets(value.value, name, depth)
        case datetime.date() | datetime.time() | datetime.timedelta() | decimal.Decimal() | uuid.UUID():
            return HIDDEN if is_secret(name) else str(value)
        case Mapping() | list() | tuple() | set() | frozenset() if is_secret(name):
            return HIDDEN
        case Mapping() | list() | tuple() | set() | frozenset() if depth == _MAX_NESTING:
            return None
        case Mapping():
            inside = {str(key): _without_secrets(item, str(key), depth + 1) for key, item in value.items()}
            return {key: item for key, item in inside.items() if item is not None}
        case list() | tuple() | set() | frozenset():
            items = (_without_secrets(item, "", depth + 1) for item in value)
            return [item for item in items if item is not None]
    return None


class _Lines:
    def __init__(self, provider: LoggerProvider) -> None:
        self._provider = provider
        self._loggers: dict[str, Any] = {}

    def send(
        self,
        logger: str,
        level: float,
        at: float,
        message: str,
        values: Mapping[str, object],
        error: BaseException | None,
    ) -> None:
        """Sends one line that the app already wrote."""
        attributes = _without_secrets(values)
        if error is not None:
            attributes.update(Failure(error).describe())
        name, severity = next((name, severity) for least, name, severity in _LEVELS if level >= least)
        if logger not in self._loggers:
            self._loggers[logger] = self._provider.get_logger(logger)
        self._loggers[logger].emit(
            timestamp=int(at * 1e9),
            # The step that wrote a line is worth showing, however short it was, and this asks for its ID
            context=get_current(),
            severity_number=severity,
            severity_text=name,
            body=hide_secrets(message.strip()[:_MAX_MESSAGE]),
            attributes=attributes,
        )


def _structured(message: object) -> dict[str, Any] | None:
    """What structlog makes of a line: a map, or the same as JSON."""
    if isinstance(message, str) and message.startswith("{") and '"event"' in message:
        try:
            message = json.loads(message)
        except ValueError:
            return None
    return message if isinstance(message, dict) and isinstance(message.get("event"), str) else None


# What structlog writes next to the message although the line has it already
_OF_STRUCTLOG = {"event", "exc_info", "exception", "level", "logger", "timestamp"}


def _is_written(logger: logging.Logger, record: logging.LogRecord) -> bool:
    """Lines that the app leaves out of its own log are not sent either."""
    current: logging.Logger | None = logger
    has_handler = False
    while current is not None:
        for handler in current.handlers:
            if not isinstance(handler, logging.NullHandler):
                has_handler = True
                if record.levelno >= handler.level:
                    return True
        current = current.parent if current.propagate else None
    fallback = logging.lastResort
    return not has_handler and fallback is not None and record.levelno >= fallback.level


@safely
def _send_record(lines: _Lines, logger: logging.Logger, record: logging.LogRecord) -> None:
    name = record.name
    if name in _ACCESS_LOGS or name.startswith("opentelemetry.") or not _is_written(logger, record):
        return
    values: dict[str, Any] = {
        key: value for key, value in record.__dict__.items() if key not in _NOT_FROM_APP and not key.startswith("_")
    }
    if (written := _structured(record.msg)) is not None:
        message = written["event"]
        values.update(
            {key: value for key, value in written.items() if key not in _OF_STRUCTLOG and not key.startswith("_")}
        )
    else:
        message = record.getMessage()
    error = record.exc_info[1] if isinstance(record.exc_info, tuple) else None
    lines.send(name, record.levelno, record.created, message, values, error)


def _capture_logging(lines: _Lines) -> None:
    original = logging.Logger.callHandlers

    def call_handlers(self: logging.Logger, record: logging.LogRecord) -> None:
        if _thread.is_unheard:
            return
        if _thread.is_taken:
            original(self, record)
            return
        _thread.is_taken = True
        try:
            # First, so what the filters of the app take out of the line is not sent
            original(self, record)
            _send_record(lines, self, record)
        finally:
            _thread.is_taken = False

    logging.Logger.callHandlers = call_handlers  # type: ignore[method-assign, unused-ignore]


@safely
def _send_loguru(lines: _Lines, record: Mapping[str, Any]) -> None:
    error = record["exception"].value if record["exception"] else None
    lines.send(
        record["name"] or "loguru",
        record["level"].no,
        record["time"].timestamp(),
        record["message"],
        record["extra"],
        error,
    )


def _capture_loguru(lines: _Lines) -> None:
    """The usual way is to add a place to write to, but `logger.remove()` in the settings of an app takes it away."""
    from loguru._handler import Handler  # type: ignore[import-not-found,unused-ignore]

    original: Callable[..., None] = Handler.emit
    latest = threading.local()

    def emit(self: Any, record: Mapping[str, Any], *args: Any, **kwargs: Any) -> None:
        # Every place that the line is written to gets the same record
        if _thread.is_taken or getattr(latest, "record", None) is record:
            original(self, record, *args, **kwargs)
            return
        _thread.is_taken = True
        latest.record = record
        try:
            original(self, record, *args, **kwargs)
            _send_loguru(lines, record)
        finally:
            _thread.is_taken = False

    Handler.emit = emit  # type: ignore[method-assign]


def capture(provider: LoggerProvider) -> None:
    set_logger_provider(provider)
    lines = _Lines(provider)
    _capture_logging(lines)
    when_imported("loguru._handler", lambda: _capture_loguru(lines))
