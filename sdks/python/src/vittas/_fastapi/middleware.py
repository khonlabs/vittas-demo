"""Puts steps around middleware, without changing the order or what they are given."""

from collections.abc import Callable
from typing import Any

from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from vittas._core.asgi import App, Exchange, Message, Receive, Scope, Send
from vittas._core.files import is_app_module
from vittas._core.functions import module_of, name_of
from vittas._core.passage import Halves, Passage, behind, halves_of
from vittas._core.runtime import layer_named
from vittas._core.safely import report_mistake, safely
from vittas._core.stand_in import StandIn
from vittas._core.step import StepOptions

from .requests import Requests

CallNext = Callable[[Request], Any]


@safely
def _describe(kind: object, function: object) -> Halves:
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


class _Part(StandIn):
    """Goes around one part of the app. Looks like that part, because some middleware reads what is behind it, and
    others follow `app` from one part to the next to see which there are."""

    __wrapped__: App

    def __init__(self, app: App) -> None:
        super().__init__(app)

    @property
    def app(self) -> App:
        return self.__wrapped__


class _Behind(_Part):
    """What a middleware calls next."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        with behind():
            await self.__wrapped__(scope, receive, send)


class _Around(_Part):
    def __init__(self, middleware: App, halves: Halves) -> None:
        super().__init__(middleware)
        self._halves = halves

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self.__wrapped__(scope, receive, send)
            return
        with Passage(self._halves):
            await self.__wrapped__(scope, receive, send)


class _Innermost(_Part):
    """Sees what the app did before any middleware changes it."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        exchange = scope.get("vittas")
        if not isinstance(exchange, Exchange):
            await self.__wrapped__(scope, receive, send)
            return
        # A middleware can go on with a copy that has another path, and that is the one that the route is in
        exchange.scope = scope
        is_whole = False

        async def tell(message: Message) -> None:
            nonlocal is_whole
            is_whole = message["type"] == "http.response.body" and not message.get("more_body", False)
            await send(message)

        try:
            await self.__wrapped__(scope, receive, tell)
        except BaseException as error:
            # Some middleware ends the answer properly even if the app stopped in the middle, and then nobody can tell.
            # A background task runs in here as well, after the answer.
            if not is_whole:
                exchange.break_off(error)
            raise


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


class _Factory:
    """Stands where the class of the middleware was, and is called when the app is put together."""

    def __init__(self, kind: Any) -> None:
        self._kind = kind

    def __call__(self, *args: Any, **kwargs: Any) -> App:
        kind = self._kind
        halves = _describe(kind, kwargs.get("dispatch"))
        if halves is None:
            return kind(*args, **kwargs)  # type: ignore[no-any-return]
        if isinstance(kind, type) and issubclass(kind, BaseHTTPMiddleware):
            middleware = kind(*args, **kwargs)
            _measure_dispatch(middleware, halves)
            return middleware
        if args:
            app, *others = args
            return _Around(kind(_Behind(app), *others, **kwargs), halves)
        # Older versions of Starlette give the rest of the app by its name
        return _Around(kind(**{**kwargs, "app": _Behind(kwargs["app"])}), halves)


@safely
def _measured(declared: list[Middleware]) -> list[Middleware]:
    # The types say that a middleware is a class, although any function that makes one will do
    kinds: Any = [_Factory(each.cls) for each in declared]
    innermost: Any = _Innermost
    return [
        *(Middleware(kind, *each.args, **each.kwargs) for kind, each in zip(kinds, declared, strict=True)),
        Middleware(innermost),
    ]


def measure_middleware(kind: type[Starlette]) -> None:
    """An app puts its middleware together when the first request comes, so that is when the steps are added."""
    original = kind.build_middleware_stack

    def build_middleware_stack(self: Starlette) -> App:
        declared = self.user_middleware
        self.user_middleware = _measured(declared) or declared
        try:
            return Requests(original(self))
        except Exception as error:
            problem = error
        finally:
            self.user_middleware = declared
        # If the mistake is in the app, it happens here again, as it does with every request
        stack = original(self)
        report_mistake(problem)
        return Requests(stack)

    kind.build_middleware_stack = build_middleware_stack  # type: ignore[method-assign]
