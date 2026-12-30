"""Tasks of Celery. A task continues the trace of whoever asked for it, also in another process."""

import sys
import time
from datetime import datetime
from typing import Any

from celery import signals
from celery.app.base import Celery
from celery.exceptions import Retry
from opentelemetry.trace import SpanKind
from opentelemetry.util.types import AttributeValue

from vittas._core.functions import measured, module_of, patch
from vittas._core.job import job, job_right_here
from vittas._core.propagation import MESSAGE_HEADERS, message_headers, sender_of_message, waited_ms
from vittas._core.safely import safely
from vittas._core.step import StepOptions

_JOB = "_vittas_job"
# Names of our own, because the app can have its own OpenTelemetry, which carries its trace under the usual ones
_HEADERS = {name: f"vittas-{name.removeprefix('vittas-')}" for name in MESSAGE_HEADERS}


def _about(name: str) -> dict[str, AttributeValue]:
    # Most apps have one queue for all of their tasks, so it is the task that tells them apart
    return {"messaging.system": "celery", "messaging.destination.name": name}


def _send(_: Celery, name: str, *__: Any, **___: Any) -> StepOptions:
    return StepOptions(f"send {name}", "external", "Celery task", _about(name), kind=SpanKind.PRODUCER)


@safely
def _add_headers(headers: dict[str, Any] | None = None, **_: Any) -> None:
    if headers is not None:
        headers.update({_HEADERS[name]: value for name, value in message_headers().items()})


def _ms_after(eta: str) -> int:
    """How long a task could have started already. An app can ask for one at a later time."""
    return int((time.time() - datetime.fromisoformat(eta).timestamp()) * 1000)


@safely
def _start(task: Any = None, **_: Any) -> None:
    request = task.request
    headers = {name: value for name, own in _HEADERS.items() if isinstance(value := request.get(own), str)}
    attributes = {**module_of(task), **_about(task.name), "celery.task.attempt": (request.retries or 0) + 1}
    waited = waited_ms(headers)
    if waited is not None:
        attributes["celery.task.waited_ms"] = max(min(waited, _ms_after(request.eta)), 0) if request.eta else waited
    options = StepOptions(task.name, "job", "@task", attributes)
    # With `task_always_eager`, the app does it while the request waits
    work = job_right_here(options) if request.is_eager else job(options, sender_of_message(headers))
    work.__enter__()
    # Every run has a request of its own. An app can run a task while it handles an exception.
    setattr(request, _JOB, (work, sys.exc_info()[1]))


def _report(task: Any, request: Any, error: BaseException | None) -> None:
    """Right away, because Celery takes the stack out of an exception before it says that the task has ended."""
    work, _ = getattr(request, _JOB, (None, None))
    if isinstance(error, Retry):
        # A task that wants to run again has failed, if it says why
        error = error.exc if isinstance(error.exc, BaseException) else None
    # A task can name exceptions that are a normal way for it to end
    is_failure = error is not None and not isinstance(error, tuple(task.throws or ()))
    if work is not None and work.step is not None and is_failure:
        work.step.report(work.step.failure_of(error))


@safely
def _fail(sender: Any = None, exception: BaseException | None = None, **_: Any) -> None:
    _report(sender, sender.request, exception)


@safely
def _retry(sender: Any = None, request: Any = None, reason: Any = None, **_: Any) -> None:
    _report(sender, request, reason)


@safely
def _end(task: Any = None, **_: Any) -> None:
    work, outer_error = getattr(task.request, _JOB, (None, None))
    if work is None:
        return
    # Celery says nothing about an exception that goes on to the code that ran the task
    error = sys.exc_info()[1]
    if error is not outer_error:
        _report(task, task.request, error)
    work.__exit__(None, None, None)


def measure_library() -> None:
    patch(Celery, "send_task", lambda original: measured(original, _send))
    signals.before_task_publish.connect(_add_headers, weak=False)
    signals.task_prerun.connect(_start, weak=False)
    signals.task_failure.connect(_fail, weak=False)
    signals.task_retry.connect(_retry, weak=False)
    signals.task_postrun.connect(_end, weak=False)
