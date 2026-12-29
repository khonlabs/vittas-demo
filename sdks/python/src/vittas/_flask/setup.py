"""Puts steps into Flask. Everything here is loaded when the SDK is on, so that a version of Flask that has moved
something only loses its steps."""

import functools
import os
from typing import Any

from vittas._core.functions import patch
from vittas._core.imports import when_imported
from vittas._core.runtime import running
from vittas._core.safely import safely

from .functions import measure_functions
from .requests import measure_requests
from .work import measure_work


@safely
def _step_aside() -> None:
    runtime = running()
    if runtime is not None and os.environ.get("WERKZEUG_RUN_MAIN") != "true":
        runtime.stop()


def _measure_reloader() -> None:
    from werkzeug import _reloader

    def around(original: Any) -> Any:
        def run_with_reloader(*args: Any, **kwargs: Any) -> Any:
            """One process only watches the files, and starts another one with the app each time they change."""
            _step_aside()
            return original(*args, **kwargs)

        return run_with_reloader

    patch(_reloader, "run_with_reloader", around)


def _measure_sock() -> None:
    from .socket import measure_sock

    measure_sock()


def _measure_socketio() -> None:
    from .socket import measure_socketio

    measure_socketio()


def _measure_login() -> None:
    from .login import measure_login

    measure_login()


@functools.cache
def measure_framework() -> None:
    """All apps in the process share the parts of Flask, also those that are mounted in another one."""
    measure_requests()
    measure_functions()
    measure_work()
    when_imported("werkzeug._reloader", _measure_reloader)
    when_imported("flask_login.login_manager", _measure_login)
    when_imported("simple_websocket.ws", _measure_sock)
    when_imported("flask_socketio", _measure_socketio)
