"""How Django Ninja answers a request."""

import inspect
import weakref
from typing import Any

from ninja.main import NinjaAPI
from ninja.operation import AsyncOperation, Operation

from vittas._core.files import is_app_module
from vittas._core.functions import measured, module_of, name_of, name_of_type, patch
from vittas._core.safely import safely
from vittas._core.step import StepOptions, current_step

_WRITE = StepOptions("write response", "request", "NinjaAPI.create_response()", is_lazy=True)
_INPUT = {"body", "form", "file"}
_prepared: weakref.WeakSet[Operation] = weakref.WeakSet()
_inputs: weakref.WeakKeyDictionary[Operation, StepOptions] = weakref.WeakKeyDictionary()


@safely
def _measure_handler(operation: Operation) -> None:
    if operation not in _prepared:
        _prepared.add(operation)
        view = operation.view_func
        operation.view_func = measured(view, StepOptions(name_of(view), "handler", "operation", module_of(view)))


def _prepare(original: Any) -> Any:
    """The first thing that an operation does."""

    def _run_checks(self: Operation, request: Any) -> Any:
        _measure_handler(self)
        return original(self, request)

    return _run_checks


def _input(operation: Operation, *_: Any) -> StepOptions | None:
    found = _inputs.get(operation)
    if found is None:
        params = operation.signature.params
        if not params:
            return None
        names = [name_of_type(each.annotation) for each in params if each.source._param_source() in _INPUT]
        found = StepOptions(
            f"{', '.join(names)} (body)" if names else "check parameters", "pipe", "Schema", is_lazy=True
        )
        _inputs[operation] = found
    return found


def _guards(callbacks: Any, native: str) -> StepOptions:
    names = [name_of(each) if inspect.isroutine(each) else type(each).__qualname__ for each in callbacks]
    has_own = any(is_app_module(getattr(each, "__module__", "")) for each in callbacks)
    return StepOptions(", ".join(names), "guard", native, is_lazy=not has_own)


def _authentication(operation: Operation, *_: Any) -> StepOptions:
    return _guards(operation.auth_callbacks, "auth")


def _throttles(operation: Operation, *_: Any) -> StepOptions:
    return _guards(operation.throttle_objects, "throttle")


@safely
def _report(error: Exception, answer: Any) -> None:
    step = current_step()
    if step is None or step.entry is None:
        return
    # A handler that forgot its answer gives nothing, and Django raises an exception about that
    if answer is not None:
        step.entry.answer(error, answer.status_code)
    # The functions around the checks make an answer by themselves instead of raising the exception
    if step.options.layer == "guard":
        step.report(step.failure_of(error))


def _measure_exceptions(original: Any) -> Any:
    def on_exception(self: NinjaAPI, request: Any, exc: Any) -> Any:
        answer = original(self, request, exc)
        _report(exc, answer)
        return answer

    return on_exception


def _measure_error_handlers(original: Any) -> Any:
    def _lookup_exception_handler(self: NinjaAPI, exc: Any) -> Any:
        handler = original(self, exc)
        return _measured_error_handler(handler) or handler

    return _lookup_exception_handler


@safely
def _measured_error_handler(handler: Any) -> Any:
    if not is_app_module(getattr(handler, "__module__", "")):
        return None
    options = StepOptions(name_of(handler), "middleware", "@api.exception_handler", module_of(handler))
    return measured(handler, options)


def measure_ninja() -> None:
    for kind in (Operation, AsyncOperation):
        steps = {
            "_run_checks": _prepare,
            "_run_authentication": lambda original: measured(
                original, _authentication, is_notable=lambda answer: answer is not None
            ),
            "_check_throttles": lambda original: measured(
                original, _throttles, is_notable=lambda answer: answer is not None
            ),
            "_get_values": lambda original: measured(original, _input),
            "_result_to_response": lambda original: measured(original, _WRITE),
        }
        for name, make in steps.items():
            # The class for `async` has some of its own, and the others from the first one
            if name in vars(kind):
                patch(kind, name, make)
    patch(NinjaAPI, "on_exception", _measure_exceptions)
    patch(NinjaAPI, "_lookup_exception_handler", _measure_error_handlers)
