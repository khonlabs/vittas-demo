"""The outermost part of an app, which every request goes through."""

import sys
from functools import partial

import anyio.to_thread

from vitthas._core.asgi import App, Exchange, Message, Receive, Scope, Send
from vitthas._core.safely import safely
from vitthas._send.process import loop_delay
from vitthas._send.uncaught import record_uncaught
from vitthas._start import flush

from .route import route_of
from .socket import Socket

_watch_loop = safely(loop_delay.watch)


class Requests:
    def __init__(self, app: App) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # An app that is mounted in another one gets the same scope
        if "vitthas" in scope:
            await self.app(scope, receive, send)
        elif scope["type"] == "http":
            _watch_loop()
            scope["vitthas"] = exchange = Exchange(scope, receive, send, route_of)
            await exchange.run(self.app)
        elif scope["type"] == "websocket":
            scope["vitthas"] = socket = Socket(scope, receive, send)
            await socket.run(self.app)
        elif scope["type"] == "lifespan":
            await self._live(scope, receive, send)
        else:
            await self.app(scope, receive, send)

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
