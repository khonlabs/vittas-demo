"""The views of the app, and what decides whether someone may see them."""

import inspect
from typing import Any

from asgiref.sync import iscoroutinefunction
from django.core.handlers.base import BaseHandler
from django.http import HttpRequest
from django.urls.resolvers import URLResolver

from vittas._core.files import is_app_module
from vittas._core.functions import measured, module_of, name_of, patch
from vittas._core.imports import when_imported
from vittas._core.runtime import layer_named
from vittas._core.safely import safely
from vittas._core.step import StepOptions, measure

from .options import options_of


def _has_own_steps(view: Any) -> bool:
    """Django REST Framework and Django Ninja have views of their own around the code of the app."""
    module = getattr(view, "__module__", None) or ""
    return hasattr(view, "cls") or module.startswith("ninja.")


@safely
def _handler(view: Any, method: str) -> StepOptions | None:
    if _has_own_steps(view):
        return None
    kind = getattr(view, "view_class", None)
    if kind is None:
        return options_of(name_of(view), "handler", "view", view)
    # The caller can make up a method, and a class without `head` answers with `get`
    name = "get" if method == "head" and not hasattr(kind, "head") else method
    name = f"{kind.__qualname__}.{name}" if name in kind.http_method_names else kind.__qualname__
    return options_of(name, "handler", "class-based view", kind)


def _measured_view(view: Any, run: Any) -> Any:
    """Django makes one for every request and only calls it, so it does not have to look like the view."""
    if iscoroutinefunction(run):

        async def answer_async(request: HttpRequest, *args: Any, **kwargs: Any) -> Any:
            with measure(_handler(view, (request.method or "").lower())):
                return await run(request, *args, **kwargs)

        return answer_async

    def answer(request: HttpRequest, *args: Any, **kwargs: Any) -> Any:
        with measure(_handler(view, (request.method or "").lower())):
            return run(request, *args, **kwargs)

    return answer


def _measure_views(original: Any) -> Any:
    """Django calls this right before the view. What it gives back also opens and ends the transaction."""

    def make_view_atomic(self: BaseHandler, view: Any) -> Any:
        return _measured_view(view, original(self, view))

    return make_view_atomic


def _measure_error_pages(original: Any) -> Any:
    def resolve_error_handler(self: URLResolver, view_type: int) -> Any:
        page = original(self, view_type)
        return _measured_page(page, view_type) or page

    return resolve_error_handler


@safely
def _measured_page(page: Any, status: int) -> Any:
    if not is_app_module(page.__module__):
        return None
    return measured(page, StepOptions(name_of(page), "middleware", f"handler{status}", module_of(page)))


def _outermost(test: Any) -> str:
    return str(getattr(test, "__qualname__", name_of(test))).partition(".<locals>")[0]


@safely
def _check(test: Any) -> StepOptions:
    # `login_required` and `permission_required` bring a function without a name of its own
    is_named = inspect.isfunction(test) and is_app_module(test.__module__)
    name = name_of(test) if is_named else _outermost(test)
    return StepOptions(name, layer_named(name, "guard"), "@user_passes_test", module_of(test), is_lazy=not is_named)


def _measure_decorators() -> None:
    from django.contrib.auth import decorators

    def around(original: Any) -> Any:
        def user_passes_test(test_func: Any, *args: Any, **kwargs: Any) -> Any:
            options = _check(test_func)
            if options is not None:
                is_async = iscoroutinefunction(test_func)
                test_func = measured(test_func, options, is_async=is_async, is_notable=lambda passed: not passed)
            return original(test_func, *args, **kwargs)

        return user_passes_test

    patch(decorators, "user_passes_test", around)


def _measure_mixins() -> None:
    from django.contrib.auth.mixins import AccessMixin

    def refusal(view: AccessMixin) -> StepOptions:
        return StepOptions(type(view).__qualname__, "guard", "AccessMixin", module_of(type(view)))

    # Only runs when the user may not see the page
    patch(AccessMixin, "handle_no_permission", lambda original: measured(original, refusal))


def measure_views() -> None:
    patch(BaseHandler, "make_view_atomic", _measure_views)
    patch(URLResolver, "resolve_error_handler", _measure_error_pages)
    when_imported("django.contrib.auth.decorators", _measure_decorators)
    when_imported("django.contrib.auth.mixins", _measure_mixins)
