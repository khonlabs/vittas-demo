"""The views of the app, and what decides whether someone may see them."""

import inspect
from typing import Any

from asgiref.sync import iscoroutinefunction
from django.core.handlers.base import BaseHandler
from django.http import HttpRequest
from django.urls.resolvers import URLResolver

from vitthas._core.files import is_app_module
from vitthas._core.functions import measured, module_of, name_of, patch
from vitthas._core.imports import when_imported
from vitthas._core.runtime import layer_named
from vitthas._core.safely import safely
from vitthas._core.step import StepOptions

# By the view and the method. The views live as long as the app.
_known: dict[tuple[int, str], tuple[Any, StepOptions | None]] = {}


def _has_own_steps(view: Any) -> bool:
    """Django REST Framework and Django Ninja have views of their own around the code of the app."""
    module = getattr(view, "__module__", None) or ""
    return hasattr(view, "cls") or module.startswith("ninja.")


def _handler(view: Any, method: str) -> StepOptions | None:
    if _has_own_steps(view):
        return None
    kind = getattr(view, "view_class", None)
    if kind is None:
        return StepOptions(name_of(view), "handler", "view", module_of(view))
    # The caller can make up a method, and a class without `head` answers with `get`
    name = "get" if method == "head" and not hasattr(kind, "head") else method
    name = f"{kind.__qualname__}.{name}" if name in kind.http_method_names else kind.__qualname__
    return StepOptions(name, "handler", "class-based view", module_of(kind))


def _measured_view(view: Any, run: Any) -> Any:
    def describe(request: HttpRequest, *_: Any, **__: Any) -> StepOptions | None:
        key = id(view), (request.method or "").lower()
        found = _known.get(key)
        if found is None or found[0] is not view:
            found = view, _handler(view, key[1])
            # Anything can be a method
            if len(_known) < 10_000:
                _known[key] = found
        return found[1]

    return measured(run, describe, is_async=iscoroutinefunction(run))


def _measure_views(original: Any) -> Any:
    """Django calls this right before the view. What it gives back also opens and ends the transaction."""

    def make_view_atomic(self: BaseHandler, view: Any) -> Any:
        run = original(self, view)
        return safely(_measured_view)(view, run) or run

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


@safely
def _check(test: Any) -> StepOptions:
    # `login_required` and `permission_required` bring a function without a name of its own
    is_named = inspect.isfunction(test) and is_app_module(test.__module__)
    name = name_of(test) if is_named else test.__qualname__.partition(".<locals>")[0]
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
