"""One WebSocket. The request that opens it ends when the app accepts it, and every message after that is a job."""

from typing import Any

from opentelemetry.context import attach
from starlette.websockets import WebSocketDisconnect

from vitthas._core.asgi import App, Message, Receive, Scope, Send, begin
from vitthas._core.functions import module_of
from vitthas._core.job import end_job, start_job
from vitthas._core.request import HTTPRequest
from vitthas._core.safely import safely
from vitthas._core.step import Step, StepOptions

from .route import route_of


class Socket:
    def __init__(self, scope: Scope, receive: Receive, send: Send) -> None:
        self._scope = scope
        self._receive = receive
        self._send = send
        # The request until the app answers it, and then what the app does at the moment
        self._request: HTTPRequest | None = None
        self._job: Step | None = None
        self._is_greeting = False
        self._route: str | None = None
        self._refusal = 403

    async def run(self, app: App) -> None:
        self._request = opening = begin(self._scope)
        if opening is None:
            await app(self._scope, self._receive, self._send)
            return
        self._outer = opening.outer
        try:
            await app(self._scope, self.receive, self.send)
        except BaseException as error:
            self._stop(error)
            raise
        self._stop()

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
            self._answer(101)
            self._start_job("open", is_lazy=True)
            self._is_greeting = True
        elif self._request is None:
            # An app that only sends would never end this job
            if self._is_greeting:
                self._end_job()
        elif kind == "websocket.close":
            self._answer(self._refusal)
        elif kind == "websocket.http.response.start":
            self._refusal = message["status"]
        elif kind == "websocket.http.response.body" and not message.get("more_body", False):
            self._answer(self._refusal)

    @safely
    def _answer(self, status: int, *, has_left: bool = False) -> None:
        request, self._request = self._request, None
        if request is not None:
            self._route = route_of(self._scope)
            request.end(status, self._route, has_left=has_left)
            request.leave()

    @safely
    def _start_job(self, event: str, *, is_lazy: bool = False) -> None:
        if self._request is not None:
            return
        endpoint: Any = self._scope.get("endpoint")
        name = f"WS {self._route or self._scope['path']} {event}"
        self._job = start_job(StepOptions(name, "job", f"WebSocket {event}", module_of(endpoint), is_lazy=is_lazy))
        if self._job is not None:
            attach(self._job.context(self._outer))

    @safely
    def _end_job(self, error: BaseException | None = None) -> None:
        job, self._job, self._is_greeting = self._job, None, False
        if job is not None:
            attach(self._outer)
            end_job(job, error)

    @safely
    def _stop(self, error: BaseException | None = None) -> None:
        # The caller is gone, or the server stops. Neither is a mistake of the app.
        failure = error if isinstance(error, Exception) and not isinstance(error, WebSocketDisconnect) else None
        if self._request is None:
            self._end_job(failure)
            return
        if failure is not None:
            self._request.step.report(self._request.step.failure_of(failure))
        # A server answers with 500 for an app that ends without an answer
        self._answer(500, has_left=failure is None and error is not None)
