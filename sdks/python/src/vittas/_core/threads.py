"""Lets work that a request hands to a thread stay a part of its trace. Python starts a thread without any context."""

import functools
import inspect
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from types import MethodType
from typing import Any

from opentelemetry.context import Context

from .context import attach, get_current
from .files import is_of_app
from .functions import patch
from .propagation import with_decision
from .safely import safely
from .step import current_step


class _Carried:
    """Runs a function in the trace that it was made in. Only the trace is carried. What else the app keeps for a
    context does not reach a thread, and it has to stay like that."""

    __slots__ = ("_context", "_work")

    def __init__(self, work: Callable[..., Any], context: Context) -> None:
        self._work = work
        self._context = with_decision(context)

    def __call__(self, /, *args: Any, **kwargs: Any) -> Any:
        outer = get_current()
        attach(self._context)
        try:
            return self._work(*args, **kwargs)
        finally:
            attach(outer)


@safely
def _carry(work: Callable[..., Any]) -> Callable[..., Any] | None:
    return None if current_step() is None else _Carried(work, get_current())


def _shares_objects(executor: ThreadPoolExecutor) -> bool:
    """Not the one that runs work in other interpreters, which can only be sent there as a copy."""
    return not any(kind.__module__ == "concurrent.futures.interpreter" for kind in type(executor).__mro__)


def _submit(original: Any) -> Any:
    def submit(self: ThreadPoolExecutor, fn: Callable[..., Any], /, *args: Any, **kwargs: Any) -> Any:
        return original(self, (_carry(fn) if _shares_objects(self) else None) or fn, *args, **kwargs)

    return submit


def _is_work_of_app(thread: threading.Thread) -> bool:
    """A library can start a thread that stays for as long as the app runs, when the first request needs it.
    It would belong to that request forever."""
    work: Any = type(thread).run
    if work is threading.Thread.run:
        work = getattr(thread, "_target", None)
    elif isinstance(thread, threading.Timer):
        work = thread.function
    while isinstance(work, functools.partial):
        work = work.func
    code = getattr(inspect.unwrap(work), "__code__", None)
    return code is not None and is_of_app(code)


@safely
def _follow(thread: threading.Thread) -> None:
    if current_step() is None or not _is_work_of_app(thread):
        return
    work, context = thread.run, with_decision(get_current())

    def run(self: threading.Thread) -> None:
        # Otherwise the thread would hold on to itself
        vars(self).pop("run", None)
        outer = get_current()
        attach(context)
        work()
        # Not after an exception, which Python tells about in this thread before it ends
        attach(outer)

    # A method like the one that was there. Sentry takes the function out of it and calls that with the thread.
    thread.run = MethodType(run, thread)  # type: ignore[method-assign]


def _start(original: Any) -> Any:
    def start(self: threading.Thread) -> None:
        _follow(self)
        try:
            original(self)
        except BaseException:
            # It never ran, so it still holds on to itself
            vars(self).pop("run", None)
            raise

    return start


def follow_threads() -> None:
    patch(ThreadPoolExecutor, "submit", _submit)
    patch(threading.Thread, "start", _start)
