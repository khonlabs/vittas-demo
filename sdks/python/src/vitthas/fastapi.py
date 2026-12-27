"""Measures a FastAPI app.

```python
from fastapi import FastAPI
from vitthas.fastapi import vitthas

app = vitthas(FastAPI())
```"""

from typing import TypeVar, Unpack

from fastapi import FastAPI
from starlette.applications import Starlette

from ._core.runtime import running
from ._core.safely import safely
from ._fastapi.middleware import measure_middleware
from ._fastapi.own_telemetry import hush_own_telemetry
from ._fastapi.requests import Requests
from ._fastapi.steps import measure_error_handlers, measure_steps
from ._send.settings import Options
from ._start import start_for

App = TypeVar("App", bound=FastAPI)

_is_measured = False


@safely
def _measure_framework() -> None:
    """The parts of FastAPI are shared by all apps in the process, also those that are mounted in this one."""
    global _is_measured
    if _is_measured:
        return
    _is_measured = True
    measure_steps()
    for kind in (FastAPI, Starlette):
        measure_middleware(kind)
        measure_error_handlers(kind)


def vitthas(app: App, **options: Unpack[Options]) -> App:
    """Sends every step of every request to Vitthas. Gives the same app back, so it can go around `FastAPI(...)`.

    Without an API key, the app stays as it is."""
    # FastAPI calls every app this, so it says nothing
    name = "" if app.title == "FastAPI" else app.title
    if start_for("fastapi", options, name):
        _measure_framework()
        _measure_app(app)
    return app


@safely
def _measure_app(app: FastAPI) -> None:
    runtime = running()
    if runtime is not None and runtime.owns_provider:
        hush_own_telemetry(app)
    # It has answered a request already, so its middleware is in place
    if app.middleware_stack is not None and not isinstance(app.middleware_stack, Requests):
        app.middleware_stack = Requests(app.middleware_stack)
