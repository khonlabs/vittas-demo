"""Sends the lines that the app writes to its log, at the step that wrote them."""

import datetime
import decimal
import enum
import json
import logging
import math
import os
import re
import threading
import uuid
from collections.abc import Callable, Mapping, Sequence
from typing import Any, TypeVar

from vittas._core.clean import HIDDEN, MAX_TEXT, clean_message, clean_path, hide_secrets, is_secret
from vittas._core.failure import Failure
from vittas._core.imports import when_imported
from vittas._core.safely import safely
from vittas._core.step import current_span

from .encode import Line
from .library_lines import clean_text, is_from_library, text_of
from .quiet import is_unheard

# How deep to look into what was logged, and how many letters to take from it. The rest is a payload, not a description.
_MAX_NESTING = 6
_MAX_VALUES_LENGTH = 16_384
# What a value counts besides its name and text, because a list of numbers can be long too
_VALUE_LENGTH = 8

# Lines about requests, which are sent as requests already. These also have IP addresses and query strings in them.
_ACCESS_LOGS = {
    "daphne.access",
    "django.channels.server",
    "django.server",
    "granian.access",
    "gunicorn.access",
    "hypercorn.access",
    "uvicorn.access",
    "werkzeug",
}
# uvicorn writes who opened a WebSocket into the log of its own work
_WEBSOCKET_OPENED = '"WebSocket %s"'
# What Flask writes about a view that failed. The path can be one such as `/reset-password/<token>`.
_FLASK_FAILED = re.compile(r"(Exception on )(/.*)( \[[^\]]*\])", re.DOTALL)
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
# Such as `max_tokens`, which counts something
_IS_COUNT = re.compile(r"tokens$|(?:count|length|size)$", re.IGNORECASE)

# The number that OpenTelemetry has for the level
_ERROR = 17
# The least number that Python has for a level, its name, and the number of OpenTelemetry
_LEVELS = [
    (logging.CRITICAL, "fatal", 21),
    (logging.ERROR, "error", _ERROR),
    (logging.WARNING, "warn", 13),
    (logging.INFO, "info", 9),
    (logging.DEBUG, "debug", 5),
    (-math.inf, "trace", 1),
]

F = TypeVar("F", bound=Callable[..., Any])


class _Thread(threading.local):
    # The line that is being written. It goes from one library to another, such as from `logging` to Loguru, but it is
    # one line.
    line: object | None = None
    # The same as the app wrote it, once any of its handlers did
    written: logging.LogRecord | None = None
    # Whether a place that Loguru writes to took the line
    is_taken = False


_thread = _Thread()


def _first_part(text: str) -> str:
    """What a line keeps of a text while it waits. Cleaning cuts it to half of that, because a secret that was cut is no
    longer found."""
    return text[: 2 * MAX_TEXT]


class _Copy:
    """Takes what an app logged, before the app changes it. That can be any value. Objects are left out, because what
    they say about themselves can be private."""

    def __init__(self) -> None:
        self._left = _MAX_VALUES_LENGTH

    def of(self, value: object, depth: int = 0) -> Any:
        self._left -= _VALUE_LENGTH
        match value:
            case enum.Enum():
                return self.of(value.value, depth)
            case str():
                self._left -= min(len(value), MAX_TEXT)
                return _first_part(value)
            case bool() | int() | float():
                return value
            case datetime.date() | datetime.time() | datetime.timedelta() | decimal.Decimal() | uuid.UUID():
                return str(value)
            case Mapping() | list() | tuple() | set() | frozenset() if depth == _MAX_NESTING:
                return None
            case Mapping():
                inside = {}
                for key, item in value.items():
                    if self._left <= 0:
                        break
                    name = str(key)[:MAX_TEXT]
                    self._left -= len(name)
                    if (copied := self.of(item, depth + 1)) is not None:
                        inside[name] = copied
                return inside
            case list() | tuple() | set() | frozenset():
                items = []
                for item in value:
                    if self._left <= 0:
                        break
                    if (copied := self.of(item, depth + 1)) is not None:
                        items.append(copied)
                return items
        return None


def _cleaned(value: Any, clean: Callable[[str], str], name: str = "") -> Any:
    if isinstance(value, bool):
        return value
    if is_secret(name) and not (isinstance(value, int | float) and _IS_COUNT.search(name)):
        return HIDDEN
    if isinstance(value, str):
        return clean(value)
    if isinstance(value, dict):
        return {key: _cleaned(item, clean, key) for key, item in value.items()}
    if isinstance(value, list):
        return [_cleaned(item, clean) for item in value]
    return value


def _cleaner_of(line: Line) -> Callable[[str], str]:
    if is_from_library(line.logger):
        return clean_text
    # Many apps write only the text of an exception, and a database puts what it was sent into it
    return clean_message if line.severity >= _ERROR else hide_secrets


@safely
def _clean(line: Line) -> Line:
    clean = _cleaner_of(line)
    return line._replace(message=clean(line.message), values=_cleaned(line.values, clean))


def clean_lines(lines: Sequence[Line]) -> list[Line]:
    """Searching for secrets takes longer than writing the line did, so the app does not wait for it."""
    return [cleaned for line in lines if (cleaned := _clean(line)) is not None]


Send = Callable[[Line], None]


def _send_line(
    send: Send,
    logger: str,
    level: float,
    at: float,
    message: str,
    values: Mapping[str, object],
    error: BaseException | None,
) -> None:
    """Sends one line that the app already wrote."""
    copied = _Copy().of(values)
    if error is not None:
        copied.update(Failure(error).describe())
    name, severity = next((name, severity) for least, name, severity in _LEVELS if level >= least)
    # The step that wrote a line is worth showing, however short it was, and this asks for its ID
    span = current_span()
    place = None if span is None else span.get_span_context()
    send(Line(logger, int(at * 1e9), severity, name, _first_part(message.strip()), copied, place))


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


def _is_wanted(record: logging.LogRecord) -> bool:
    is_about_request = record.name in _ACCESS_LOGS or (
        record.name == "uvicorn.error" and _WEBSOCKET_OPENED in str(record.msg)
    )
    # Another thread can write a line once more for the one that wrote it first
    is_repeated = record.process == os.getpid() and record.thread != threading.get_ident()
    return not (is_about_request or is_repeated or record.name.startswith("opentelemetry."))


def _values_of(record: logging.LogRecord) -> dict[str, Any]:
    values = {
        key: value for key, value in record.__dict__.items() if key not in _NOT_FROM_APP and not key.startswith("_")
    }
    if record.name.startswith("celery."):
        # The arguments of a task, which are not a part of the line
        values.pop("data", None)
    return values


def _message_of(record: logging.LogRecord) -> str:
    try:
        if is_from_library(record.name):
            return text_of(record)
        message = record.getMessage()
        if message.startswith("Exception on /") and (failed := _FLASK_FAILED.fullmatch(message)):
            return f"{failed[1]}{clean_path(failed[2])}{failed[3]}"
        return message
    except Exception:
        # The values don't fit the text. The handler of the app has said so.
        return str(record.msg)


@safely
def _send_record(send: Send, record: logging.LogRecord) -> None:
    if not _is_wanted(record):
        return
    values = _values_of(record)
    if (written := _structured(record.msg)) is not None:
        message = written["event"]
        values.update(
            {key: value for key, value in written.items() if key not in _OF_STRUCTLOG and not str(key).startswith("_")}
        )
    else:
        message = _message_of(record)
    error = record.exc_info[1] if isinstance(record.exc_info, tuple) else None
    _send_line(send, record.name, record.levelno, record.created, message, values, error)


def _like_logging(function: F) -> F:
    """Whoever looks for the code that wrote a line goes past everything that is in the file of `logging`."""
    function.__code__ = function.__code__.replace(co_filename=logging.__file__)
    return function


def _capture_logging(send: Send) -> None:
    """Sends a line when any handler of the app has written it. What the settings of the app leave out is not sent."""
    call_all, handle = logging.Logger.callHandlers, logging.Handler.handle

    @_like_logging
    def call_handlers(self: logging.Logger, record: logging.LogRecord) -> None:
        if is_unheard():
            return
        if _thread.line is not None:
            call_all(self, record)
            return
        _thread.line = record
        try:
            call_all(self, record)
            if _thread.written is not None:
                _send_record(send, _thread.written)
        finally:
            _thread.line = _thread.written = None

    @_like_logging
    def handle_one(self: logging.Handler, record: logging.LogRecord) -> Any:
        kept: Any = handle(self, record)
        if kept and record is _thread.line:
            # Since Python 3.12, a filter can give the handler another record
            _thread.written = kept if isinstance(kept, logging.LogRecord) else record
        return kept

    logging.Logger.callHandlers = call_handlers  # type: ignore[method-assign, unused-ignore]
    logging.Handler.handle = handle_one  # type: ignore[method-assign, unused-ignore]


@safely
def _send_loguru(send: Send, record: Mapping[str, Any]) -> None:
    error = record["exception"].value if record["exception"] else None
    _send_line(
        send,
        record["name"] or "loguru",
        record["level"].no,
        record["time"].timestamp(),
        record["message"],
        record["extra"],
        error,
    )


def _capture_loguru(send: Send) -> None:
    """The usual way is to add a place to write to, but `logger.remove()` in the settings of an app takes it away."""
    from loguru._handler import Handler  # type: ignore[import-not-found,unused-ignore]

    original: Callable[..., None] = Handler.emit
    # It opens this only for a line that the place wants
    lock: Callable[..., Any] = Handler._protected_lock
    latest = threading.local()

    def emit(self: Any, record: Mapping[str, Any], *args: Any, **kwargs: Any) -> None:
        # Every place that the line is written to gets the same record, with the same object for the time
        if _thread.line is not None or getattr(latest, "time", None) is record["time"]:
            original(self, record, *args, **kwargs)
            return
        _thread.line = record
        _thread.is_taken = False
        try:
            original(self, record, *args, **kwargs)
        finally:
            _thread.line = None
        if _thread.is_taken:
            latest.time = record["time"]
            _send_loguru(send, record)

    def protected_lock(self: Any) -> Any:
        _thread.is_taken = True
        return lock(self)

    Handler.emit = emit  # type: ignore[method-assign]
    Handler._protected_lock = protected_lock  # type: ignore[method-assign]


def capture(send: Send) -> None:
    _capture_logging(send)
    when_imported("loguru._handler", lambda: _capture_loguru(send))
