"""What a server and an app tell each other about a request, for every framework that speaks WSGI."""

from collections.abc import Callable, Iterable, Iterator, MutableMapping
from typing import Any

from opentelemetry.context import attach, get_current

from .entry import Event
from .request import HTTPRequest, Incoming, size_in, split_host, start_request
from .safely import safely
from .step import StepOptions, current_step, measure, measure_turns

Environ = MutableMapping[str, Any]
App = Callable[[Any, Any], Iterable[bytes]]

# Where the server and everything around the app can find the request that is being measured
_PLACE = "vittas"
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
        # The app sent it to itself, while it answers another one
        self._is_inside = False

    def route(self) -> str | None:
        """Which route the app chose. Asked at the end."""
        return None

    def let_go(self) -> None:
        """Forgets what the framework made of the request. It leads here, so Python could not free both until it looks
        for such circles."""

    @staticmethod
    def of(environ: Environ) -> "Exchange | None":
        """An app can have others inside, which get the same request."""
        exchange = environ.get(_PLACE)
        # A server or library can use what it knows about a request again
        return exchange if isinstance(exchange, Exchange) and not exchange._request.step.has_ended else None

    def run(self, app: App, environ: Environ, start_response: Callable[..., Any]) -> Iterable[bytes]:
        """Runs the app like the server would, so every exception goes on to the server."""
        request = begin(environ)
        if request is None:
            return app(environ, start_response)
        self._request: HTTPRequest = request
        self._is_inside = current_step(request.outer) is not None
        environ[_PLACE] = self

        def start(status: str, headers: list[tuple[str, str]], *more: Any, **named: Any) -> Callable[[bytes], Any]:
            write = start_response(status, headers, *more, **named)
            self._start(status, headers)

            def write_and_count(data: bytes) -> Any:
                self._size += len(data)
                return write(data)

            return write_and_count

        try:
            answer = app(environ, start)
        except BaseException as error:
            self._break_off(error)
            raise
        finally:
            # The next request comes in the same thread
            request.leave()
        return self._follow(environ, answer) or answer

    @safely
    def _start(self, status: str, headers: list[tuple[str, str]]) -> None:
        self._status, self._headers = int(status[:3]), headers

    @safely
    def _follow(self, environ: Environ, answer: Iterable[bytes]) -> Iterable[bytes] | None:
        if isinstance(answer, list | tuple):
            # Servers ask how many parts it has, so it has to stay what it is
            self._size += sum(map(len, answer))
            self._end()
            return None
        file = environ.get("wsgi.file_wrapper")
        if isinstance(file, type) and isinstance(answer, file):
            # A server that gets its own kind of object sends the file by itself
            self._size = self._length() or 0
            self._end()
            return None
        return _Answer(self, answer)

    def _length(self) -> int | None:
        """What the app says about the answer."""
        lengths = (size_in(value) for name, value in self._headers if name.lower() == "content-length")
        return next(lengths, None)

    @safely
    def _count(self, part: bytes) -> None:
        self._size += len(part)
        # An app that asks itself, as with the test client, often only looks at the status and never comes back
        if self._is_inside and self._size == self._length():
            self._end()

    @safely
    def note(self, error: BaseException, *, is_unhandled: bool = False) -> None:
        """An exception that the framework makes an answer from. When the app has nothing for it, this is what went
        wrong, although more can fail while the error page is made."""
        step = self._request.step
        if step.entry is not None and not self._is_unhandled:
            self._is_unhandled = is_unhandled
            step.entry.cause = step.failure_of(error)
            self._raised = step.entry.event_of(error)

    @safely
    def _break_off(self, error: BaseException) -> None:
        """Nothing in the app has made an answer from this. When the answer has already started, its status says that
        all is well, but the caller gets half of it."""
        step = self._request.step
        if step.entry is not None and not step.has_ended:
            step.entry.hidden = step.failure_of(error)
            if not self._size:
                # A server answers with 500 for an app that raises an exception
                self._status = 500
        self._end()

    @safely
    def _end(self) -> None:
        request, status = self._request, 500 if self._status is None else self._status
        if request.step.has_ended:
            return
        if self._raised is not None and 300 <= status < 400:
            # Such as one that says who has to sign in first
            self._raised.is_expected = True
        request.end(status, self.route(), self._size)
        self.let_go()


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
        exchange._count(part)
        return part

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
