"""What a server and an app tell each other about a request, for every framework that speaks WSGI."""

from collections.abc import Callable, Iterable, Iterator, MutableMapping
from typing import Any, Self

from opentelemetry.context import Context, create_key

from .context import attach, get_current
from .entry import Event
from .open_ended import SWITCHING_PROTOCOLS
from .request import HTTPRequest, Incoming, size_in, split_host, start_request
from .safely import safely
from .step import Step, StepOptions, current_step, go_back, measure, measure_turns

Environ = MutableMapping[str, Any]
App = Callable[[Any, Any], Iterable[bytes]]

_EXCHANGE = create_key("vittas-exchange")
_CLOSE = StepOptions("close response", "provider", "response.close()", is_lazy=True)
# Says that an answer has no more parts
_END = object()


def _text(environ: Environ, name: str) -> str:
    """Servers read the bytes of a path as if they were Latin."""
    return str(environ.get(name, "")).encode("latin-1", "replace").decode("utf-8", "replace")


@safely
def begin(environ: Environ) -> HTTPRequest | None:
    host, port = split_host(environ["HTTP_HOST"]) if environ.get("HTTP_HOST") else (environ.get("SERVER_NAME"), None)
    names = {"traceparent": "HTTP_TRACEPARENT", "tracestate": "HTTP_TRACESTATE"}
    return start_request(
        Incoming(
            method=environ["REQUEST_METHOD"],
            scheme=environ.get("wsgi.url_scheme", "http"),
            path=_text(environ, "SCRIPT_NAME") + _text(environ, "PATH_INFO"),
            host=host,
            port=port,
            size=size_in(environ.get("CONTENT_LENGTH")),
            headers={name: environ[key] for name, key in names.items() if key in environ},
        )
    )


def follow_parts(parts: Iterator[Any], options: StepOptions) -> Iterator[Any]:
    """The app makes the parts while the server sends them, which is after the framework is done with the request."""
    turns = measure_turns(options)
    while True:
        try:
            with turns:
                part = next(parts, _END)
        except BaseException as error:
            turns.end(error)
            raise
        if part is _END:
            turns.end()
            return
        yield part


class Exchange:
    """Follows one request until the server has all of its answer. What the app does after that, when the server closes
    the answer, belongs to the trace, but not to the time of the request."""

    def __init__(self) -> None:
        self._status: int | None = None
        self._headers: list[tuple[str, str]] = []
        self._size = 0
        # The exception that the framework made the answer from
        self._raised: Event | None = None
        self._is_unhandled = False
        self._is_answer = False
        # The app sent it to itself, while it answers another one
        self._is_inside = False
        # What the server sends by itself
        self._file: object = None
        # When the request opened a WebSocket, which goes on until the app returns
        self.conversation: Any = None

    @property
    def step(self) -> Step:
        return self._request.step

    def route(self) -> str | None:
        """Which route the app chose. Asked at the end."""
        return None

    def let_go(self) -> None:
        """Forgets what the framework made of the request. It leads here, so Python could not free both until it looks
        for such circles."""

    def status_of(self, error: BaseException) -> int:
        """What the server answers for an exception that nothing in the app has an answer for."""
        return 500

    @classmethod
    def of(cls, environ: Environ) -> Self | None:
        """An app can have others inside, which get the same request. Nothing of ours is in `environ`, because apps
        write it down or send it to a queue."""
        exchange = get_current().get(_EXCHANGE)
        if not isinstance(exchange, cls):
            return None
        # Work that goes on after the request still has its context
        return exchange if not exchange.step.has_ended and exchange._is_for(environ) else None

    def _is_for(self, environ: Environ) -> bool:
        """Middleware can hand on a copy, or put something else in place of the body, but seldom does both. An app that
        sends a request to itself does."""
        return environ is self._environ or environ.get("wsgi.input", self) is self._body

    def run(self, app: App, environ: Environ, start_response: Callable[..., Any]) -> Iterable[bytes]:
        """Runs the app like the server would, so every exception goes on to the server."""
        request = begin(environ)
        if request is None:
            return app(environ, start_response)
        self._request: HTTPRequest = request
        self._is_inside = current_step(request.outer) is not None
        self._environ, self._body = environ, environ.get("wsgi.input")
        request.context = Context({**request.context, _EXCHANGE: self})
        attach(request.context)
        self._watch_files(environ)

        def start(status: str, headers: list[tuple[str, str]], *more: Any, **named: Any) -> Callable[[bytes], Any]:
            write = start_response(status, headers, *more, **named)
            self._start(status, headers)

            def write_and_count(data: bytes) -> Any:
                self._send(data)
                return write(data)

            return write_and_count

        try:
            answer = app(environ, start)
        except BaseException as error:
            self._break_off(error)
            raise
        finally:
            if self.conversation is not None:
                self.conversation.end()
                self._end()
            # The next request comes in the same thread
            request.leave()
        return self._follow(environ, answer) or answer

    @safely
    def _start(self, status: str, headers: list[tuple[str, str]]) -> None:
        # The server keeps both until the first part of the body comes. After a WebSocket, nobody gets them.
        if self.conversation is None:
            self._status, self._headers = int(status.split(" ", 1)[0]), headers

    @safely
    def _watch_files(self, environ: Environ) -> None:
        """A server that gets its own kind of object sends the file by itself. In most servers that is a class. uWSGI
        has a function, and only knows the file again when it gets the same object."""
        make = environ.get("wsgi.file_wrapper")
        if make is None or isinstance(make, type):
            return

        def make_file(*given: Any, **named: Any) -> Any:
            self._file = make(*given, **named)
            return self._file

        environ["wsgi.file_wrapper"] = make_file

    @safely
    def _follow(self, environ: Environ, answer: Iterable[bytes]) -> Iterable[bytes] | None:
        if isinstance(answer, list | tuple):
            # Servers ask how many parts it has, so it has to stay what it is
            for part in answer:
                self._send(part)
            self._end()
            return None
        file = environ.get("wsgi.file_wrapper")
        if answer is self._file or (isinstance(file, type) and isinstance(answer, file)):
            self._size = self._length() or 0
            self._end()
            return None
        return _Answer(self, answer)

    def _header(self, wanted: str) -> str | None:
        return next((value for name, value in self._headers if name.lower() == wanted), None)

    def _length(self) -> int | None:
        """What the app says about the answer."""
        return size_in(self._header("content-length"))

    @safely
    def _send(self, part: bytes) -> None:
        self._request.send_part(len(part))
        self._size += len(part)
        # An app that asks itself, as with the test client, often only looks at the status and never comes back
        if self._is_inside and self._size == self._length():
            self._end()

    @safely
    def note(self, error: BaseException, *, is_unhandled: bool = False, is_answer: bool = False) -> None:
        """An exception that the framework makes an answer from. When the app has nothing for it, this is what went
        wrong, although more can fail while the error page is made. `is_answer` is for one that has an answer in it."""
        step = self._request.step
        if step.entry is not None and not self._is_unhandled:
            self._is_unhandled = is_unhandled
            step.entry.cause = step.failure_of(error)
            self._raised, self._is_answer = step.entry.event_of(error), is_answer

    @safely
    def _break_off(self, error: BaseException) -> None:
        """Nothing in the app has made an answer from this. When the answer has already started, its status says that
        all is well, but the caller gets half of it."""
        step = self._request.step
        if self.conversation is not None:
            self.conversation.end(error)
        elif step.entry is not None and not step.has_ended:
            step.entry.hidden = step.failure_of(error)
            if not self._size:
                self._status = self.status_of(error)
        self._end()

    @safely
    def _end(self) -> None:
        request, status = self._request, 500 if self._status is None else self._status
        if request.step.has_ended:
            return
        if self._raised is not None and (300 <= status < 400 or status == 204 or (self._is_answer and status < 400)):
            # Such as one that says who has to sign in first, or that there is nothing to change
            self._raised.is_expected = True
        request.content_type = self._header("content-type")
        request.end(status, self.route(), None if status == SWITCHING_PROTOCOLS else self._size)
        self._environ, self._body = {}, None
        self.let_go()

    @safely
    def switch_protocols(self) -> None:
        """The caller and the app go on with a WebSocket, which can take hours. What the app does then belongs to its
        messages, and the request ends with the connection."""
        self._status = SWITCHING_PROTOCOLS
        self._request.send_headers()
        go_back(self._request.outer, self._request.context)


class _Answer:
    """What the server gets in place of the answer. It reads the parts, and closes the answer when it has sent all of
    them or when the caller has left."""

    __slots__ = ("_answer", "_exchange", "_parts")

    def __init__(self, exchange: Exchange, answer: Iterable[bytes]) -> None:
        self._exchange = exchange
        self._answer = answer
        self._parts: Iterator[bytes] | None = None

    def __iter__(self) -> Iterator[bytes]:
        return self

    def __next__(self) -> bytes:
        exchange, outer = self._exchange, get_current()
        attach(exchange._request.context)
        try:
            if self._parts is None:
                self._parts = iter(self._answer)
            part = next(self._parts)
        except StopIteration:
            exchange._end()
            raise
        except BaseException as error:
            exchange._break_off(error)
            raise
        finally:
            attach(outer)
        exchange._send(part)
        return part

    def __del__(self) -> None:
        # Middleware can forget to close an answer that it does not use
        self._exchange._end()

    def close(self) -> None:
        exchange, outer = self._exchange, get_current()
        exchange._end()
        close = getattr(self._answer, "close", None)
        if close is None:
            return
        attach(exchange._request.context)
        try:
            with measure(_CLOSE):
                close()
        finally:
            attach(outer)
