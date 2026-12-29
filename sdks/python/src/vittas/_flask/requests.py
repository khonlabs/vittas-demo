"""The outermost part of an app, which every request goes through."""

import functools
import sys
from collections.abc import Callable, Iterable
from typing import Any

import flask

# Other libraries that measure put their own class in place of `flask.Flask`
from flask.app import Flask

from vittas._core.functions import patch
from vittas._core.safely import safely
from vittas._core.wsgi import Environ, Exchange

from .route import route_of


class _Exchange(Exchange):
    # What Flask made of the request. The server only gets bytes.
    context: Any = None

    def route(self) -> str | None:
        return None if self.context is None else route_of(self.context)

    def let_go(self) -> None:
        self.context = None


def _is_socket(environ: Environ) -> bool:
    """A WebSocket stays open for hours and has no answer. Extensions run it inside of a view."""
    return str(environ.get("HTTP_UPGRADE", "")).lower() == "websocket"


def _measure_app(original: Any) -> Any:
    def run(self: Flask, environ: Environ, start_response: Callable[..., Any]) -> Iterable[bytes]:
        if _is_socket(environ) or Exchange.of(environ) is not None:
            return original(self, environ, start_response)  # type: ignore[no-any-return]
        return _Exchange().run(functools.partial(original, self), environ, start_response)

    return run


@safely
def _remember(environ: Environ, context: Any) -> None:
    exchange = Exchange.of(environ)
    if isinstance(exchange, _Exchange):
        exchange.context = context


def _measure_context(original: Any) -> Any:
    def request_context(self: Flask, environ: Environ) -> Any:
        context = original(self, environ)
        _remember(environ, context)
        return context

    return request_context


@safely
def note(error: BaseException, *, is_unhandled: bool = False) -> None:
    """Flask makes an answer from every exception, so few of them come out of the app."""
    exchange = Exchange.of(flask.request.environ) if flask.has_request_context() else None
    if exchange is not None:
        exchange.note(error, is_unhandled=is_unhandled)


def _measure_exceptions(original: Any) -> Any:
    """Extensions such as Flask-RESTful handle exceptions in a way of their own, and also write them down with this."""

    def log_exception(self: Flask, *given: Any, **named: Any) -> Any:
        error = sys.exception()
        if error is not None:
            note(error, is_unhandled=True)
        return original(self, *given, **named)

    return log_exception


def measure_requests() -> None:
    # A server can be given either of them, and the app can put middleware between the two
    patch(Flask, "__call__", _measure_app)
    patch(Flask, "wsgi_app", _measure_app)
    patch(Flask, "request_context", _measure_context)
    patch(Flask, "log_exception", _measure_exceptions)
