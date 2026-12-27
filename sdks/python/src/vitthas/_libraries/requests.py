"""Requests of the library with this name. The headers of the trace are added by urllib3, which it is built on."""

from typing import Any

from requests import Session

from vitthas._core.functions import patch
from vitthas._core.step import measure

from .outgoing import answered, describe


def _around(original: Any) -> Any:
    def send(self: Session, request: Any, **options: Any) -> Any:
        with measure(describe(request.method, request.url, "requests")) as step:
            response = original(self, request, **options)
            answered(step, response.status_code)
            return response

    return send


def measure_library() -> None:
    patch(Session, "send", _around)
