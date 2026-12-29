"""Keeps mistakes of the SDK away from the app."""

import contextlib
import functools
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


_has_reported = False


def report_mistake(error: BaseException | None = None) -> None:
    """Says once that something went wrong here. Without `error`, it is the exception that is being handled."""
    global _has_reported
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
