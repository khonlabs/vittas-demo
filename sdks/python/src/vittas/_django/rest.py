"""How Django REST Framework answers a request."""

import inspect
import weakref
from collections.abc import Callable, Iterator, Mapping
from typing import Any

from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import ValidationError
from rest_framework.fields import DictField, ListField
from rest_framework.permissions import BasePermission
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.serializers import BaseSerializer, ListSerializer, Serializer
from rest_framework.throttling import BaseThrottle
from rest_framework.views import APIView

from vittas._core.files import is_app_module
from vittas._core.functions import is_measured_function, measured, module_of, name_of, patch
from vittas._core.invalid import remember_fields
from vittas._core.safely import safely
from vittas._core.step import Step, StepOptions, current_step, measure

from .options import options_of

_BODY = StepOptions("parse body", "pipe", "request.data", is_lazy=True)


def _all_of(kind: type[Any]) -> Iterator[type[Any]]:
    yield kind
    for each in kind.__subclasses__():
        yield from _all_of(each)


def _measure_guard(owner: type, name: str, native: str) -> None:
    function = vars(owner).get(name)
    # What the class has in place of a method, such as a `staticmethod`, gets other arguments
    if not inspect.isfunction(function) or is_measured_function(function):
        return
    # The ones that come with the framework only matter when they reject a request
    is_lazy = not is_app_module(owner.__module__)

    def describe(guard: Any, *_: Any, **__: Any) -> StepOptions | None:
        kind = type(guard)
        options = options_of(kind.__qualname__, "guard", native, kind, is_lazy=is_lazy)
        around = current_step()
        # It asks the class that it is made from
        is_inside = around is not None and around.options.layer == "guard" and around.options.name == options.name
        return None if is_inside else options

    has_refused = None if name == "authenticate" else lambda passed: not passed
    setattr(owner, name, measured(function, describe, is_notable=has_refused))


_known_views: weakref.WeakSet[type] = weakref.WeakSet()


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


def _handler(kind: type, method: str, action: str) -> StepOptions:
    # A function with `@api_view` becomes a class with the name of the function
    if kind.__qualname__ == "WrappedAPIView":
        return options_of(kind.__name__, "handler", "@api_view", kind)
    native = "view set" if action else "API view"
    return options_of(f"{kind.__qualname__}.{action or method}", "handler", native, kind)


@safely
def _measure_handler(view: APIView, request: Request) -> None:
    """Every request has a view of its own, so the function in it can be another one."""
    method = (request.method or "").lower()
    handler = getattr(view, method, None) if method in view.http_method_names else None
    if handler is not None:
        action = (getattr(view, "action_map", None) or {}).get(method, "")
        setattr(view, method, measured(handler, _handler(type(view), method, action)))


def _prepare(original: Any) -> Any:
    """The first thing that every view does with a request, also those of `adrf`."""

    def initial(self: APIView, request: Request, *args: Any, **kwargs: Any) -> Any:
        _measure_guards(self)
        _measure_handler(self, request)
        return original(self, request, *args, **kwargs)

    return initial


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
    def describe(serializer: BaseSerializer, *_: Any, **__: Any) -> StepOptions:
        is_list = isinstance(serializer, ListSerializer)
        kind = type(serializer.child if is_list else serializer)
        name = f"list[{kind.__qualname__}]" if is_list else kind.__qualname__
        return options_of(f"{name} ({place})", "pipe", "serializer", kind, is_lazy=True)

    return describe


def _in_field(field: Any, details: Any) -> Any:
    """What is wrong with a field. The caller chose the keys of a dictionary, so they become positions."""
    if isinstance(details, list) and isinstance(field, ListSerializer):
        return [_in_field(field.child, inside) for inside in details]
    if not isinstance(details, Mapping):
        return details
    if isinstance(field, DictField):
        return {position: _in_field(field.child, inside) for position, inside in enumerate(details.values())}
    if isinstance(field, ListField):
        return {position: _in_field(field.child, inside) for position, inside in details.items()}
    if isinstance(field, Serializer):
        return {name: _in_field(field.fields.get(name), inside) for name, inside in details.items()}
    return details


@safely
def _remember_input(serializer: BaseSerializer, error: ValidationError) -> None:
    remember_fields(error, _in_field(serializer, serializer._errors))


@safely
def _report_input(serializer: BaseSerializer, step: Step) -> None:
    """The view answers by itself, or does something else with it."""
    error = ValidationError(serializer._errors)
    _remember_input(serializer, error)
    step.report(step.failure_of(error, is_answer=True))


def _measure_validation(original: Any) -> Any:
    describe = safely(_serializer("body"))

    def is_valid(self: BaseSerializer, *args: Any, **kwargs: Any) -> Any:
        with measure(describe(self)) as step:
            try:
                is_good = original(self, *args, **kwargs)
            except ValidationError as error:
                _remember_input(self, error)
                raise
            if not is_good and step is not None:
                _report_input(self, step)
            return is_good

    return is_valid


def measure_rest() -> None:
    patch(APIView, "initial", _prepare)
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
    renderer = type(getattr(response, "accepted_renderer", None))
    return options_of("write response", "request", renderer.__qualname__, None, is_lazy=True)
