"""The outermost part of an app, which every request goes through."""

import sys
from functools import partial
from typing import Any

import anyio.to_thread
from starlette.applications import Starlette

from vittas._core.asgi import App, Exchange, Message, Receive, Scope, Send
from vittas._core.functions import patch
from vittas._core.safely import safely
from vittas._send.process import loop_delay
from vittas._send.uncaught import record_uncaught
from vittas._start import flush

from .route import route_of
from .socket import Socket

_watch_loop = safely(loop_delay.watch)


def _measured(original: Any) -> Any:
    async def __call__(self: Starlette, scope: Scope, receive: Receive, send: Send) -> None:  # noqa: N807
        app: App = partial(original, self)
        # An app that is mounted in another one gets the same scope
        if "vittas" in scope:
            await app(scope, receive, send)
        elif scope["type"] == "http":
            _watch_loop()
            await _run(app, scope, Exchange(scope, receive, send, partial(route_of, self)))
        elif scope["type"] == "websocket":
            _watch_loop()
            await _run(app, scope, Socket(scope, receive, send, partial(route_of, self)))
        elif scope["type"] == "lifespan":
            await _live(app, scope, receive, send)
        else:
            await app(scope, receive, send)

    return __call__


async def _run(app: App, scope: Scope, connection: Exchange | Socket) -> None:
    scope["vittas"] = connection
    try:
        await connection.run(app)
    finally:
        # The scope and the connection lead to each other, and a server can keep the scope for a while
        scope.pop("vittas", None)


async def _live(app: App, scope: Scope, receive: Receive, send: Send) -> None:
    """Runs from the start of the app to its end."""

    async def tell(message: Message) -> None:
        # After any of these, a server can end the process without giving anyone else a turn
        if message["type"] in {"lifespan.startup.failed", "lifespan.shutdown.failed"}:
            # Starlette says this while it handles the exception
            error = sys.exc_info()[1]
            await anyio.to_thread.run_sync(flush if error is None else partial(record_uncaught, error))
        elif message["type"] == "lifespan.shutdown.complete":
            await anyio.to_thread.run_sync(flush)
        await send(message)

    await app(scope, receive, tell)


def measure_requests() -> None:
    """Goes around the app and not into its middleware. The instrumentation of OpenTelemetry looks at the outermost
    part of that, and does nothing when it is not the one of Starlette."""
    patch(Starlette, "__call__", _measured)
