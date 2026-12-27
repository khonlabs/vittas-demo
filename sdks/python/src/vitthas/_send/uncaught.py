"""Sends an exception that no code caught, before the process ends."""

import sys
from types import TracebackType

from opentelemetry.context import get_current

from vitthas._core.entry import Outcome
from vitthas._core.failure import Failure
from vitthas._core.runtime import running
from vitthas._core.safely import safely
from vitthas._core.step import Step, StepOptions


@safely
def record_uncaught(error: BaseException) -> None:
    """What takes the whole app down. It goes under the request or job that started the work, which has often ended
    long before."""
    runtime = running()
    if runtime is None:
        return
    options = StepOptions("App process", "provider", "process", {"fw.uncaught": True})
    step = Step(runtime, options, parent=get_current())
    Failure(error).record(step.span, "provider", Outcome.FAILED, None)
    step.keep()
    step.end()
    runtime.flush()


def watch_uncaught() -> None:
    """Only looks at the exception. What happens next is the same as without the SDK."""
    original = sys.excepthook

    def hook(kind: type[BaseException], error: BaseException, trace: TracebackType | None) -> None:
        # Someone who presses Ctrl+C wants the app to stop
        if not issubclass(kind, KeyboardInterrupt):
            record_uncaught(error)
        original(kind, error, trace)

    sys.excepthook = hook
