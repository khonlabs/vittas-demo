"""Tasks of Celery. A task continues the trace of whoever asked for it, also in another process."""

import time
from datetime import datetime
from typing import Any

from celery import signals
from celery.app.base import Celery
from opentelemetry.trace import SpanKind
from opentelemetry.util.types import AttributeValue

from vitthas._core.functions import measured, module_of, patch
from vitthas._core.job import job, job_right_here
from vitthas._core.propagation import MESSAGE_HEADERS, context_of_message, message_headers, waited_ms
from vitthas._core.safely import safely
from vitthas._core.step import StepOptions

_JOB = "_vitthas_job"


def _about(name: str) -> dict[str, AttributeValue]:
    # Most apps have one queue for all of their tasks, so it is the task that tells them apart
    return {"messaging.system": "celery", "messaging.destination.name": name}


def _send(_: Celery, name: str, *__: Any, **___: Any) -> StepOptions:
    return StepOptions(f"send {name}", "external", "Celery task", _about(name), kind=SpanKind.PRODUCER)


@safely
def _add_headers(headers: dict[str, Any] | None = None, **_: Any) -> None:
    if headers is not None:
        headers.update(message_headers())


def _ms_after(eta: str) -> int:
    """How long a task could have started already. An app can ask for one at a later time."""
    return int((time.time() - datetime.fromisoformat(eta).timestamp()) * 1000)


@safely
def _start(task: Any = None, **_: Any) -> None:
    request = task.request
    headers = {name: value for name in MESSAGE_HEADERS if isinstance(value := request.get(name), str)}
    attributes = {**module_of(task), **_about(task.name), "celery.task.attempt": (request.retries or 0) + 1}
    waited = waited_ms(headers)
    if waited is not None:
        attributes["celery.task.waited_ms"] = max(min(waited, _ms_after(request.eta)), 0) if request.eta else waited
    options = StepOptions(task.name, "job", "@task", attributes)
    # With `task_always_eager`, the app does it while the request waits
    work = job_right_here(options) if request.is_eager else job(options, context_of_message(headers))
    work.__enter__()
    # Every run has a request of its own
    setattr(request, _JOB, work)


def _report(request: Any, error: BaseException | None) -> None:
    """Right away, because Celery takes the stack out of an exception before it says that the task has ended."""
    work: job | None = getattr(request, _JOB, None)
    if work is not None and work.step is not None and error is not None:
        work.step.report(work.step.failure_of(error))


@safely
def _fail(sender: Any = None, exception: BaseException | None = None, **_: Any) -> None:
    # A task can name exceptions that are a normal way for it to end
    if not isinstance(exception, tuple(sender.throws or ())):
        _report(sender.request, exception)


@safely
def _retry(request: Any = None, reason: Any = None, **_: Any) -> None:
    """A task that wants to run again has failed, if it says why."""
    _report(request, getattr(reason, "exc", None))


@safely
def _end(task: Any = None, **_: Any) -> None:
    work: job | None = getattr(task.request, _JOB, None)
    if work is not None:
        work.__exit__(None, None, None)


def measure_library() -> None:
    patch(Celery, "send_task", lambda original: measured(original, _send))
    signals.before_task_publish.connect(_add_headers, weak=False)
    signals.task_prerun.connect(_start, weak=False)
    signals.task_failure.connect(_fail, weak=False)
    signals.task_retry.connect(_retry, weak=False)
    signals.task_postrun.connect(_end, weak=False)
