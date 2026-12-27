"""Keeps mistakes of the SDK away from the app."""

import functools
import sys
import traceback
from collections.abc import Callable
from typing import ParamSpec, TypeVar

P = ParamSpec("P")
T = TypeVar("T")


def warn(message: str) -> None:
    """Tells the developer about something that they have to act on. It is about Vitthas, not about the app."""
    # Python under Windows and some servers has no place for errors
    if sys.stderr is not None:
        print(f"[vitthas] {message}", file=sys.stderr, flush=True)  # noqa: T201


_has_reported = False


def report_mistake() -> None:
    """Says once that something went wrong here, and is called while an exception is handled."""
    global _has_reported
    if not _has_reported:
        _has_reported = True
        warn(f"Could not measure a step. Your app keeps working as usual. Please report this: {traceback.format_exc()}")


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
