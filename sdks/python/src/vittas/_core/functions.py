"""Puts steps around functions and classes of the app."""

import contextlib
import functools
import inspect
import re
from collections.abc import Callable
from typing import Any, TypeVar

from opentelemetry.util.types import AttributeValue

from .files import is_of_app
from .safely import safely
from .step import Step, StepOptions, measure

F = TypeVar("F", bound=Callable[..., Any])
C = TypeVar("C", bound=type)
# Gets the same arguments as the function, for a step that depends on them. No options means no step.
Describe = Callable[..., StepOptions | None]

# On functions that are measured already, so the same work does not show up twice
_MEASURED = "__vittas_measured__"


def is_measured_function(function: object) -> bool:
    # A decorator of the app copies everything that is on a function, so the mark says which one it is for.
    # With the function itself in it, Python could not free a function before it looks for such circles.
    return getattr(function, _MEASURED, None) == id(getattr(function, "__func__", function))


def wrap(function: F, around: Callable[..., Any]) -> F:
    """Makes `around` look like the function, for people as well as for libraries that read its parameters."""
    functools.update_wrapper(around, function)
    setattr(around, _MEASURED, id(around))
    return around  # type: ignore[return-value]


def name_of(function: object) -> str:
    """What the app calls a function, a class, or an object that can be called like one."""
    while isinstance(function, functools.partial):
        function = function.func
    name = getattr(function, "__qualname__", None) or type(function).__qualname__
    # The function that it was made in says nothing, such as the one that puts the app together
    return str(name).rpartition("<locals>.")[2]


def name_of_type(annotation: Any) -> str:
    """Such as `Order` or `list[Order]`, without the modules."""
    is_plain = isinstance(annotation, type) and not hasattr(annotation, "__args__")
    return annotation.__qualname__ if is_plain else re.sub(r"\b(?:\w+\.)+(?=\w)", "", repr(annotation))


@safely
def patch(owner: object, name: str, make: Callable[[Any], Any]) -> None:
    """Puts something around a function of a library. A version that works in another way without this function
    loses these steps, and nothing else."""
    original = getattr(owner, name, None)
    if original is not None:
        setattr(owner, name, functools.update_wrapper(make(original), original))


def is_generator(function: object) -> bool:
    return inspect.isgeneratorfunction(function) or inspect.isasyncgenfunction(function)


def measured(
    function: F,
    options: StepOptions | Describe,
    *,
    is_async: bool | None = None,
    is_notable: Callable[[Any], bool] | None = None,
) -> F:
    """Makes a step of every call. A generator stays as it is, because it does its work while someone else reads it.

    `is_async` is for a framework that has its own way to find out. `is_notable` gets what the function returned, and
    says whether a lazy step is worth sending because of it, such as the `False` of a function that checks
    permissions."""
    if is_measured_function(function) or is_generator(function):
        return function

    describe: Describe = safely(options) if callable(options) else lambda *_, **__: options

    def look_at(result: Any, step: Step | None) -> None:
        if step is not None and is_notable is not None and is_notable(result):
            step.keep()

    if inspect.iscoroutinefunction(function) if is_async is None else is_async:

        async def run_async(*args: Any, **kwargs: Any) -> Any:
            with measure(describe(*args, **kwargs)) as step:
                result = await function(*args, **kwargs)
                look_at(result, step)
                return result

        return wrap(function, run_async)

    def run(*args: Any, **kwargs: Any) -> Any:
        with measure(describe(*args, **kwargs)) as step:
            result = function(*args, **kwargs)
            look_at(result, step)
            return result

    return wrap(function, run)


def module_of(owner: object) -> dict[str, AttributeValue]:
    """The module that the code is in, which is what groups code in Python."""
    module = getattr(owner, "__module__", None)
    return {"fw.module": module} if isinstance(module, str) and module != "__main__" else {}


def service_function(function: Callable[..., Any], name: str | None = None) -> StepOptions:
    return StepOptions(
        name or name_of(function),
        "provider",
        "service function",
        module_of(function),
        is_lazy=True,
    )


def measure_class(kind: C, is_wanted: Callable[[type, str], bool | None] = lambda *_: True) -> C:
    """Measures every public method of a class of the app. Each class only changes the methods that it defines,
    because a copy of an inherited one could come before the one that Python would choose."""
    for name in list(vars(kind)):
        if name.startswith("_") or not is_wanted(kind, name):
            continue
        value = vars(kind)[name]
        # Not a decorator of the app that is built on one of these
        is_bound = type(value) in {staticmethod, classmethod}
        function = value.__func__ if is_bound else value
        if not inspect.isfunction(function) or not is_of_app(function.__code__):
            continue
        options = StepOptions(f"{kind.__name__}.{name}", "provider", "service method", module_of(kind), is_lazy=True)
        replaced: Any = measured(function, options)
        if replaced is not function:
            if is_bound:
                replaced = type(value)(replaced)
                # What decorators of the app have put on it
                vars(replaced).update({**vars(value), **vars(replaced)})
            # A class of the app can refuse to be changed
            with contextlib.suppress(Exception):
                setattr(kind, name, replaced)
    return kind
