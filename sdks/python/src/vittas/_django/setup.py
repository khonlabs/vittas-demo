"""Decides whether this process runs the app, and then measures it."""

import os
import sys
from pathlib import Path
from typing import cast

from django.conf import settings
from django.core.management import get_commands

from vittas._core.files import is_app_module
from vittas._core.imports import when_imported
from vittas._core.safely import safely
from vittas._send.settings import Options
from vittas._start import start_for

# Folders that projects keep their settings in, which say nothing about the project
_USUAL_NAMES = {"app", "backend", "config", "conf", "core", "project", "server", "settings", "src"}
# Commands that run the app, with the variable that they set for the process that has it. The second is a popular one of
# django-extensions.
_RELOADED = {"runserver": "RUN_MAIN", "runserver_plus": "WERKZEUG_RUN_MAIN"}
_is_measured = False


def _is_tool() -> bool:
    """Says whether this is a command such as `migrate`, which works on the app but does not run it."""
    if Path(sys.argv[0]).name not in {"manage.py", "django-admin", "__main__.py"} or len(sys.argv) < 2:
        return False
    name = sys.argv[1]
    if name in _RELOADED:
        # One process only watches the files, and starts another one with the app each time they change
        return "--noreload" not in sys.argv and os.environ.get(_RELOADED[name]) != "true"
    owner = get_commands().get(name)
    # Commands of other libraries can run the app, such as the worker of a queue
    return isinstance(owner, str) and owner.startswith("django.")


def _name_of_app() -> str:
    name = str(settings.SETTINGS_MODULE).partition(".")[0]
    return "" if name in _USUAL_NAMES or not is_app_module(name) else name


@safely
def measure_app() -> None:
    global _is_measured
    options = cast("Options", getattr(settings, "VITTAS", {}))
    if _is_measured or _is_tool() or not start_for("django", options, _name_of_app()):
        return
    _is_measured = True
    _measure_framework()


def _measure_framework() -> None:
    from . import database, middleware, requests, views, work

    requests.measure_requests()
    middleware.measure_middleware()
    views.measure_views()
    work.measure_work()
    database.measure_database()
    when_imported("rest_framework.views", _measure_rest)
    when_imported("ninja.main", _measure_ninja)
    when_imported("channels.consumer", _measure_channels)


# Imports of their own, because few apps have all of these


def _measure_rest() -> None:
    from .rest import measure_rest

    measure_rest()


def _measure_ninja() -> None:
    from .ninja import measure_ninja

    measure_ninja()


def _measure_channels() -> None:
    from .channels import measure_channels

    measure_channels()
