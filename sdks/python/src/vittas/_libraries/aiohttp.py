"""Requests of the client in aiohttp."""

from typing import Any

from aiohttp import ClientResponse, ClientSession
from multidict import CIMultiDict

from vittas._core.functions import patch
from vittas._core.safely import safely
from vittas._core.step import StepOptions, measure_turns

from .outgoing import answered, describe, headers_to_add

_STEP = "_vittas_step"


@safely
def _describe(session: ClientSession, method: str, url: Any) -> StepOptions | None:
    return describe(method.upper(), str(session._build_url(url)), "aiohttp")


@safely
def _with_trace(session: ClientSession, headers: Any) -> Any:
    changed = CIMultiDict(headers or ())
    # The session can have some for all of its requests
    changed.update(headers_to_add([*changed, *session.headers]) or {})
    return changed


@safely
def _follow(response: ClientResponse, around: measure_turns) -> None:
    """The answer has arrived when its body was read, or when the app lets go of it."""
    setattr(response, _STEP, around)
    response.content.on_eof(around.end)


def _around(original: Any) -> Any:
    async def _request(self: ClientSession, method: str, url: Any, *, headers: Any = None, **options: Any) -> Any:
        around = measure_turns(_describe(self, method, url))
        try:
            with around as step:
                changed = headers if step is None else _with_trace(self, headers) or headers
                response = await original(self, method, url, headers=changed, **options)
                answered(step, response.status)
        except BaseException as error:
            around.end(error)
            raise
        if step is not None:
            _follow(response, around)
        return response

    return _request


def _end(original: Any) -> Any:
    def let_go(self: ClientResponse) -> Any:
        around = getattr(self, _STEP, None)
        if around is not None:
            # The connection can break in the middle of the body
            around.end(self.content.exception())
        return original(self)

    return let_go


def measure_library() -> None:
    patch(ClientSession, "_request", _around)
    for name in ("release", "close"):
        patch(ClientResponse, name, _end)
