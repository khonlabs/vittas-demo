"""Work that no request waits for, such as a message of a queue or a run of a schedule. Each is an entry of its own."""

from types import TracebackType
from typing import Literal

from opentelemetry.trace import Span

from .context import attach, get_current
from .entry import Entry, Outcome
from .runtime import running, settle
from .safely import report_mistake, safely
from .step import Step, StepOptions, current_span, current_step


@safely
def start_job(
    options: StepOptions, sender: Span | None = None, started_at: int | None = None, around: Entry | None = None
) -> Step | None:
    runtime = running()
    if runtime is None:
        return None
    runtime.settle()
    step = Step(runtime, options, entry=Entry(around), parent=sender, started_at=started_at)
    # A lazy one is only a job when it turns out that there was something to do
    if not options.is_lazy:
        step.keep()
        step.span  # noqa: B018
    return step


@safely
def end_job(step: Step, error: BaseException | None = None) -> None:
    entry = step.entry
    if entry is None or step.has_ended:
        return
    if isinstance(error, step.options.expected):
        error = None
    failure = step.failure_of(error) if error is not None else step.reported() or entry.hidden
    if failure is None:
        entry.decide(Outcome.SUCCEEDED)
        step.end()
    else:
        # First the exceptions of the steps inside it, so that it is recorded in the deepest one
        step.fail(failure)
        entry.decide(Outcome.FAILED)


class job:  # noqa: N801
    """Makes a job of the work inside `with`."""

    __slots__ = ("_around", "_options", "_outer", "_sender", "step")

    def __init__(self, options: StepOptions, sender: Span | None = None, around: Entry | None = None) -> None:
        self._options = options
        self._around = around
        self._sender = sender
        self.step: Step | None = None

    def __enter__(self) -> Step | None:
        try:
            settle()
            self._outer = get_current()
            self.step = start_job(self._options, self._sender, around=self._around)
            if self.step is not None:
                attach(self.step.context(self._outer))
        except Exception:
            report_mistake()
        return self.step

    def __exit__(
        self, kind: type[BaseException] | None, error: BaseException | None, trace: TracebackType | None
    ) -> Literal[False]:
        if self.step is not None:
            attach(self._outer)
            # A command that ends with `sys.exit()` did what it should
            has_failed = error is not None and not (isinstance(error, SystemExit) and not error.code)
            end_job(self.step, error if has_failed else None)
        return False


def job_right_here(options: StepOptions) -> job:
    """For work that usually waits in a queue, when an app does it right away. Then its trace is the one of the
    request that asked for it."""
    around = current_step()
    if around is None:
        return job(options)
    around.keep()
    return job(options, current_span(), around.entry)
