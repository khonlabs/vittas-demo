"""Looks through an exception and everything that caused it."""

import asyncio
import errno
import re
import socket
from collections.abc import Iterator

from .clean import clean_message
from .files import library_file
from .invalid import describe_validation

# A cause that leads back to itself must not hang
_ENOUGH = 32


def _explicit_cause(error: BaseException) -> BaseException | None:
    if isinstance(error, BaseExceptionGroup):
        # What went wrong in the tasks of a group. One of them says enough.
        return error.exceptions[0]
    cause = error.__cause__
    # A timeout stops the work inside it, and says so with an exception that explains nothing
    return None if isinstance(cause, asyncio.CancelledError) else cause


def causes_of(error: BaseException) -> list[BaseException]:
    """From the exception that the app sees to the root cause.

    Only follows `raise ... from ...`. What Python adds by itself is just what was going on at that moment, and
    `except KeyError: raise OrderMissing(...)` is about the order and not about the key."""
    chain = [error]
    while (cause := _explicit_cause(chain[-1])) is not None and len(chain) < _ENOUGH:
        chain.append(cause)
    return chain


def _is_raised_by_library(error: BaseException) -> bool:
    trace = error.__traceback__
    while trace is not None and trace.tb_next is not None:
        trace = trace.tb_next
    return trace is not None and library_file(trace.tb_frame.f_code.co_filename) is not None


def _everything_behind(error: BaseException) -> Iterator[BaseException]:
    """The same, but also through libraries that leave out the `from`, as clients of servers often do."""
    current: BaseException | None = error
    for _ in range(_ENOUGH):
        if current is None:
            return
        yield current
        implicit = current.__context__ if _is_raised_by_library(current) else None
        current = _explicit_cause(current) or implicit


def is_same(one: BaseException, other: BaseException) -> bool:
    """An exception that was made from another one tells about the same event."""
    return any(cause is other for cause in causes_of(one)) or any(cause is one for cause in causes_of(other))


def sql_state_of(error: BaseException) -> str:
    """The code that databases give an error, such as `23505`. Empty for other exceptions."""
    for cause in causes_of(error):
        # psycopg and asyncpg, then psycopg2
        state = getattr(cause, "sqlstate", None) or getattr(cause, "pgcode", None)
        if isinstance(state, str) and len(state) == 5:
            return state
    return ""


def is_constraint(error: BaseException) -> bool:
    """Says whether data broke a rule of a table, such as an email address that is already taken.
    Databases number their errors by the SQL standard, and Python names this one for all of them."""
    return sql_state_of(error).startswith("23") or any(
        kind.__name__ == "IntegrityError" for cause in causes_of(error) for kind in type(cause).__mro__
    )


_NO_ROUTE = {errno.EHOSTUNREACH, errno.ENETUNREACH, errno.EHOSTDOWN, errno.ENETDOWN}
_CONNECT_TIMEOUT = re.compile(r"Connect(?:ion)?Timeout")
# How the client library of PostgreSQL says it, for each address that it tried
_POSTGRES = re.compile(r"connection to server at \"(?P<host>[^\"]+)\"(?: \([^)]*\))?, port (?P<port>\d+) failed: ")
_POSTGRES_HOST = re.compile(r"(?:could not translate host name \"|failed to resolve host ')(?P<host>[^\"']+)")
# `('127.0.0.1', 5432)` from asyncio, or `redis:6379` and `http://stock:8080/items` from anything else
_ADDRESSES = [
    re.compile(r"\('(?P<host>[\w.:-]+)', (?P<port>\d+)"),
    re.compile(r"host='(?P<host>[\w.:-]+)', port=(?P<port>\d+)"),
    re.compile(r"\b(?P<host>[a-zA-Z0-9][\w.-]*):(?P<port>\d{2,5})\b"),
]


def _address_in(error: BaseException) -> str | None:
    texts = [_text_of(cause) for cause in _everything_behind(error)]
    for pattern in _ADDRESSES:
        for text in texts:
            if found := pattern.search(text):
                return f"{found['host']}:{found['port']}"
    return None


def _why_unreachable(error: BaseException, root: BaseException) -> str | None:
    text = _text_of(root)
    if isinstance(root, socket.gaierror) or _POSTGRES_HOST.search(text):
        return "Unknown host"
    if isinstance(root, ConnectionRefusedError) or "Connect call failed" in text:
        return "Connection refused"
    if _POSTGRES.search(text) and "Connection refused" in text:
        return "Connection refused"
    if isinstance(root, OSError) and root.errno in _NO_ROUTE:
        return "No route to host"
    if isinstance(root, TimeoutError) and any(
        _CONNECT_TIMEOUT.search(type(cause).__name__) for cause in _everything_behind(error)
    ):
        return "Connect timed out"
    if _CONNECT_TIMEOUT.search(type(root).__name__):
        return "Connect timed out"
    return None


def _root_and_reason(error: BaseException) -> tuple[BaseException, str | None]:
    for cause in _everything_behind(error):
        if (reason := _why_unreachable(error, cause)) is not None:
            return cause, reason
    return causes_of(error)[-1], None


def root_of(error: BaseException) -> BaseException:
    """The exceptions around the root cause only say which libraries it passed."""
    return _root_and_reason(error)[0]


def name_of(kind: type) -> str:
    """The full name of a class, such as `app.orders.OrderMissing` or `ValueError`."""
    module = kind.__module__
    return kind.__qualname__ if module in {"builtins", "__main__"} else f"{module}.{kind.__qualname__}"


def type_of(error: BaseException) -> str:
    return sql_state_of(error) or name_of(type(root_of(error)))


def _text_of(error: BaseException) -> str:
    """The message is code of the app, which can fail as well."""
    try:
        return describe_validation(error) or str(error)
    except Exception:
        return "The exception could not say what it is"


# What PostgreSQL and SQLAlchemy add on further lines, with the values that were sent to the database
_VALUES = re.compile(r"\n+(?:DETAIL|CONTEXT|LINE \d+|HINT):.*|\n\[SQL: .*", re.DOTALL)


def message_of(error: BaseException, server: str | None = None) -> str:
    """What went wrong, without values that nobody else may read.

    `server` is where the step went. Python only says that a connection was refused, and not by whom."""
    root, reason = _root_and_reason(error)
    text = _text_of(root)
    if reason is None:
        return clean_message(_VALUES.sub("", text))
    if found := _POSTGRES.search(text) or _POSTGRES_HOST.search(text):
        address = ":".join(found.groups())
    else:
        address = server or _address_in(error) or ""
    if reason == "Unknown host":
        address = re.sub(r":\d+$", "", address)
    return f"{reason}: {address}" if address else text
