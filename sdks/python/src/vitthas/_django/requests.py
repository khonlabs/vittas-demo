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
from opentelemetry.context import Context, attach, create_key, get_current

from vitthas._core.asgi import Exchange, Receive, Scope, Send
from vitthas._core.functions import patch
from vitthas._core.request import HTTPRequest, Incoming, size_in, split_host, start_request
from vitthas._core.safely import safely
from vitthas._core.step import StepOptions, current_step, measure_turns
from vitthas._send.process import loop_delay

from .route import route_of

_SEEN = create_key("vitthas-django")
_STREAM = StepOptions("write response", "request", "StreamingHttpResponse", is_lazy=True)
# Says that an answer has no more parts
_END = object()

_watch_loop = safely(loop_delay.watch)


class _Seen:
    """What Django makes of a request and its answer. The server only gets bytes."""

    def __init__(self) -> None:
        self.request: HttpRequest | None = None
        self.response: HttpResponseBase | None = None
        # How much of a streamed answer went out so far
        self._sent = 0

    def context(self) -> Context:
        return Context({**get_current(), _SEEN: self})

    def route(self) -> str | None:
        return None if self.request is None else route_of(self.request)

    @safely
    def answer(self, response: HttpResponseBase) -> None:
        self.response = response
        # The server reads a file by itself
        if isinstance(response, StreamingHttpResponse) and not getattr(response, "file_to_stream", None):
            parts, context = response._iterator, get_current()
            response._iterator = (
                self._follow_async(response, parts, context)
                if response.is_async
                else self._follow(response, parts, context)
            )

    def size(self) -> int | None:
        if self.response is None:
            return None
        if not self.response.streaming:
            return len(self.response.content)
        if getattr(self.response, "file_to_stream", None):
            return size_in(self.response.get("Content-Length"))
        return self._sent

    def _follow(self, response: StreamingHttpResponse, parts: Iterator[Any], context: Context) -> Iterator[bytes]:
        """The app makes the parts while the server sends them, which is after Django is done with the request."""
        turns = measure_turns(_STREAM)
        while True:
            outer = get_current()
            attach(context)
            try:
                with turns:
                    part = next(parts, _END)
            except Exception as error:
                turns.end(error)
                _break_off(context, error)
                raise
            finally:
                attach(outer)
            if part is _END:
                break
            sent = response.make_bytes(part)
            self._sent += len(sent)
            yield sent
        turns.end()

    async def _follow_async(
        self, response: StreamingHttpResponse, parts: AsyncIterator[Any], context: Context
    ) -> AsyncIterator[bytes]:
        turns = measure_turns(_STREAM)
        while True:
            outer = get_current()
            attach(context)
            try:
                with turns:
                    part = await anext(parts, _END)
            except Exception as error:
                turns.end(error)
                _break_off(context, error)
                raise
            finally:
                attach(outer)
            if part is _END:
                break
            sent = response.make_bytes(part)
            self._sent += len(sent)
            yield sent
        turns.end()


def _seen() -> _Seen | None:
    return get_current().get(_SEEN)  # type: ignore[return-value]


@safely
def _break_off(context: Context, error: Exception) -> None:
    """The answer has started with a good status, and the caller gets half of it."""
    step = current_step(context)
    if step is not None and step.entry is not None:
        step.entry.hidden = step.failure_of(error)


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


@safely
def _end_when_sent(request: HTTPRequest, seen: _Seen) -> None:
    """A server closes the answer when it has sent all of it, or when the caller has left."""
    response = seen.response
    if response is None:
        request.end(500, seen.route())
        return

    @safely
    def end() -> None:
        request.end(response.status_code, seen.route(), seen.size())

    # Django lets go of everything that belongs to a request in the same way
    response._resource_closers.append(end)


@safely
def _fail(request: HTTPRequest, seen: _Seen, error: BaseException) -> None:
    request.step.report(request.step.failure_of(error))
    # A server answers with 500 for an app that raises an exception
    request.end(500, seen.route())


def _measure_wsgi(original: Any) -> Any:
    def __call__(self: WSGIHandler, environ: Any, start_response: Any) -> Any:  # noqa: N807
        # The files that `runserver` serves say nothing about the app
        if isinstance(self, StaticFilesHandlerMixin):
            return original(self, environ, start_response)
        seen, outer = _Seen(), get_current()
        attach(seen.context())
        try:
            request = _begin(environ)
            if request is None:
                return original(self, environ, start_response)
            try:
                answer = original(self, environ, start_response)
            except BaseException as error:
                _fail(request, seen, error)
                raise
            _end_when_sent(request, seen)
            return answer
        finally:
            # The next request comes in the same thread
            attach(outer)

    return __call__


def _measure_asgi(original: Any) -> Any:
    async def __call__(self: ASGIHandler, scope: Scope, receive: Receive, send: Send) -> None:  # noqa: N807
        # An app around this one can measure its requests as well
        if scope["type"] != "http" or "vitthas" in scope or isinstance(self, StaticFilesHandlerMixin):
            await original(self, scope, receive, send)
            return
        _watch_loop()
        seen, outer = _Seen(), get_current()
        attach(seen.context())
        scope["vitthas"] = exchange = Exchange(scope, receive, send, lambda _: seen.route())
        await exchange.run(lambda *given: original(self, *given))
        # Not after an exception, because the server writes about it next, and that belongs to the request
        attach(outer)

    return __call__


def _measure_answer(original: Any) -> Any:
    def get_response(self: BaseHandler, request: HttpRequest) -> Any:
        seen = _seen()
        if seen is None:
            return original(self, request)
        seen.request = request
        response = original(self, request)
        seen.answer(response)
        return response

    return get_response


def _measure_answer_async(original: Any) -> Any:
    async def get_response_async(self: BaseHandler, request: HttpRequest) -> Any:
        seen = _seen()
        if seen is None:
            return await original(self, request)
        seen.request = request
        response = await original(self, request)
        seen.answer(response)
        return response

    return get_response_async


@safely
def _report(error: Exception, status: int) -> None:
    step = current_step()
    if step is not None and step.entry is not None:
        step.report(step.failure_of(error))
        step.entry.answer(error, status)


def _measure_exceptions(original: Any) -> Any:
    """Django makes an answer from every exception, so none of them comes out of the app."""

    def response_for_exception(request: HttpRequest, exc: Exception) -> Any:
        response = original(request, exc)
        _report(exc, response.status_code)
        return response

    return response_for_exception


def measure_requests() -> None:
    patch(WSGIHandler, "__call__", _measure_wsgi)
    patch(ASGIHandler, "__call__", _measure_asgi)
    patch(BaseHandler, "get_response", _measure_answer)
    patch(BaseHandler, "get_response_async", _measure_answer_async)
    patch(exception, "response_for_exception", _measure_exceptions)
