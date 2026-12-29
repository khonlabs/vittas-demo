"""Puts steps around middleware, without changing the order or what it is given."""

import functools
import inspect
import weakref
from collections.abc import Callable
from typing import Any

from asgiref.sync import AsyncToSync, SyncToAsync, iscoroutinefunction
from django.core.handlers import base
from django.http import HttpRequest

from vittas._core.files import is_app_module
from vittas._core.functions import measured, patch
from vittas._core.passage import Halves, Passage, behind, halves_of
from vittas._core.runtime import layer_named
from vittas._core.safely import safely
from vittas._core.step import StepOptions

Respond = Callable[[HttpRequest], Any]

# What a middleware can have beside the part that every request goes through
_HOOKS = {"process_view", "process_exception", "process_template_response"}
# What a middleware gets to call the part behind it
_ways_on: weakref.WeakSet[Respond] = weakref.WeakSet()


def _is_way_on(function: Any) -> bool:
    # Django may have adapted it to `async`
    return isinstance(function, AsyncToSync | SyncToAsync) or function in _ways_on


def _name_of_function(middleware: Any) -> tuple[str, str]:
    """Some put `@functools.wraps(get_response)` on what they make, and then it has the name of the one behind it."""
    layer = middleware
    while (inner := getattr(layer, "__wrapped__", None)) is not None:
        if _is_way_on(inner) and inspect.isfunction(layer):
            return layer.__code__.co_qualname, layer.__globals__["__name__"]
        layer = inner
    return middleware.__qualname__, middleware.__module__


@safely
def _describe(middleware: Any) -> StepOptions | None:
    """Middleware of libraries runs in every request and seldom matters, so it is only sent when it does."""
    # One that has nothing to do can give back what it got
    if _is_way_on(middleware):
        return None
    while isinstance(middleware, functools.partial):
        middleware = middleware.func
    if inspect.isroutine(middleware):
        name, module = _name_of_function(middleware)
    else:
        name, module = type(middleware).__qualname__, type(middleware).__module__
    # A function makes the middleware as another function, and only the outer one has a name that says something
    name = name.partition(".<locals>")[0]
    return StepOptions(
        name,
        layer_named(name, "middleware"),
        "MIDDLEWARE",
        {"fw.module": module} if module != "__main__" else {},
        is_lazy=not is_app_module(module),
    )


def _go_on(respond: Respond) -> Respond:
    if iscoroutinefunction(respond):

        async def go_on_async(request: HttpRequest) -> Any:
            with behind():
                return await respond(request)

        return functools.wraps(respond)(go_on_async)

    def go_on(request: HttpRequest) -> Any:
        with behind():
            return respond(request)

    return functools.wraps(respond)(go_on)


def _around(middleware: Respond, halves: Halves) -> Respond:
    if iscoroutinefunction(middleware):

        async def run_async(request: HttpRequest) -> Any:
            with Passage(halves):
                return await middleware(request)

        return functools.wraps(middleware)(run_async)

    def run(request: HttpRequest) -> Any:
        with Passage(halves):
            return middleware(request)

    return functools.wraps(middleware)(run)


def _measure_chain(original: Any) -> Any:
    """Django calls this for each middleware, and for the part behind all of them. It turns exceptions into answers,
    so a middleware sees what the one behind it answered."""

    def convert_exception_to_response(get_response: Respond) -> Respond:
        is_last = isinstance(getattr(get_response, "__self__", None), base.BaseHandler)
        options = None if is_last else _describe(get_response)
        if options is not None:
            get_response = _around(get_response, halves_of(options))
        way_on = _go_on(original(get_response))
        _ways_on.add(way_on)
        return way_on

    return convert_exception_to_response


@safely
def _measured_hook(method: Any) -> Any:
    if method.__name__ not in _HOOKS:
        return method
    about = _describe(method.__self__)
    if about is None:
        return method
    # Each request has them, so they only matter when they answered it
    has_answered = None if method.__name__ == "process_template_response" else lambda answer: answer is not None
    made = measured(
        method,
        about.named(f"{about.name}.{method.__name__}").lazy(),
        is_async=iscoroutinefunction(method),
        is_notable=has_answered,
    )
    # Django reads the class of the middleware from here
    made.__self__ = method.__self__
    return made


def _measure_hooks(original: Any) -> Any:
    def adapt_method_mode(self: Any, is_async: bool, method: Any, *args: Any, **kwargs: Any) -> Any:
        # Not only a method, because other libraries that measure put functions in place of it
        if getattr(method, "__self__", None) is not None:
            method = _measured_hook(method) or method
        return original(self, is_async, method, *args, **kwargs)

    return adapt_method_mode


def measure_middleware() -> None:
    patch(base, "convert_exception_to_response", _measure_chain)
    patch(base.BaseHandler, "adapt_method_mode", _measure_hooks)
