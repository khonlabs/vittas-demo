"""What a server and an app tell each other about a request, for every framework that speaks ASGI."""

from collections.abc import Awaitable, Callable, Iterable, MutableMapping
from typing import Any

from .open_ended import SWITCHING_PROTOCOLS
from .request import HTTPRequest, Incoming, size_in, split_host, start_request
from .safely import safely
from .step import current_step

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
App = Callable[[Scope, Receive, Send], Awaitable[None]]
# Says which route the app chose, once it is known. It must not raise anything.
Route = Callable[[Scope], str | None]

_WANTED = {b"host", b"content-length", b"traceparent", b"tracestate"}


def headers_of(scope: Scope) -> dict[str, str]:
    """Only the headers that say something about the request itself."""
    return {name.decode(): value.decode("latin-1") for name, value in scope["headers"] if name in _WANTED}


def read_request(scope: Scope) -> Incoming:
    headers = headers_of(scope)
    host, port = split_host(headers["host"]) if "host" in headers else (scope.get("server") or (None, None))
    return Incoming(
        # The first request of a WebSocket is a GET, which the server does not repeat
        method=scope.get("method", "GET"),
        scheme=scope.get("scheme", "http"),
        path=scope["path"],
        host=host,
        port=port,
        size=size_in(headers.get("content-length")),
        headers=headers,
    )


@safely
def begin(scope: Scope) -> HTTPRequest | None:
    return start_request(read_request(scope))


def _header(headers: Iterable[tuple[bytes, bytes]], wanted: bytes) -> str | None:
    return next((value.decode("latin-1") for name, value in headers if name.lower() == wanted), None)


def _keeps_headers(send: Send) -> bool:
    """Daphne sends the headers with the first part of the body. Other servers send them as soon as they have them."""
    return getattr(getattr(send, "func", send), "__module__", None) == "daphne.server"


class Exchange:
    """Follows one request until its last byte is sent, which is when the caller has the answer.
    What the app does after that belongs to the trace, but not to the time of the request."""

    def __init__(self, scope: Scope, receive: Receive, send: Send, route: Route) -> None:
        # A middleware can go on with a copy that has another path, and that is the one that the route is in
        self.scope = scope
        self._receive = receive
        self._send = send
        self._route = route
        self._status: int | None = None
        self._size = 0
        # What the app says about a file that the server sends by itself
        self._length: int | None = None
        self._is_whole = False
        # The caller closed the connection, before the answer started and while it was sent
        self._has_left = False
        self._is_cut = False

    async def run(self, app: App) -> None:
        """Runs the app like the server would, so every exception goes on to the server."""
        request = begin(self.scope)
        if request is None:
            await app(self.scope, self._receive, self._send)
            return
        self._request: HTTPRequest = request
        try:
            await app(self.scope, self.receive, self.send)
        except BaseException as error:
            self._fail(error)
            # The server logs the exception in here, so without other work around, that line still finds its request
            if current_step(request.outer) is not None:
                request.leave()
            raise
        else:
            self._end()
            request.leave()
        finally:
            # The scope leads here, so Python could not free both until it looks for such circles
            self.scope = {}

    async def receive(self) -> Message:
        message = await self._receive()
        if message["type"] in {"http.disconnect", "websocket.disconnect"} and self._status is None:
            self._has_left = True
        return message

    async def send(self, message: Message) -> None:
        try:
            await self._send(message)
        except Exception:
            self._is_cut = True
            raise
        self._follow(message)

    @safely
    def _follow(self, message: Message) -> None:
        kind = message["type"]
        if kind == "http.response.body":
            size = len(message.get("body", b""))
            self._request.send_part(size)
            self._size += size
            if not message.get("more_body", False):
                self._is_whole = True
                self._end()
        elif kind == "http.response.start":
            headers = [*message.get("headers", ())]
            self._status = message["status"]
            self._length = size_in(_header(headers, b"content-length"))
            self._request.content_type = _header(headers, b"content-type")
            if not _keeps_headers(self._send):
                self._request.send_headers()
        elif kind == "websocket.accept":
            self._status = SWITCHING_PROTOCOLS
            self._request.send_headers()
        elif kind == "websocket.close" and self._status is None:
            self._status = 403
        elif kind == "websocket.http.response.start":
            self._status = message["status"]
        elif kind == "http.response.pathsend":
            self._size = self._length or 0
            self._is_whole = True
            self._end()

    @safely
    def _fail(self, error: BaseException) -> None:
        # A server can also stop the work of a request that nobody waits for
        if self._is_cut or not isinstance(error, Exception):
            self._has_left = self._status is None
        else:
            self.break_off(error)
        self._end()

    @safely
    def _end(self) -> None:
        request = self._request
        if request.step.has_ended:
            return
        # A server answers with 500 for an app that ends without an answer
        status = 500 if self._status is None else self._status
        size = self._size if self.scope["type"] == "http" else None
        request.end(status, self._route(self.scope), size, has_left=self._has_left)

    @safely
    def break_off(self, error: BaseException) -> None:
        """An exception that nothing in the app has made an answer from. What goes around the app can still do that,
        and then the status says whether the request failed. When the answer has already started, its status says that
        all is well, but the caller gets half of it."""
        step = self._request.step
        if step.entry is None or step.has_ended or self._is_cut or not isinstance(error, Exception):
            return
        if step.entry.event_of(error).is_recorded:
            # By the job for a message of a WebSocket
            return
        if self._status is None:
            step.entry.cause = step.failure_of(error)
        elif not self._is_whole:
            step.entry.hidden = step.failure_of(error)
