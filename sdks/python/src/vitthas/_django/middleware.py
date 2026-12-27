"""Puts steps around middleware, without changing the order or what it is given."""

import functools
import inspect
from collections.abc import Callable
from typing import Any

from asgiref.sync import iscoroutinefunction
from django.core.handlers import base
from django.http import HttpRequest

from vitthas._core.files import is_app_module
from vitthas._core.functions import measured, module_of, patch
from vitthas._core.passage import Halves, Passage, behind, halves_of
from vitthas._core.runtime import layer_named
from vitthas._core.safely import safely
from vitthas._core.step import StepOptions

Respond = Callable[[HttpRequest], Any]

# What a middleware can have beside the part that every request goes through
_HOOKS = {"process_view", "process_exception", "process_template_response"}


@safely
def _describe(middleware: Any) -> StepOptions:
    """Middleware of libraries runs in every request and seldom matters, so it is only sent when it does."""
    is_function = inspect.isroutine(middleware)
    source = middleware if is_function else type(middleware)
    # A function makes the middleware as another function, and only the outer one has a name that says something
    name = source.__qualname__.partition(".<locals>")[0]
    module = source.__module__
    return StepOptions(
        name,
        layer_named(name, "middleware"),
        "MIDDLEWARE",
        module_of(source),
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
        return _go_on(original(get_response))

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
        if inspect.ismethod(method):
            method = _measured_hook(method) or method
        return original(self, is_async, method, *args, **kwargs)

    return adapt_method_mode


def measure_middleware() -> None:
    patch(base, "convert_exception_to_response", _measure_chain)
    patch(base.BaseHandler, "adapt_method_mode", _measure_hooks)
