"""The functions of the app that Flask calls: views, hooks and error handlers.

Flask asks `ensure_sync` for each of them right before it calls it. So the lists that the app put them in stay as they
are, and what runs is still the function itself."""

import functools
import sys
from collections.abc import Callable
from typing import Any

import flask
from flask.app import Flask

from vittas._core.files import is_app_module
from vittas._core.functions import name_of, patch
from vittas._core.layer import Layer
from vittas._core.runtime import layer_named
from vittas._core.safely import safely
from vittas._core.step import StepOptions, current_step, measure

from .requests import note

Function = Callable[..., Any]


@functools.lru_cache(maxsize=4096)
def _options(name: str, module: str, native: str, fallback: Layer | None) -> StepOptions:
    """Only keeps names. An app can make functions while it runs, such as with `after_this_request`, and has to be able
    to let go of them again."""
    layer = "handler" if native in _VIEWS else layer_named(name, fallback or "middleware")
    # Extensions have hooks that run in every request and seldom matter. Whatever runs after the view seldom does.
    is_lazy = layer != "handler" and (fallback is None or not is_app_module(module))
    return StepOptions(name, layer, native, {"fw.module": module} if module != "__main__" else {}, is_lazy=is_lazy)


_VIEWS = {"view function", "class-based view"}


def _view(view: Any) -> StepOptions:
    kind = getattr(view, "view_class", None)
    module = str(getattr(view, "__module__", ""))
    if not isinstance(kind, type):
        name = name_of(view)
        # Such as the one that serves static files
        return _options(str(flask.request.endpoint) if name == "<lambda>" else name, module, "view function", None)
    method = flask.request.method.lower()
    # A class without `head` answers with `get`
    method = "get" if method == "head" and not hasattr(kind, "head") else method
    name = f"{name_of(kind)}.{method}" if hasattr(kind, method) else name_of(kind)
    return _options(name, kind.__module__, "class-based view", None)


def _hook(native: str, fallback: Layer | None = None) -> Callable[[Any], StepOptions]:
    return lambda function: _options(name_of(function), str(getattr(function, "__module__", "")), native, fallback)


_AFTER = _hook("after_request hook")
_TEARDOWN = _hook("teardown hook")
_ERROR = _hook("@app.errorhandler", "middleware")
# The method of the app that is about to call the function
_CALLERS: dict[str, Callable[[Any], StepOptions]] = {
    "preprocess_request": _hook("before_request hook", "middleware"),
    "dispatch_request": _view,
    "process_response": _AFTER,
    "do_teardown_request": _TEARDOWN,
    "do_teardown_appcontext": _TEARDOWN,
    "handle_http_exception": _ERROR,
    "handle_user_exception": _ERROR,
    "handle_exception": _ERROR,
}


@safely
def _describe(app: Flask, function: Function, frame: Any) -> StepOptions | None:
    if frame.f_code.co_name == "ensure_sync":
        # The app has its own, which goes on to the one of Flask
        frame = frame.f_back
    describe = _CALLERS.get(frame.f_code.co_name)
    # Views that are classes have methods with the same names
    if describe is None or current_step() is None or frame.f_locals.get("self") is not app:
        return None
    return describe(function)


def _measured(run: Function, options: StepOptions) -> Function:
    is_before = options.native == "before_request hook"

    def call(*args: Any, **kwargs: Any) -> Any:
        with measure(options) as step:
            try:
                answer = run(*args, **kwargs)
            except Exception as error:
                note(error)
                raise
            if is_before and answer is not None and step is not None:
                # Who answered instead of the view is worth knowing, however fast it was
                step.keep()
            return answer

    return call


def _measure_functions(original: Any) -> Any:
    def ensure_sync(self: Flask, func: Function) -> Function:
        run: Function = original(self, func)
        options = _describe(self, func, sys._getframe(1))
        return run if options is None else _measured(run, options)

    return ensure_sync


def measure_functions() -> None:
    patch(Flask, "ensure_sync", _measure_functions)
