"""Puts steps around middleware, without changing the order or what they are given."""

from collections.abc import Callable
from typing import Any

from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from vitthas._core.asgi import App, Exchange, Message, Receive, Scope, Send
from vitthas._core.files import is_app_module
from vitthas._core.functions import module_of, name_of
from vitthas._core.passage import Halves, Passage, behind, halves_of
from vitthas._core.runtime import layer_named
from vitthas._core.safely import safely
from vitthas._core.step import StepOptions

from .requests import Requests

CallNext = Callable[[Request], Any]


@safely
def _describe(kind: type, function: object) -> Halves:
    """Middleware of libraries runs in every request and seldom matters, so it is only sent when it does."""
    is_function = function is not None
    source = function if is_function else kind
    name = name_of(source)
    return halves_of(
        StepOptions(
            name,
            layer_named(name, "middleware"),
            '@app.middleware("http")' if is_function else "ASGI middleware",
            module_of(source),
            is_lazy=not is_app_module(getattr(source, "__module__", "")),
        )
    )


class _Behind:
    """What a middleware calls next. It looks like the app itself, because some middleware reads its attributes."""

    def __init__(self, app: App) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        with behind():
            await self._app(scope, receive, send)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._app, name)


class _Around:
    def __init__(self, middleware: App, halves: Halves) -> None:
        self._app = middleware
        self._halves = halves

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self._app(scope, receive, send)
            return
        with Passage(self._halves):
            await self._app(scope, receive, send)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._app, name)


@safely
def _measure_dispatch(middleware: BaseHTTPMiddleware, halves: Halves) -> None:
    """The rest of the app runs in a task of its own here, so the step goes around the function and not the class."""
    dispatch = middleware.dispatch_func

    async def run(request: Request, call_next: CallNext) -> Response:
        async def go_on(request: Request) -> Response:
            with behind():
                return await call_next(request)  # type: ignore[no-any-return]

        with Passage(halves):
            return await dispatch(request, go_on)

    middleware.dispatch_func = run


def _make(app: App, kind: Any, args: Any, kwargs: Any) -> App:
    """Stands where the class of the middleware was, and is called when the app is put together."""
    halves = _describe(kind, kwargs.get("dispatch"))
    if halves is None:
        return kind(app, *args, **kwargs)  # type: ignore[no-any-return]
    if isinstance(kind, type) and issubclass(kind, BaseHTTPMiddleware):
        middleware = kind(app, *args, **kwargs)
        _measure_dispatch(middleware, halves)
        return middleware
    return _Around(kind(_Behind(app), *args, **kwargs), halves)


def _watch_answer(app: App) -> App:
    """Some middleware ends the answer properly even if the app stopped in the middle, and then nobody can tell."""

    async def run(scope: Scope, receive: Receive, send: Send) -> None:
        is_whole = False

        async def tell(message: Message) -> None:
            nonlocal is_whole
            is_whole = message["type"] == "http.response.body" and not message.get("more_body", False)
            await send(message)

        try:
            await app(scope, receive, tell)
        except BaseException as error:
            exchange = scope.get("vitthas")
            # A background task runs in here as well, after the answer
            if isinstance(exchange, Exchange) and not is_whole:
                exchange.break_off(error)
            raise

    return run


def measure_middleware(kind: type[Starlette]) -> None:
    """An app puts its middleware together when the first request comes, so that is when the steps are added."""
    original = kind.build_middleware_stack

    def build_middleware_stack(self: Starlette) -> App:
        declared = self.user_middleware
        measured = [Middleware(_make, kind=each.cls, args=each.args, kwargs=each.kwargs) for each in declared]
        self.user_middleware = [*measured, Middleware(_watch_answer)]
        try:
            return Requests(original(self))
        finally:
            self.user_middleware = declared

    kind.build_middleware_stack = build_middleware_stack  # type: ignore[method-assign]
