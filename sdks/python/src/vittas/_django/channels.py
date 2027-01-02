"""Consumers of Channels. Each message of a WebSocket is a job next to the request that opened it, and everything that
one receives over HTTP is a part of the request."""

import functools
from contextvars import ContextVar
from typing import Any

from channels.consumer import AsyncConsumer, SyncConsumer, get_handler_name
from channels.exceptions import StopConsumer
from channels.routing import URLRouter

from vittas._core.asgi import Exchange, Message, Receive, Scope, Send
from vittas._core.functions import patch
from vittas._core.job import job
from vittas._core.safely import safely
from vittas._core.step import Step, current_step, measure

from .options import options_of
from .route import readable

_REQUESTS = {"http", "websocket"}
# Most apps do nothing when someone comes or leaves
_LAZY = {"websocket.connect", "websocket.disconnect"}
# Those that the request went through so far. One can lead to another, and none of them says which route it chose.
_routers: ContextVar[tuple[URLRouter, ...]] = ContextVar("vittas-routers", default=())


def _measure_router(original: Any) -> Any:
    async def __call__(self: URLRouter, scope: Scope, receive: Receive, send: Send) -> Any:  # noqa: N807
        if scope.get("type") not in _REQUESTS:
            return await original(self, scope, receive, send)
        outer = _routers.set((*_routers.get(), self))
        try:
            return await original(self, scope, receive, send)
        finally:
            _routers.reset(outer)

    return __call__


@safely
def _route_through(routers: tuple[URLRouter, ...], scope: Scope) -> str | None:
    if not routers:
        return None
    root = scope.get("root_path", "")
    rest, route = scope["path"][len(root) :], ""
    for router in routers:
        # The same as the router does
        rest = rest.lstrip("/")
        for each in router.routes:
            if match := each.pattern.match(rest):
                rest, route = match[0], route + str(each.pattern)
                break
    return f"{root.rstrip('/')}{readable(route)}"


@safely
def _excuse(error: BaseException) -> None:
    step = current_step()
    if step is not None and step.entry is not None:
        step.entry.event_of(error).is_expected = True


@safely
def _is_excused(step: Step | None, error: BaseException) -> bool:
    return step is not None and step.entry is not None and step.entry.event_of(error).is_expected


def _noticing_who_left(send: Send) -> Send:
    async def send_on(message: Message) -> None:
        try:
            await send(message)
        except OSError as error:
            # How a server says that the caller is gone, which is no mistake of the app
            _excuse(error)
            raise

    return send_on


def _measure_call(original: Any) -> Any:
    async def __call__(self: AsyncConsumer, scope: Scope, receive: Receive, send: Send) -> None:  # noqa: N807
        # An app around this one can measure its requests as well
        if scope.get("type") not in _REQUESTS or "vittas" in scope:
            await original(self, scope, receive, send)
            return
        if scope["type"] == "websocket":
            send = _noticing_who_left(send)
        exchange = Exchange(scope, receive, send, functools.partial(_route_through, _routers.get()))
        await exchange.run(functools.partial(original, self))

    return __call__


@safely
def _work_on(consumer: AsyncConsumer, message: Any) -> job | measure:
    kind = type(consumer)
    name = f"{kind.__qualname__}.{get_handler_name(message)}"
    if consumer.scope.get("type") == "http":
        # A long body comes in many messages, and most of them only wait for the last one
        return measure(options_of(name, "handler", "consumer", kind, is_lazy=True))
    # What goes wrong here also ends the connection, and is still one error
    request = current_step()
    around = None if request is None else request.entry
    return job(options_of(name, "job", "consumer", kind, is_lazy=message["type"] in _LAZY), around=around)


def _measure_dispatch(kind: type[AsyncConsumer]) -> None:
    # For consumers without `async`, this is an object that runs the function in a thread
    original = vars(kind)["dispatch"]

    async def dispatch(self: AsyncConsumer, message: Any) -> None:
        end: Exception | None = None
        with _work_on(self, message) or measure(None) as step:
            try:
                await original.__get__(self, type(self))(message)
            except StopConsumer as stop:
                # How a consumer says that it is done
                end = stop
            except Exception as error:
                if not _is_excused(step, error):
                    raise
                end = error
        if end is not None:
            try:
                raise end
            finally:
                # It leads to this function, so they would hold on to each other
                del end

    kind.dispatch = functools.update_wrapper(dispatch, getattr(original, "func", original))


def measure_channels() -> None:
    patch(URLRouter, "__call__", _measure_router)
    patch(AsyncConsumer, "__call__", _measure_call)
    _measure_dispatch(AsyncConsumer)
    _measure_dispatch(SyncConsumer)
