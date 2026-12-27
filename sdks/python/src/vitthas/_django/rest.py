"""How Django REST Framework answers a request."""

import functools
from collections.abc import Callable, Iterator
from typing import Any

from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import BasePermission
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.serializers import BaseSerializer, ListSerializer
from rest_framework.throttling import BaseThrottle
from rest_framework.views import APIView

from vitthas._core.files import is_app_module
from vitthas._core.functions import is_measured_function, measured, module_of, name_of, patch
from vitthas._core.safely import safely
from vitthas._core.step import StepOptions, current_step, measure

_BODY = StepOptions("parse body", "pipe", "request.data", is_lazy=True)


def _all_of(kind: type[Any]) -> Iterator[type[Any]]:
    yield kind
    for each in kind.__subclasses__():
        yield from _all_of(each)


@functools.lru_cache(maxsize=1024)
def _guard(kind: type, native: str, *, is_lazy: bool) -> StepOptions:
    return StepOptions(kind.__qualname__, "guard", native, module_of(kind), is_lazy=is_lazy)


def _measure_guard(owner: type, name: str, native: str) -> None:
    function = vars(owner).get(name)
    if function is None or is_measured_function(function):
        return
    # The ones that come with the framework only matter when they reject a request
    is_lazy = not is_app_module(owner.__module__)

    def describe(guard: Any, *_: Any, **__: Any) -> StepOptions | None:
        options = _guard(type(guard), native, is_lazy=is_lazy)  # type: ignore[arg-type]
        around = current_step()
        # It asks the class that it is made from
        is_inside = around is not None and around.options.layer == "guard" and around.options.name == options.name
        return None if is_inside else options

    has_refused = None if name == "authenticate" else lambda passed: not passed
    setattr(owner, name, measured(function, describe, is_notable=has_refused))


_known_views: set[type] = set()


@safely
def _measure_guards(view: APIView) -> None:
    """Classes that check permissions come with the module of the view, so there are no new ones for a known view."""
    if type(view) in _known_views:
        return
    _known_views.add(type(view))
    for kind in _all_of(BaseAuthentication):
        _measure_guard(kind, "authenticate", "authentication class")
    for kind in _all_of(BasePermission):
        _measure_guard(kind, "has_permission", "permission class")
        _measure_guard(kind, "has_object_permission", "permission class")
    for kind in _all_of(BaseThrottle):
        _measure_guard(kind, "allow_request", "throttle class")


@functools.lru_cache(maxsize=4096)
def _handler(kind: type, method: str, action: str) -> StepOptions:
    # A function with `@api_view` becomes a class with the name of the function
    if kind.__qualname__ == "WrappedAPIView":
        return StepOptions(kind.__name__, "handler", "@api_view", module_of(kind))
    native = "view set" if action else "API view"
    return StepOptions(f"{kind.__qualname__}.{action or method}", "handler", native, module_of(kind))


@safely
def _measure_handler(view: APIView, request: Request) -> None:
    """Every request has a view of its own, so the function in it can be another one."""
    method = (request.method or "").lower()
    handler = getattr(view, method, None) if method in view.http_method_names else None
    if handler is not None:
        action = (getattr(view, "action_map", None) or {}).get(method, "")
        setattr(view, method, measured(handler, _handler(type(view), method, action)))  # type: ignore[arg-type]


def _prepare(original: Any) -> Any:
    def initialize_request(self: APIView, request: Any, *args: Any, **kwargs: Any) -> Any:
        _measure_guards(self)
        made = original(self, request, *args, **kwargs)
        _measure_handler(self, made)
        return made

    return initialize_request


@safely
def _remember(error: Exception, answer: Response) -> None:
    step = current_step()
    if step is not None and step.entry is not None:
        step.entry.answer(error, answer.status_code)


def _measure_exceptions(original: Any) -> Any:
    def handle_exception(self: APIView, exc: Exception) -> Any:
        answer = original(self, exc)
        _remember(exc, answer)
        return answer

    return handle_exception


def _measure_error_handler(original: Any) -> Any:
    def get_exception_handler(self: APIView) -> Any:
        handler = original(self)
        return _measured_error_handler(handler) or handler

    return get_exception_handler


@safely
def _measured_error_handler(handler: Any) -> Any:
    if not is_app_module(handler.__module__):
        return None
    return measured(handler, StepOptions(name_of(handler), "middleware", "EXCEPTION_HANDLER", module_of(handler)))


def _serializer(place: str) -> Callable[..., StepOptions]:
    @functools.lru_cache(maxsize=1024)
    def options_of(kind: type, *, is_list: bool) -> StepOptions:
        name = f"list[{kind.__qualname__}]" if is_list else kind.__qualname__
        return StepOptions(f"{name} ({place})", "pipe", "serializer", module_of(kind), is_lazy=True)

    def describe(serializer: BaseSerializer, *_: Any, **__: Any) -> StepOptions:
        is_list = isinstance(serializer, ListSerializer)
        return options_of(type(serializer.child if is_list else serializer), is_list=is_list)  # type: ignore[arg-type]

    return describe


def _measure_validation(original: Any) -> Any:
    describe = safely(_serializer("body"))

    def is_valid(self: BaseSerializer, **options: Any) -> bool:
        with measure(describe(self)) as step:
            is_good = original(self, **options)
            if not is_good and step is not None:
                # The view answers by itself, or does something else with it
                step.report(step.failure_of(ValidationError(self.errors), is_answer=True))
            return bool(is_good)

    return is_valid


def measure_rest() -> None:
    patch(APIView, "initialize_request", _prepare)
    patch(APIView, "handle_exception", _measure_exceptions)
    patch(APIView, "get_exception_handler", _measure_error_handler)
    patch(Request, "_parse", lambda original: measured(original, _BODY))
    for kind in (BaseSerializer, ListSerializer):
        patch(kind, "is_valid", _measure_validation)
    # Reads what the view gave, which is where a query for each row hides
    data = BaseSerializer.data
    BaseSerializer.data = property(measured(data.fget, _serializer("response")))
    content = Response.rendered_content
    Response.rendered_content = property(measured(content.fget, _render))


def _render(response: Any) -> StepOptions:
    renderer = getattr(response, "accepted_renderer", None)
    return StepOptions("write response", "request", type(renderer).__qualname__, is_lazy=True)
