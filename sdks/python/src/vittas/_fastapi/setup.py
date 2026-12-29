"""Puts steps into FastAPI. Everything here is loaded when the SDK is on, so that a version of FastAPI that has moved
something only loses its steps."""

import functools

from fastapi import FastAPI
from starlette.applications import Starlette

from .middleware import measure_middleware
from .own_telemetry import hush_app, hush_requests
from .requests import measure_requests
from .steps import measure_error_handlers, measure_steps


@functools.cache
def _measure_framework() -> None:
    """All apps in the process share the parts of FastAPI, also those that are mounted in another one."""
    hush_requests()
    measure_requests()
    measure_steps()
    for kind in (FastAPI, Starlette):
        measure_middleware(kind)
        measure_error_handlers(kind)


def measure_app(app: FastAPI) -> None:
    _measure_framework()
    hush_app(app)
