"""The outermost part of an app, which every request goes through."""

from collections.abc import AsyncIterator, Iterator, Mapping
from typing import Any

from django.contrib.staticfiles.handlers import StaticFilesHandlerMixin
from django.core.handlers import exception
from django.core.handlers.asgi import ASGIHandler
from django.core.handlers.base import BaseHandler
from django.core.handlers.wsgi import WSGIHandler
from django.http import HttpRequest
from django.http.response import HttpResponseBase, StreamingHttpResponse
from django.urls import Resolver404
from opentelemetry.context import Context, attach, create_key, get_current

from vittas._core.asgi import Exchange, Receive, Scope, Send
from vittas._core.functions import patch
from vittas._core.request import HTTPRequest, Incoming, size_in, split_host, start_request
from vittas._core.safely import safely
from vittas._core.step import StepOptions, current_step, measure_turns
from vittas._send.process import loop_delay

from .route import route_of

_SEEN = create_key("vittas-django")
_STREAM = StepOptions("write response", "request", "StreamingHttpResponse", is_lazy=True)
# Says that an answer has no more parts
_END = object()

_watch_loop = safely(loop_delay.watch)


class _Seen:
    """What Django makes of a request and its answer. The server only gets bytes."""

    __slots__ = ("_is_taken", "has_no_route", "request", "response")

    def __init__(self) -> None:
        self.request: HttpRequest | None = None
        self.response: HttpResponseBase | None = None
        # Django has looked for the view and found none
        self.has_no_route = False
        self._is_taken = False

    def take(self, request: HttpRequest) -> bool:
        """Says no for a request that the app makes to itself while it answers this one, as with the test client."""
        if self._is_taken:
            return False
        self._is_taken = True
        self.request = request
        return True

    def let_go(self) -> None:
        """A thread or task that goes on after the request has the same context, and would keep all of it in memory."""
        self.request = self.response = None

    def route(self) -> str | None:
        request = self.request
        if request is None or (self.has_no_route and request.resolver_match is None):
            return None
        return route_of(request)

    @safely
    def answer(self, response: HttpResponseBase) -> None:
        self.response = response
        # The server reads a file by itself
        if isinstance(response, StreamingHttpResponse) and not _is_file(response):
            follow = _follow_async if response.is_async else _follow
            response._iterator = follow(response._iterator)


def _is_file(response: HttpResponseBase) -> bool:
    return getattr(response, "file_to_stream", None) is not None


def _follow(parts: Iterator[Any]) -> Iterator[Any]:
    """The app makes the parts while the server sends them, which is after Django is done with the request."""
    turns = measure_turns(_STREAM)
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


async def _follow_async(parts: AsyncIterator[Any]) -> AsyncIterator[Any]:
    turns = measure_turns(_STREAM)
    while True:
        try:
            with turns:
                part = await anext(parts, _END)
        except BaseException as error:
            turns.end(error)
            raise
        if part is _END:
            turns.end()
            return
        yield part


def _seen() -> _Seen | None:
    return get_current().get(_SEEN)  # type: ignore[return-value]


class _Within:
    """Sets what the work inside `with` belongs to. Nothing is for a request that the app makes to itself."""

    __slots__ = ("_outer", "_seen")

    def __init__(self, seen: _Seen | None) -> None:
        self._seen = seen

    def __enter__(self) -> None:
        self._outer = get_current()
        attach(Context({**self._outer, _SEEN: self._seen}))

    def __exit__(self, *_: object) -> None:
        attach(self._outer)


class _Sending:
    """What the server gets in place of the answer. It reads the parts, and closes the answer when it has sent all of
    them or when the caller has left.

    Made for each request, because an app can give the same answer to several requests at once."""

    __slots__ = ("_request", "_response", "_seen", "_sent")

    def __init__(self, request: HTTPRequest, seen: _Seen, response: HttpResponseBase) -> None:
        self._request = request
        self._seen = seen
        self._response = response
        # How much of a streamed answer went out so far
        self._sent = 0

    def __iter__(self) -> Iterator[bytes]:
        is_streamed = self._response.streaming and not _is_file(self._response)
        return self._stream() if is_streamed else iter(self._response)

    def _stream(self) -> Iterator[bytes]:
        parts: Iterator[bytes] | None = None
        while True:
            outer = get_current()
            attach(self._request.context)
            try:
                if parts is None:
                    parts = iter(self._response)
                part = next(parts, None)
            except BaseException as error:
                self._break_off(error)
                raise
            finally:
                attach(outer)
            if part is None:
                return
            self._sent += len(part)
            yield part

    @safely
    def _break_off(self, error: BaseException) -> None:
        """The answer has started with a good status, and the caller gets half of it."""
        step = self._request.step
        if step.entry is not None:
            step.entry.hidden = step.failure_of(error)

    def close(self) -> None:
        _end(self._request, self._seen, self._response, self._sent)
        self._response.close()


def _text(environ: Mapping[str, Any], name: str) -> str:
    """Servers read the bytes of a path as if they were Latin."""
    return str(environ.get(name, "")).encode("latin-1", "replace").decode("utf-8", "replace")


@safely
def _begin(environ: Mapping[str, Any]) -> HTTPRequest | None:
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


def _size(response: HttpResponseBase, sent: int) -> int | None:
    if _is_file(response):
        return size_in(response.get("Content-Length"))
    return sent if response.streaming else len(response.content)


@safely
def _end(request: HTTPRequest, seen: _Seen, response: HttpResponseBase, sent: int = 0) -> None:
    request.end(response.status_code, seen.route(), _size(response, sent))
    seen.let_go()


@safely
def _until_sent(request: HTTPRequest, seen: _Seen, answer: Any) -> Any:
    if isinstance(answer, HttpResponseBase):
        return _Sending(request, seen, answer)
    # A server sends a file faster when it gets its own kind of object, and Django lets that one close the answer
    file = seen.response
    if file is not None:
        file._resource_closers.append(lambda: _end(request, seen, file))
    return answer


@safely
def _fail(request: HTTPRequest, seen: _Seen, error: BaseException) -> None:
    request.step.report(request.step.failure_of(error))
    # A server answers with 500 for an app that raises an exception
    request.end(500, seen.route())
    seen.let_go()


def _measure_wsgi(original: Any) -> Any:
    def __call__(self: WSGIHandler, environ: Any, start_response: Any) -> Any:  # noqa: N807
        # The files that `runserver` serves say nothing about the app
        if isinstance(self, StaticFilesHandlerMixin):
            return original(self, environ, start_response)
        seen = _Seen()
        # The next request comes in the same thread
        with _Within(seen):
            request = _begin(environ)
            if request is None:
                return original(self, environ, start_response)
            try:
                answer = original(self, environ, start_response)
            except BaseException as error:
                _fail(request, seen, error)
                raise
            return _until_sent(request, seen, answer) or answer

    return __call__


def _measure_asgi(original: Any) -> Any:
    async def __call__(self: ASGIHandler, scope: Scope, receive: Receive, send: Send) -> None:  # noqa: N807
        # An app around this one can measure its requests as well
        if scope["type"] != "http" or "vittas" in scope or isinstance(self, StaticFilesHandlerMixin):
            await original(self, scope, receive, send)
            return
        _watch_loop()
        seen, outer = _Seen(), get_current()
        attach(Context({**outer, _SEEN: seen}))
        scope["vittas"] = exchange = Exchange(scope, receive, send, lambda _: seen.route())
        try:
            await exchange.run(lambda *given: original(self, *given))
        finally:
            seen.let_go()
            # They lead to each other, so Python would not free the request before it looks for such circles
            scope.pop("vittas", None)
        # Not after an exception, because the server writes about it next, and that belongs to the request
        attach(outer)

    return __call__


def _measure_answer(original: Any) -> Any:
    def get_response(self: BaseHandler, request: HttpRequest) -> Any:
        seen = _seen()
        if seen is None:
            return original(self, request)
        if not seen.take(request):
            with _Within(None):
                return original(self, request)
        response = original(self, request)
        seen.answer(response)
        return response

    return get_response


def _measure_answer_async(original: Any) -> Any:
    async def get_response_async(self: BaseHandler, request: HttpRequest) -> Any:
        seen = _seen()
        if seen is None:
            return await original(self, request)
        if not seen.take(request):
            with _Within(None):
                return await original(self, request)
        response = await original(self, request)
        seen.answer(response)
        return response

    return get_response_async


@safely
def _report(error: Exception, response: HttpResponseBase) -> None:
    seen, step = _seen(), current_step()
    if seen is None or step is None or step.entry is None:
        return
    if isinstance(error, Resolver404):
        seen.has_no_route = True
        # The text of this one lists all routes of the app, which takes longer than the rest of the request
        error = Resolver404()
    step.report(step.failure_of(error))
    step.entry.answer(error, response.status_code)


def _measure_exceptions(original: Any) -> Any:
    """Django makes an answer from every exception, so none of them comes out of the app."""

    def response_for_exception(request: HttpRequest, exc: Exception) -> Any:
        response = original(request, exc)
        _report(exc, response)
        return response

    return response_for_exception


def measure_requests() -> None:
    patch(WSGIHandler, "__call__", _measure_wsgi)
    patch(ASGIHandler, "__call__", _measure_asgi)
    patch(BaseHandler, "get_response", _measure_answer)
    patch(BaseHandler, "get_response_async", _measure_answer_async)
    patch(exception, "response_for_exception", _measure_exceptions)
