"""Remembers where an exception came from, without keeping it."""

import weakref
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from opentelemetry.trace import SpanContext


class _Mark:
    """Goes away together with the exception that it is on."""

    __slots__ = ("__weakref__",)

    def __reduce__(self) -> tuple[Any, ...]:
        # An exception can go to another process, where nobody may know this class
        return bool, ()


_MARK = "__vittas__"


def watch(error: BaseException, when_gone: Callable[[object], None] | None = None) -> Callable[[], object] | None:
    """Gives something as long as the exception is there. An exception holds on to all variables of the functions that
    it passed through, such as an open file, so nothing here may keep it longer than the app does.

    A few that are written in another language can't be watched."""
    try:
        return weakref.ref(error, when_gone)
    except TypeError:
        # Nor can those of Python itself
        pass
    try:
        mark = vars(error).get(_MARK)
        if not isinstance(mark, _Mark):
            mark = vars(error)[_MARK] = _Mark()
        return weakref.ref(mark, when_gone)
    except TypeError:
        return None


@dataclass(slots=True)
class _Thrown:
    watched: Callable[[], object]
    # The step that it came from
    place: SpanContext
    # Whether a whole request or job ended with it
    has_ended_entry: bool = False


# By the ID of the exception, which nothing else can get while that one is there
_thrown: dict[int, _Thrown] = {}


def remember(error: BaseException, place: SpanContext, *, is_entry: bool) -> None:
    """Called for every step that the exception ends, beginning with the innermost."""
    key = id(error)

    def forget(_: object) -> None:
        _thrown.pop(key, None)

    thrown = _thrown.get(key)
    if thrown is None:
        watched = watch(error, forget)
        if watched is None:
            return
        thrown = _thrown[key] = _Thrown(watched, place)
    thrown.has_ended_entry |= is_entry


def origin_of(error: BaseException) -> _Thrown | None:
    """Nothing when it passed through no step."""
    return _thrown.get(id(error))
