"""Keeps mistakes of the SDK away from the app."""

import contextlib
import functools
import signal
import sys
import traceback
from collections.abc import Callable
from typing import ParamSpec, TypeVar

P = ParamSpec("P")
T = TypeVar("T")


def warn(message: str) -> None:
    """Tells the developer about something that they have to act on. It is about Vittas, not about the app."""
    # There may be no place for errors, or one that is closed or full
    with contextlib.suppress(Exception):
        print(f"[vittas] {message}", file=sys.stderr, flush=True)  # noqa: T201


def _is_from_signal(error: BaseException) -> bool:
    """Says whether the app stopped its own work, such as a task of Celery that takes too long. The handler of a signal
    runs in the middle of anything, and that can be code of the SDK."""
    handlers = [handler for number in signal.valid_signals() if callable(handler := signal.getsignal(number))]
    # A function, a method, or an object that can be called like one
    codes = [getattr(each, "__code__", None) or getattr(type(each).__call__, "__code__", None) for each in handlers]
    trace = error.__traceback__
    while trace is not None:
        if trace.tb_frame.f_code in codes:
            return True
        trace = trace.tb_next
    return False


_has_reported = False


def report_mistake(error: BaseException | None = None) -> None:
    """Says once that something went wrong here. Without `error`, it is the exception that is being handled, and one
    that is meant for the app goes on to it."""
    global _has_reported
    if error is None and (current := sys.exception()) is not None and _is_from_signal(current):
        raise current
    if not _has_reported:
        _has_reported = True
        trace = "".join(traceback.format_exception(error or sys.exception()))
        warn(f"Could not measure a step. Your app keeps working as usual. Please report this: {trace}")


def safely(measure: Callable[P, T]) -> Callable[P, T | None]:
    """For a function that only measures. The app has to go on as if the SDK were not there,
    so a mistake costs one measurement and never reaches the app."""

    @functools.wraps(measure)
    def guarded(*args: P.args, **kwargs: P.kwargs) -> T | None:
        try:
            return measure(*args, **kwargs)
        except Exception:
            report_mistake()
            return None

    return guarded
