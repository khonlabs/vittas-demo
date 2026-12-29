"""Puts steps into FastAPI. Everything here is loaded when the SDK is on, so that a version of FastAPI that has moved
something only loses its steps."""

import functools

from fastapi import FastAPI
from starlette.applications import Starlette

from .middleware import measure_middleware
from .own_telemetry import hush_app, hush_requests
from .requests import Requests
from .steps import measure_error_handlers, measure_steps


@functools.cache
def _measure_framework() -> None:
    """All apps in the process share the parts of FastAPI, also those that are mounted in another one."""
    hush_requests()
    measure_steps()
    for kind in (FastAPI, Starlette):
        measure_middleware(kind)
        measure_error_handlers(kind)


def measure_app(app: FastAPI) -> None:
    _measure_framework()
    hush_app(app)
    # It has answered a request already, so its middleware is in place
    if app.middleware_stack is not None and not isinstance(app.middleware_stack, Requests):
        app.middleware_stack = Requests(app.middleware_stack)
