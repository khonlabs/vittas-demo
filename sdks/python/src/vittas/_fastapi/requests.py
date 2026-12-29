"""The outermost part of an app, which every request goes through."""

import sys
from functools import partial

import anyio.to_thread

from vittas._core.asgi import App, Exchange, Message, Receive, Scope, Send
from vittas._core.safely import safely
from vittas._send.process import loop_delay
from vittas._send.uncaught import record_uncaught
from vittas._start import flush

from .route import route_of
from .socket import Socket

_watch_loop = safely(loop_delay.watch)


class Requests:
    def __init__(self, app: App) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # An app that is mounted in another one gets the same scope
        if "vittas" in scope:
            await self.app(scope, receive, send)
        elif scope["type"] == "http":
            _watch_loop()
            await self._run(scope, Exchange(scope, receive, send, partial(route_of, scope.get("app"))))
        elif scope["type"] == "websocket":
            _watch_loop()
            await self._run(scope, Socket(scope, receive, send, partial(route_of, scope.get("app"))))
        elif scope["type"] == "lifespan":
            await self._live(scope, receive, send)
        else:
            await self.app(scope, receive, send)

    async def _run(self, scope: Scope, connection: Exchange | Socket) -> None:
        scope["vittas"] = connection
        try:
            await connection.run(self.app)
        finally:
            # The scope and the connection lead to each other, and a server can keep the scope for a while
            scope.pop("vittas", None)

    async def _live(self, scope: Scope, receive: Receive, send: Send) -> None:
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

        await self.app(scope, receive, tell)
