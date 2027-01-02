"""Looks through an exception and everything that caused it."""

import asyncio
import errno
import re
import socket
from collections.abc import Iterator
from typing import NamedTuple

from .clean import MAX_TEXT, clean_message
from .files import library_file
from .invalid import describe_validation, invalid_fields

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
    if trace is None:
        return False
    frame = trace.tb_frame
    return library_file(frame.f_code.co_filename, frame.f_globals.get("__name__") or "") is not None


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


def _sql_state_in(chain: list[BaseException]) -> str:
    """The code that databases give an error, such as `23505`. Empty for other exceptions."""
    for cause in chain:
        # psycopg and asyncpg, then psycopg2
        for name in ("sqlstate", "pgcode"):
            try:
                state = getattr(cause, name, None)
            except Exception:
                # Code of the app
                continue
            if isinstance(state, str) and len(state) == 5:
                return state
    return ""


def _is_constraint(chain: list[BaseException], sql_state: str) -> bool:
    """Says whether data broke a rule of a table, such as an email address that is already taken.
    Databases number their errors by the SQL standard, and Python names this one for all of them."""
    return sql_state.startswith("23") or any(
        kind.__name__ == "IntegrityError" for cause in chain for kind in type(cause).__mro__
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
    re.compile(r"(?<![\w.-])(?P<host>[a-zA-Z0-9][\w.-]*+):(?P<port>\d{2,5})\b"),
]


class _Text(NamedTuple):
    """What an exception says about itself. Asked once, because that runs code of the app and can take long."""

    error: BaseException
    text: str
    # The fields of the input that were not accepted
    invalid: str


def _read(error: BaseException) -> _Text:
    """The message can fail as well. It can also be as long as what someone sent."""
    try:
        if invalid := invalid_fields(error):
            return _Text(error, describe_validation(error, invalid) or str(error)[: 2 * MAX_TEXT], invalid)
        text = str(error)
        if type(error).__name__ in _KEY_ERRORS and not _NAME.fullmatch(text):
            # The key is the whole message. One that the app has written itself is a name.
            text = "?"
        return _Text(error, text[: 2 * MAX_TEXT], "")
    except Exception:
        return _Text(error, "The exception could not say what it is", "")


# Those that say nothing but the key. The second one is of Django.
_KEY_ERRORS = {"KeyError", "MultiValueDictKeyError"}
_NAME = re.compile(r"'[A-Za-z_][\w.-]*'|\d{1,3}")


def _why_unreachable(cause: _Text, everything: list[BaseException]) -> str | None:
    error, text = cause.error, cause.text
    if isinstance(error, socket.gaierror) or _POSTGRES_HOST.search(text):
        return "Unknown host"
    if isinstance(error, ConnectionRefusedError) or "Connect call failed" in text:
        return "Connection refused"
    if "Connection refused" in text and _POSTGRES.search(text):
        return "Connection refused"
    if isinstance(error, OSError) and error.errno in _NO_ROUTE:
        return "No route to host"
    if _CONNECT_TIMEOUT.search(type(error).__name__):
        return "Connect timed out"
    if isinstance(error, TimeoutError) and any(_CONNECT_TIMEOUT.search(type(each).__name__) for each in everything):
        return "Connect timed out"
    return None


def _address_in(texts: list[_Text]) -> str | None:
    for pattern in _ADDRESSES:
        for each in texts:
            if found := pattern.search(each.text):
                return f"{found['host']}:{found['port']}"
    return None


def _message_of(root: _Text, reason: str | None, texts: list[_Text], server: str | None) -> str:
    if reason is None:
        return clean_message(root.text)
    if found := _POSTGRES.search(root.text) or _POSTGRES_HOST.search(root.text):
        address = ":".join(found.groups())
    else:
        address = server or _address_in(texts) or ""
    if reason == "Unknown host":
        address = re.sub(r":\d+$", "", address)
    return f"{reason}: {address}" if address else clean_message(root.text)


def name_of(kind: type) -> str:
    """The full name of a class, such as `app.orders.OrderMissing` or `ValueError`."""
    module = kind.__module__
    return kind.__qualname__ if module in {"builtins", "__main__"} else f"{module}.{kind.__qualname__}"


class Explanation(NamedTuple):
    """What went wrong, without values that nobody else may read."""

    type: str
    message: str = ""
    # The declared fields that were not accepted, and the rules they broke
    invalid: str = ""
    # The data broke a rule of a table
    is_constraint: bool = False


def explain(error: BaseException, server: str | None = None) -> tuple[Explanation, BaseException]:
    """Also gives the root cause. The exceptions around it only say which libraries it passed.

    `server` is where the step went. Python only says that a connection was refused, and not by whom."""
    chain, everything = causes_of(error), list(_everything_behind(error))
    texts: list[_Text] = []
    for each in everything:
        texts.append(cause := _read(each))
        if (reason := _why_unreachable(cause, everything)) is not None:
            texts += map(_read, everything[len(texts) :])
            break
    else:
        cause, reason = next((each for each in texts if each.error is chain[-1]), None) or _read(chain[-1]), None
    sql_state = _sql_state_in(chain)
    about = Explanation(
        sql_state or name_of(type(cause.error)),
        _message_of(cause, reason, texts, server),
        texts[0].invalid,
        _is_constraint(chain, sql_state),
    )
    return about, cause.error
