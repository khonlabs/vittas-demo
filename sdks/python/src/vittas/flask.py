"""Measures a Flask app.

```python
from flask import Flask
from vittas.flask import vittas

app = vittas(Flask(__name__))
```"""

import os
import sys
from typing import TypeVar, Unpack

from flask import Flask

from ._core.safely import safely
from ._send.settings import Options
from ._start import start_for

App = TypeVar("App", bound=Flask)

# Names that apps give the file they start with, which say nothing about the app
_USUAL_NAMES = {"__init__", "__main__", "api", "app", "application", "backend", "main", "run", "server", "src", "wsgi"}
# Commands that work on the app but do not run it. The last one is of Flask-Migrate.
_TOOLS = {"routes", "shell", "db"}
_WITH_VALUE = {"--app", "-A", "--env-file", "-e"}


def vittas(app: App, **options: Unpack[Options]) -> App:
    """Sends every step of every request to Vittas. Gives the same app back, so it can go around `Flask(...)`.

    Without an API key, the app stays as it is."""
    if not _is_tool() and start_for("flask", options, _name_of(app) or ""):
        _measure()
    return app


def _is_tool() -> bool:
    if os.environ.get("FLASK_RUN_FROM_CLI") != "true":
        return False
    given = iter(sys.argv[1:])
    for each in given:
        if each in _WITH_VALUE:
            next(given, None)
        elif not each.startswith("-"):
            return each in _TOOLS
    return False


@safely
def _name_of(app: Flask) -> str:
    name = app.name.partition(".")[0]
    return "" if name in _USUAL_NAMES else name


@safely
def _measure() -> None:
    from ._flask.setup import measure_framework

    measure_framework()
