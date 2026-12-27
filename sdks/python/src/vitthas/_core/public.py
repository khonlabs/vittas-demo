"""What an app can tell Vitthas. All of it does nothing while the SDK is off, such as in tests."""

import inspect
from collections.abc import Mapping
from typing import Any, TypeVar, overload

from .functions import C, F, is_generator, measure_class, measured, service_function, wrap
from .job import job as job_step
from .propagation import context_of_message, message_headers
from .safely import safely
from .step import StepOptions, current_step, measure

T = TypeVar("T")


class _Trace(measure):
    """Works with `with` and as a decorator."""

    __slots__ = ("_name",)

    def __init__(self, name: str) -> None:
        super().__init__(StepOptions(name, "provider", "service function", is_lazy=True))
        self._name = name

    def __call__(self, function: F) -> F:
        return measured(function, service_function(function, self._name))


@overload
def trace(what: str) -> _Trace: ...
@overload
def trace(what: C) -> C: ...
@overload
def trace(what: F) -> F: ...
def trace(what: Any) -> Any:
    """Measures a part of a request or job.

    ```python
    @trace                          # a function, or every public method of a class
    class OrderService: ...

    with trace("render the invoice"):
        ...
    ```

    A generator is not measured, because it does its work while someone else reads it."""
    if isinstance(what, str):
        return _Trace(what)
    if isinstance(what, type):
        return measure_class(what)
    return measured(what, service_function(what))


class job(job_step):  # noqa: N801
    """Runs one background job, such as a message of a queue or a run of a schedule. Every run is its own trace.

    ```python
    @job("nightly report")
    def send_report(): ...

    with job("receipts", headers=message.headers):
        ...
    ```

    `headers` are what `headers()` gave where the message was sent. With them, the job continues that trace."""

    __slots__ = ("_name",)

    def __init__(self, name: str, headers: Mapping[str, str] | None = None) -> None:
        super().__init__(StepOptions(name, "job", "job"), context_of_message(headers) if headers else None)
        self._name = name

    def __call__(self, function: F) -> F:
        name = self._name
        if is_generator(function):
            raise TypeError("A job cannot be a generator, because it does its work while someone else reads it")
        if inspect.iscoroutinefunction(function):

            async def run_async(*args: Any, **kwargs: Any) -> Any:
                with job(name):
                    return await function(*args, **kwargs)

            return wrap(function, run_async)

        def run(*args: Any, **kwargs: Any) -> Any:
            with job(name):
                return function(*args, **kwargs)

        return wrap(function, run)


def headers() -> dict[str, str]:
    """What a message has to carry so that whoever handles it continues this trace. Empty outside of one."""
    return message_headers()


@safely
def record_error(error: BaseException) -> None:
    """Says what went wrong, for code that catches an exception and answers by itself.
    Whether it counts as a failure depends on the answer."""
    step = current_step()
    if step is not None:
        step.report(step.failure_of(error))
