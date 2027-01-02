"""Sends exceptions that no code caught. Only looks at them, and what happens next is the same as without the SDK."""

import asyncio
import contextvars
import sys
import threading
from collections.abc import Mapping
from types import TracebackType
from typing import Any

from opentelemetry.trace import NonRecordingSpan, Span

from vittas._core.entry import Outcome
from vittas._core.failure import Failure
from vittas._core.files import is_of_app
from vittas._core.functions import patch
from vittas._core.imports import when_imported
from vittas._core.runtime import running
from vittas._core.safely import safely
from vittas._core.step import Step, StepOptions, current_span
from vittas._core.thrown import origin_of

_PROCESS = StepOptions("App process", "provider", "process", {"fw.uncaught": True})
_THREAD = StepOptions("Thread", "provider", "threading.Thread", {"fw.uncaught": True})
_TASK = StepOptions("Task that nobody waited for", "provider", "asyncio.Task", {"fw.uncaught": True})
_CALLBACK = StepOptions("Callback of the event loop", "provider", "asyncio.Handle", {"fw.uncaught": True})


@safely
def _record(error: BaseException, options: StepOptions, place: Span | None) -> None:
    """Goes under the step that raised it, or the request or job that started the work, which has often ended long
    before."""
    runtime = running()
    if runtime is None:
        return
    runtime.settle()
    origin = origin_of(error)
    step = Step(runtime, options, parent=NonRecordingSpan(origin.place) if origin else place)
    Failure(error).record(step.span, "provider", Outcome.FAILED)
    step.keep()
    step.end()


@safely
def record_uncaught(error: BaseException) -> None:
    """What takes the whole app down, so nothing may wait any longer."""
    _record(error, _PROCESS, current_span())
    if (runtime := running()) is not None:
        runtime.flush()


def _record_outside_of_jobs(error: BaseException, options: StepOptions, place: Span | None) -> None:
    """The app goes on without this thread or task. When that did a job, such as an event of Flask-SocketIO, the job has
    failed with the exception already."""
    origin = origin_of(error)
    if origin is None or not origin.has_ended_entry:
        _record(error, options, place)


def watch_process() -> None:
    original = sys.excepthook

    def hook(kind: type[BaseException], error: BaseException, trace: TracebackType | None) -> None:
        # Someone who presses Ctrl+C wants the app to stop
        if not issubclass(kind, KeyboardInterrupt):
            record_uncaught(error)
        original(kind, error, trace)

    sys.excepthook = hook


def watch_threads() -> None:
    """Python prints the exception that a thread ends with, and the rest of the app goes on without it."""
    original = threading.excepthook

    def hook(ended: threading.ExceptHookArgs) -> None:
        # `sys.exit()` only ends the thread
        if ended.exc_value is not None and not isinstance(ended.exc_value, SystemExit):
            _record_outside_of_jobs(ended.exc_value, _THREAD, current_span())
        original(ended)

    threading.excepthook = hook


def _place_of(work: object) -> Span | None:
    """Python finds out that nobody waits for a task when it frees the memory of it, in the middle of anything else.
    So only the task itself can tell where it belongs, which it does since Python 3.12."""
    context = work.get_context() if hasattr(work, "get_context") else getattr(work, "_context", None)
    # A context can only be used in one place at a time, and its copy anywhere
    return context.copy().run(current_span) if isinstance(context, contextvars.Context) else None


def _has_code_of_app(error: BaseException) -> bool:
    trace = error.__traceback__
    while trace is not None:
        if is_of_app(trace.tb_frame.f_code):
            return True
        trace = trace.tb_next
    return False


@safely
def _look_at(about: Mapping[str, Any]) -> None:
    error = about.get("exception")
    # Libraries leave some behind themselves, such as attempts to connect that lost a race
    if not isinstance(error, Exception) or not _has_code_of_app(error):
        return
    if (task := about.get("future") or about.get("task")) is not None:
        _record_outside_of_jobs(error, _TASK, _place_of(task))
    elif (handle := about.get("handle")) is not None:
        _record_outside_of_jobs(error, _CALLBACK, _place_of(handle))


def _hear_of_tasks(original: Any) -> Any:
    def call_exception_handler(self: asyncio.AbstractEventLoop, context: dict[str, Any]) -> None:
        _look_at(context)
        original(self, context)

    return call_exception_handler


def watch_tasks() -> None:
    """A loop is told about a task that failed once nobody can ask for its result any more, so what the app handles
    later never comes here. The function that hears of it is the one in front of the handler that an app can set."""
    patch(asyncio.BaseEventLoop, "call_exception_handler", _hear_of_tasks)

    def watch_uvloop() -> None:
        patch(sys.modules["uvloop"].Loop, "call_exception_handler", _hear_of_tasks)

    when_imported("uvloop", watch_uvloop)
