"""Requests of httpx, which most clients for APIs are built on."""

from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx

from vittas._core.functions import patch
from vittas._core.safely import safely
from vittas._core.step import measure_turns

from .outgoing import answered, describe, headers_to_add


class _Answer(httpx.SyncByteStream):
    """The answer has arrived when its body was read, not when it started."""

    def __init__(self, stream: Any, step: measure_turns) -> None:
        self._stream = stream
        self._step = step

    def __iter__(self) -> Iterator[bytes]:
        try:
            yield from self._stream
        except BaseException as error:
            self._step.end(error)
            raise

    def close(self) -> None:
        try:
            self._stream.close()
        finally:
            self._step.end()


class _AsyncAnswer(httpx.AsyncByteStream):
    def __init__(self, stream: Any, step: measure_turns) -> None:
        self._stream = stream
        self._step = step

    async def __aiter__(self) -> AsyncIterator[bytes]:
        try:
            async for part in self._stream:
                yield part
        except BaseException as error:
            self._step.end(error)
            raise

    async def aclose(self) -> None:
        try:
            await self._stream.aclose()
        finally:
            self._step.end()


def _start(request: httpx.Request) -> measure_turns:
    return measure_turns(describe(request.method, str(request.url), "httpx"))


@safely
def _with_trace(request: httpx.Request) -> httpx.Request:
    """A copy, because the app can look at its request again, or send it to another service."""
    added = headers_to_add(request.headers)
    if not added:
        return request
    sent = object.__new__(type(request))
    vars(sent).update(vars(request))
    raw = [(name.encode(), value.encode()) for name, value in added.items()]
    sent.headers = httpx.Headers([*request.headers.raw, *raw])
    return sent


def _around(original: Any) -> Any:
    def handle_request(self: Any, request: httpx.Request) -> httpx.Response:
        around = _start(request)
        try:
            with around as step:
                response: httpx.Response = original(self, _with_trace(request) or request)
                answered(step, response.status_code)
        except BaseException as error:
            around.end(error)
            raise
        if step is not None:
            response.stream = _Answer(response.stream, around)
        return response

    return handle_request


def _around_async(original: Any) -> Any:
    async def handle_async_request(self: Any, request: httpx.Request) -> httpx.Response:
        around = _start(request)
        try:
            with around as step:
                response: httpx.Response = await original(self, _with_trace(request) or request)
                answered(step, response.status_code)
        except BaseException as error:
            around.end(error)
            raise
        if step is not None:
            response.stream = _AsyncAnswer(response.stream, around)
        return response

    return handle_async_request


def measure_library() -> None:
    patch(httpx.HTTPTransport, "handle_request", _around)
    patch(httpx.AsyncHTTPTransport, "handle_async_request", _around_async)
