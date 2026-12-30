"""The outermost part of an app, which every request goes through."""

import functools
import sys
from collections.abc import Callable, Iterable
from typing import Any

import flask

# Other libraries that measure put their own class in place of `flask.Flask`
from flask.app import Flask
from werkzeug.exceptions import HTTPException

from vittas._core.functions import patch
from vittas._core.safely import safely
from vittas._core.wsgi import Environ, Exchange

from .route import route_of
from .socket import can_follow, conversation_in, is_socket, is_transport


class _Exchange(Exchange):
    # What Flask made of the request. The server only gets bytes.
    context: Any = None

    def route(self) -> str | None:
        return None if self.context is None else route_of(self.context)

    def status_of(self, error: BaseException) -> int:
        # Such as in Connexion, which has an answer for it outside of Flask
        code = error.code if isinstance(error, HTTPException) else None
        return code if isinstance(code, int) else super().status_of(error)

    def let_go(self) -> None:
        self.context = None


@safely
def _is_left_out(app: Flask, environ: Environ) -> bool:
    """Requests that stay open for hours would look slow."""
    return is_transport(app, environ) or (is_socket(environ) and not can_follow(environ))


def _measure_app(original: Any) -> Any:
    def run(self: Flask, environ: Environ, start_response: Callable[..., Any]) -> Iterable[bytes]:
        if Exchange.of(environ) is not None or _is_left_out(self, environ):
            return original(self, environ, start_response)  # type: ignore[no-any-return]
        return _Exchange().run(functools.partial(original, self), environ, start_response)

    return run


@safely
def _remember(environ: Environ, context: Any) -> None:
    exchange = _Exchange.of(environ)
    # An app can answer several requests in one, with a copy of the first. Another app only gets the same request when
    # the first one has no route for it.
    if exchange is not None and (exchange.context is None or exchange.context.request.url_rule is None):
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
    if not flask.has_request_context():
        return
    request = flask.request._get_current_object()  # type: ignore[attr-defined]
    if (conversation := conversation_in(request.environ)) is not None:
        conversation.end(error)
        return
    exchange = _Exchange.of(request.environ)
    if exchange is not None and exchange.context is not None and exchange.context.request is request:
        exchange.note(error, is_unhandled=is_unhandled, is_answer=isinstance(error, HTTPException))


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
