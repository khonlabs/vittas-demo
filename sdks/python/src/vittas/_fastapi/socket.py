"""One WebSocket. The request that opens it lasts as long as the connection, and every message in it is a job."""

import asyncio
from typing import Any

from starlette.websockets import WebSocketDisconnect

from vittas._core.asgi import App, Message, Receive, Route, Scope, Send, begin
from vittas._core.clean import clean_path
from vittas._core.context import attach
from vittas._core.functions import module_of
from vittas._core.job import end_job, start_job
from vittas._core.open_ended import SWITCHING_PROTOCOLS
from vittas._core.request import HTTPRequest
from vittas._core.safely import safely
from vittas._core.step import Step, StepOptions, StepSpan


def _running_task() -> object:
    try:
        return asyncio.current_task()
    except RuntimeError:
        # In a thread
        return None


class _Doing:
    """What a socket is doing. Everything that the app starts can hold on to this, also after the socket is closed."""

    __slots__ = ("is_idle", "latest", "task")

    def __init__(self, latest: Step) -> None:
        self.task = _running_task()
        # The request until the app answers it, and then one job after the other
        self.latest: Step | None = latest
        # Between two messages, the app only does what nobody asked for
        self.is_idle = False


class _Place(StepSpan):
    """What work for a socket belongs to.

    An app can wait for messages in a task of its own, such as with `asyncio.wait_for` before Python 3.12, and do the
    work in the task that it started with. That one never sees what the other puts into its context, so this looks up
    what the socket is doing. A task that the app starts for one message stays with that message."""

    __slots__ = ("_doing",)

    def __init__(self, doing: _Doing, job: Step | None = None) -> None:
        super().__init__(job)
        self._doing = doing

    def _find(self) -> Step | None:
        doing = self._doing
        if _running_task() is not doing.task:
            return self._step or doing.latest
        return None if doing.is_idle else doing.latest


class Socket:
    def __init__(self, scope: Scope, receive: Receive, send: Send, route: Route) -> None:
        self._scope = scope
        self._receive = receive
        self._send = send
        self._route_of = route
        self._request: HTTPRequest | None = None
        # From then on the app works for messages
        self._is_open = False
        self._is_greeting = False
        self._route: str | None = None
        self._refusal = 403

    async def run(self, app: App) -> None:
        self._request = opening = begin(self._scope)
        if opening is None:
            await app(self._scope, self._receive, self._send)
            return
        self._doing = _Doing(opening.step)
        self._outer = opening.outer
        attach(_Place(self._doing).context(self._outer))
        try:
            await app(self._scope, self.receive, self.send)
        except BaseException as error:
            self._stop(error)
            raise
        else:
            self._stop()
        finally:
            attach(self._outer)

    async def receive(self) -> Message:
        """The app asks for the next message when it is done with the one before."""
        self._end_job()
        message = await self._receive()
        if message["type"] == "websocket.receive":
            self._start_job("message")
        elif message["type"] == "websocket.disconnect":
            self._start_job("close", is_lazy=True)
        return message

    async def send(self, message: Message) -> None:
        await self._send(message)
        kind = message["type"]
        if kind == "websocket.accept":
            self._accept()
            self._start_job("open", is_lazy=True)
        elif self._is_greeting:
            # An app that only sends would never end this job
            self._end_job()
        elif kind == "websocket.close" and not self._is_open:
            self._refuse()
        elif kind == "websocket.http.response.start":
            self._refusal = message["status"]
        elif kind == "websocket.http.response.body" and not message.get("more_body", False):
            self._refuse()

    @safely
    def _accept(self) -> None:
        if self._request is not None:
            self._request.send_headers()
            self._route = self._route_of(self._scope)
            self._is_open = True

    @safely
    def _refuse(self) -> None:
        if self._request is not None:
            self._request.end(self._refusal, self._route_of(self._scope))

    @safely
    def _start_job(self, event: str, *, is_lazy: bool = False) -> None:
        if not self._is_open:
            return
        endpoint: Any = self._scope.get("endpoint")
        name = f"WS {self._route or clean_path(self._scope['path'])} {event}"
        doing = self._doing
        doing.latest = start_job(StepOptions(name, "job", f"WebSocket {event}", module_of(endpoint), is_lazy=is_lazy))
        doing.is_idle, self._is_greeting = False, event == "open"
        attach(_Place(doing, None if self._is_greeting else doing.latest).context(self._outer))

    @safely
    def _end_job(self, error: BaseException | None = None) -> None:
        if not self._is_open:
            return
        self._doing.is_idle, self._is_greeting = True, False
        if self._doing.latest is not None:
            end_job(self._doing.latest, error)

    @safely
    def _stop(self, error: BaseException | None = None) -> None:
        # The caller is gone, or the server stops. Neither is a mistake of the app.
        failure = error if isinstance(error, Exception) and not isinstance(error, WebSocketDisconnect) else None
        request, self._request = self._request, None
        if request is None:
            return
        if self._is_open and not self._doing.is_idle:
            self._end_job(failure)
        elif failure is not None and request.step.entry is not None:
            request.step.entry.hidden = request.step.failure_of(failure)
        # A server answers with 500 for an app that ends without an answer
        has_left = not self._is_open and failure is None and error is not None
        request.end(
            SWITCHING_PROTOCOLS if self._is_open else 500, self._route or self._route_of(self._scope), has_left=has_left
        )
