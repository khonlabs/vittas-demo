"""The parts of a request that FastAPI runs after the middleware."""

import functools
import importlib.util
import inspect
import time
from collections.abc import Callable
from typing import Any

import anyio.to_thread
import fastapi.routing
import starlette.requests
import starlette.responses
from fastapi.dependencies import utils
from fastapi.exceptions import RequestValidationError
from fastapi.security.base import SecurityBase
from starlette.applications import Starlette
from starlette.background import BackgroundTask, BackgroundTasks
from starlette.exceptions import WebSocketException
from starlette.requests import ClientDisconnect
from starlette.websockets import WebSocket, WebSocketDisconnect

from vittas._core.asgi import App
from vittas._core.context import get_current
from vittas._core.files import is_app_module
from vittas._core.functions import measured, module_of, name_of, name_of_type, patch
from vittas._core.known import Known
from vittas._core.runtime import layer_named
from vittas._core.safely import safely
from vittas._core.stand_in import StandIn
from vittas._core.step import Step, StepOptions, current_step, is_notable, measure, start_step

from .callables import measured_dependency, measured_stream
from .fields import declared_path
from .services import measure_service

_THREAD = StepOptions("wait for a thread", "request", "thread pool", is_lazy=True)
_PARAMETERS = StepOptions("check parameters", "pipe", "Pydantic model")
_WRITE = StepOptions("write response", "request", "JSONResponse", is_lazy=True)
_ENCODE = StepOptions("write response", "request", "jsonable_encoder", is_lazy=True)
_VIEW = StepOptions("render view", "request", "Jinja2Templates", is_lazy=True)
_BACKGROUND = StepOptions("background tasks", "provider", "BackgroundTasks", is_lazy=True)
# A caller who leaves before all of the body arrived is no mistake of the app
_LEFT = (ClientDisconnect,)
_BODY = StepOptions("parse body", "pipe", "request.body()", is_lazy=True, expected=_LEFT)
_JSON = StepOptions("parse body", "pipe", "request.json()", is_lazy=True, expected=_LEFT)
_FORM = StepOptions("parse body", "pipe", "request.form()", is_lazy=True, expected=_LEFT)


def _dependency(call: Any) -> StepOptions:
    source = inspect.unwrap(call)
    name = name_of(call)
    layer = "guard" if isinstance(source, SecurityBase) else layer_named(name, "provider")
    # A dependency that gives a session or the settings is only worth sending when it did something
    return StepOptions(
        name,
        layer,
        "Security dependency" if layer == "guard" else "Depends()",
        module_of(call),
        is_lazy=layer == "provider",
    )


def _handler(call: Any) -> StepOptions:
    return StepOptions(name_of(call), "handler", "path operation", module_of(call), expected=_LEFT)


class _SocketEndpoint(StandIn):
    """Runs for as long as the connection is open, so it is no step. Each message is a job."""

    async def __call__(self, /, *args: Any, **kwargs: Any) -> Any:
        try:
            return await self.__wrapped__(*args, **kwargs)
        except WebSocketDisconnect:
            raise
        except Exception as error:
            # The app can have a handler for it, and then it does not come out of the app
            _report(error)
            raise


@safely
def _report(error: Exception) -> None:
    step = current_step()
    if step is not None:
        step.report(step.failure_of(error, is_answer=isinstance(error, WebSocketException)))


_dependencies = Known(lambda call: measured_dependency(call, _dependency(call), measure_service))


@safely
def _prepare_dependencies(dependant: Any) -> None:
    """FastAPI describes each function once, when the app starts. The stand-ins go into that description."""
    for inside in dependant.dependencies:
        if inside.call is not None and not isinstance(inside.call, StandIn):
            inside.call = _dependencies.of(inside.call)


@safely
def _prepare_endpoint(dependant: Any, request: Any) -> None:
    call = dependant.call
    if request is None or call is None or isinstance(call, StandIn):
        return
    is_socket = isinstance(request, WebSocket)
    dependant.call = _SocketEndpoint(call) if is_socket else measured_stream(call, _handler(call))


@safely
def _report_parameters(errors: list[Any]) -> None:
    """FastAPI collects what is wrong with the path, the query, the headers and the cookies, and goes on."""
    wrong = [each for each in errors if each["loc"][:1] != ("body",)]
    if wrong and (step := start_step(_PARAMETERS, get_current())) is not None:
        step.end(RequestValidationError(wrong))


def _measure_dependencies() -> None:
    def each(original: Any) -> Any:
        async def solve_dependencies(*, dependant: Any, **given: Any) -> Any:
            _prepare_dependencies(dependant)
            return await original(dependant=dependant, **given)

        return solve_dependencies

    # The function calls itself for the dependencies of a dependency
    patch(utils, "solve_dependencies", each)
    inner = utils.solve_dependencies

    def all_of_request(_: Any) -> Any:
        async def solve_dependencies(*, dependant: Any, request: Any, **given: Any) -> Any:
            _prepare_endpoint(dependant, request)
            solved = await inner(dependant=dependant, request=request, **given)
            if solved.errors:
                _report_parameters(solved.errors)
            return solved

        return solve_dependencies

    patch(fastapi.routing, "solve_dependencies", all_of_request)


def _model(place: str) -> Known[StepOptions]:
    """What checks these fields. FastAPI makes the list of them once for each route."""

    def describe(fields: Any) -> StepOptions:
        types = (field.field_info.annotation for field in (fields if isinstance(fields, list) else [fields]))
        return StepOptions(f"{', '.join(map(name_of_type, types))} ({place})", "pipe", "Pydantic model", is_lazy=True)

    return Known(describe)


@safely
def _report_body(step: Step, errors: list[Any], fields: list[Any], *, is_named: bool) -> None:
    named = [{**each, "loc": declared_path(fields, each["loc"], is_named=is_named)} for each in errors]
    step.report(step.failure_of(RequestValidationError(named)))


def _measure_validation() -> None:
    read = safely(_model("body").of)
    written = safely(_model("response").of)

    def body(original: Any) -> Any:
        async def request_body_to_args(*, body_fields: list[Any], **given: Any) -> Any:
            with measure(read(body_fields)) as step:
                values, errors = await original(body_fields=body_fields, **given)
                if errors and step is not None:
                    _report_body(step, errors, body_fields, is_named=given.get("embed_body_fields", True))
                return values, errors

        return request_body_to_args

    def answer(original: Any) -> Any:
        async def serialize_response(*, field: Any = None, **given: Any) -> Any:
            with measure(_ENCODE if field is None else written(field)):
                return await original(field=field, **given)

        return serialize_response

    patch(utils, "request_body_to_args", body)
    patch(fastapi.routing, "serialize_response", answer)


def _measure_endpoints() -> None:
    options_of = safely(Known(_handler).of)

    def endpoint(original: Any) -> Any:
        async def run_endpoint_function(*, dependant: Any, **given: Any) -> Any:
            with measure(options_of(dependant.call)):
                return await original(dependant=dependant, **given)

        return run_endpoint_function

    patch(fastapi.routing, "run_endpoint_function", endpoint)


def _measure_with(options: StepOptions) -> Callable[[Any], Any]:
    return lambda original: measured(original, options)


@safely
def _background(task: BackgroundTask) -> StepOptions:
    return StepOptions(name_of(task.func), "provider", "background task", module_of(task.func))


def _measure_background(original: Any) -> Any:
    async def __call__(self: BackgroundTask) -> None:  # noqa: N807
        with measure(_background(self)):
            await original(self)

    return __call__


def _measure_all_background(original: Any) -> Any:
    """They run one after the other. The step around them keeps the later ones in the request, however long the first
    ones take."""

    async def __call__(self: BackgroundTasks) -> None:  # noqa: N807
        with measure(_BACKGROUND if len(self.tasks) > 1 else None):
            await original(self)

    return __call__


def _measure_threads(original: Any) -> Any:
    """Functions without `async` run in threads. There are only 40, so a slow one lets all others wait."""

    async def run_sync(function: Any, *args: Any, **kwargs: Any) -> Any:
        context = get_current()
        if current_step(context) is None:
            return await original(function, *args, **kwargs)
        asked_at = time.time_ns()

        @functools.wraps(function)
        def run(*given: Any) -> Any:
            if is_notable(time.time_ns() - asked_at) and (step := start_step(_THREAD, context, asked_at)):
                step.end()
            return function(*given)

        return await original(run, *args, **kwargs)

    return run_sync


def measure_error_handlers(kind: type[Starlette]) -> None:
    original = kind.build_middleware_stack

    def build_middleware_stack(self: Starlette) -> App:
        declared = self.exception_handlers
        self.exception_handlers = {error: _measured_handler(handler) for error, handler in declared.items()}
        try:
            return original(self)
        finally:
            self.exception_handlers = declared

    kind.build_middleware_stack = build_middleware_stack  # type: ignore[method-assign]


def _measured_handler(handler: Any) -> Any:
    return _around_handler(handler) or handler


@safely
def _around_handler(handler: Any) -> Any:
    if not inspect.isroutine(handler) or not is_app_module(handler.__module__):
        return None
    return measured(handler, StepOptions(name_of(handler), "middleware", "@app.exception_handler", module_of(handler)))


def measure_steps() -> None:
    _measure_dependencies()
    _measure_validation()
    _measure_endpoints()
    for name, options in (("body", _BODY), ("json", _JSON), ("_get_form", _FORM)):
        patch(starlette.requests.Request, name, _measure_with(options))
    patch(starlette.responses.JSONResponse, "render", _measure_with(_WRITE))
    if importlib.util.find_spec("jinja2"):
        from starlette.templating import Jinja2Templates

        patch(Jinja2Templates, "TemplateResponse", _measure_with(_VIEW))
    patch(BackgroundTask, "__call__", _measure_background)
    # Newer versions of FastAPI run them without the function of Starlette
    for kind in (BackgroundTasks, fastapi.BackgroundTasks):
        if "__call__" in vars(kind):
            patch(kind, "__call__", _measure_all_background)
    patch(anyio.to_thread, "run_sync", _measure_threads)
    patch(fastapi.routing, "_extract_endpoint_context", _see_through)


def _see_through(original: Any) -> Any:
    """The text of some exceptions says where the endpoint is."""
    return lambda call: original(call.__wrapped__ if isinstance(call, StandIn) else call)
