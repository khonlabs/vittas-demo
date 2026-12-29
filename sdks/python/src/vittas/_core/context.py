"""Where the current step is kept. It follows `await` and tasks, like every context of Python.

It is the context of OpenTelemetry only when the SDK also gets the spans of other libraries, which find the step there.
An app with an OpenTelemetry of its own changes that one as it likes. Its instrumentation begins each request with an
empty one, which would take our step away, and what we put back would take away what the app put there."""

from contextvars import ContextVar

from opentelemetry import context as shared
from opentelemetry.context import Context

from .runtime import running

_own: ContextVar[Context] = ContextVar("vittas", default=Context())  # noqa: B039


def _is_shared() -> bool:
    runtime = running()
    return runtime is not None and runtime.is_offered


def get_current() -> Context:
    return shared.get_current() if _is_shared() else _own.get()


def attach(context: Context) -> None:
    if _is_shared():
        shared.attach(context)
    else:
        _own.set(context)
