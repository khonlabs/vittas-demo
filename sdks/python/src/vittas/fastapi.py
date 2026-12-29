"""Measures a FastAPI app.

```python
from fastapi import FastAPI
from vittas.fastapi import vittas

app = vittas(FastAPI())
```"""

from typing import TypeVar, Unpack

from fastapi import FastAPI

from ._core.safely import safely
from ._send.settings import Options
from ._start import start_for

App = TypeVar("App", bound=FastAPI)


def vittas(app: App, **options: Unpack[Options]) -> App:
    """Sends every step of every request to Vittas. Gives the same app back, so it can go around `FastAPI(...)`.

    Without an API key, the app stays as it is."""
    if start_for("fastapi", options, _name_of(app)):
        _measure(app)
    return app


def _name_of(app: FastAPI) -> str:
    title = getattr(app, "title", "")
    # FastAPI calls every app this, so it says nothing
    return title if isinstance(title, str) and title != "FastAPI" else ""


@safely
def _measure(app: FastAPI) -> None:
    from ._fastapi.setup import measure_app

    measure_app(app)
