"""Requests of the client in aiohttp."""

from typing import Any

from aiohttp import ClientResponse, ClientSession
from multidict import CIMultiDict

from vitthas._core.functions import patch
from vitthas._core.safely import safely
from vitthas._core.step import measure_turns

from .outgoing import answered, describe, headers_to_add

_STEP = "_vitthas_step"


@safely
def _with_trace(headers: Any) -> Any:
    changed = CIMultiDict(headers or ())
    changed.update(headers_to_add(changed) or {})
    return changed


@safely
def _follow(response: ClientResponse, around: measure_turns) -> None:
    """The answer has arrived when its body was read, or when the app lets go of it."""
    setattr(response, _STEP, around)
    response.content.on_eof(around.end)


def _around(original: Any) -> Any:
    async def _request(self: ClientSession, method: str, url: Any, *, headers: Any = None, **options: Any) -> Any:
        around = measure_turns(describe(method, str(self._build_url(url)), "aiohttp"))
        try:
            with around as step:
                changed = headers if step is None else _with_trace(headers)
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
            around.end()
        return original(self)

    return let_go


def measure_library() -> None:
    patch(ClientSession, "_request", _around)
    for name in ("release", "close"):
        patch(ClientResponse, name, _end)
