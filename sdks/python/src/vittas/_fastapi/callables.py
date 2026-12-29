"""Stand-ins for the functions that FastAPI calls.

FastAPI looks at a function to decide how to run it: on the event loop, in a thread, or as a generator that goes on
after the request. It also uses it as a key, for `dependency_overrides` and to call each dependency once. So a stand-in
is of the same sort as the function, and equal to it."""

from collections.abc import AsyncGenerator, Callable, Generator
from typing import Any

from fastapi.dependencies import utils
from fastapi.dependencies.models import Dependant

from vittas._core.causes import is_same
from vittas._core.functions import is_generator as is_generator_function
from vittas._core.functions import is_measured_function
from vittas._core.stand_in import StandIn
from vittas._core.step import StepOptions, measure, measure_turns

Call = Callable[..., Any]
# Gets what a dependency gave to the app
Given = Callable[[Any], None]


def _asks(name: str) -> Callable[[Call], bool]:
    """How this version of FastAPI finds out what a function is, which has moved twice since 0.115."""
    for each in (f"_{name}", name):
        if hasattr(utils, each):
            return getattr(utils, each)  # type: ignore[no-any-return]
    return lambda call: bool(getattr(Dependant(call=call), name))


is_async = _asks("is_coroutine_callable")
is_async_generator = _asks("is_async_gen_callable")
is_generator = _asks("is_gen_callable")
_ASKS = (is_async, is_async_generator, is_generator)
# Says that an endpoint has no more parts
_END = object()


class _Measured(StandIn):
    def __init__(self, call: Call, options: StepOptions, given: Given | None = None) -> None:
        super().__init__(call)
        self._options = options
        self._after = options.named(f"{options.name} after yield").lazy()
        self._given = given


class _Function(_Measured):
    def __call__(self, /, *args: Any, **kwargs: Any) -> Any:
        with measure(self._options):
            value = self.__wrapped__(*args, **kwargs)
            if self._given is not None:
                self._given(value)
            return value


class _AsyncFunction(_Measured):
    async def __call__(self, /, *args: Any, **kwargs: Any) -> Any:
        with measure(self._options):
            value = await self.__wrapped__(*args, **kwargs)
            if self._given is not None:
                self._given(value)
            return value


class _Generator(_Measured):
    """Two steps, because the request runs between them. The second one often says how a transaction ended."""

    def __call__(self, /, *args: Any, **kwargs: Any) -> Generator[Any, Any, Any]:
        generator = self.__wrapped__(*args, **kwargs)
        with measure(self._options):
            try:
                value = next(generator)
            except StopIteration as end:
                return end.value
            if self._given is not None:
                self._given(value)
        after = self._after
        while True:
            thrown: BaseException | None = None
            answer = None
            try:
                answer = yield value
            except GeneratorExit:
                with measure(after):
                    generator.close()
                raise
            except BaseException as error:
                thrown = error
            with measure(after):
                try:
                    value = generator.send(answer) if thrown is None else generator.throw(thrown)
                    continue
                except StopIteration as end:
                    return end.value
                except BaseException as error:
                    # It only let go what went wrong in the request, which belongs to another step
                    if thrown is None or not is_same(error, thrown):
                        raise
                    passing = error
            try:
                raise passing
            finally:
                # An exception leads to the functions that it passed through, so this one must not lead to it
                passing = thrown = None  # type: ignore[assignment]


class _AsyncGenerator(_Measured):
    """The same for `async def`."""

    async def __call__(self, /, *args: Any, **kwargs: Any) -> AsyncGenerator[Any, Any]:
        generator = self.__wrapped__(*args, **kwargs)
        with measure(self._options):
            try:
                value = await anext(generator)
            except StopAsyncIteration:
                return
            if self._given is not None:
                self._given(value)
        after = self._after
        while True:
            thrown: BaseException | None = None
            answer = None
            try:
                answer = yield value
            except GeneratorExit:
                if not generator.ag_running:
                    with measure(after):
                        await generator.aclose()
                raise
            except BaseException as error:
                thrown = error
            with measure(after):
                try:
                    value = await (generator.asend(answer) if thrown is None else generator.athrow(thrown))
                    continue
                except StopAsyncIteration:
                    return
                except BaseException as error:
                    if thrown is None or not is_same(error, thrown):
                        raise
                    passing = error
            try:
                raise passing
            finally:
                # An exception leads to the functions that it passed through, so this one must not lead to it
                passing = thrown = None  # type: ignore[assignment]


class _Stream(_Measured):
    """An endpoint that yields its answer in parts. It is one step, from the first part to the last."""

    def __call__(self, /, *args: Any, **kwargs: Any) -> Generator[Any, None, None]:
        turns = measure_turns(self._options)
        with turns:
            parts = self.__wrapped__(*args, **kwargs)
        try:
            while True:
                with turns:
                    part = next(parts, _END)
                if part is _END:
                    break
                yield part
        except GeneratorExit:
            # The caller left. The app may still have something to put away.
            with turns:
                parts.close()
            turns.end()
            raise
        except BaseException as error:
            turns.end(error)
            raise
        turns.end()


class _AsyncStream(_Measured):
    async def __call__(self, /, *args: Any, **kwargs: Any) -> AsyncGenerator[Any, None]:
        turns = measure_turns(self._options)
        with turns:
            parts = self.__wrapped__(*args, **kwargs)
        try:
            while True:
                with turns:
                    part = await anext(parts, _END)
                if part is _END:
                    break
                yield part
        except GeneratorExit:
            # When it is not waiting for us, Python can only end it later
            if not parts.ag_running:
                with turns:
                    await parts.aclose()
            turns.end()
            raise
        except BaseException as error:
            turns.end(error)
            raise
        turns.end()


def _is_as_before(call: Call, made: Call) -> bool:
    """A stand-in that FastAPI takes for something else would run in another way than the function."""
    return all(asks(call) == asks(made) for asks in _ASKS)


def measured_dependency(call: Call, options: StepOptions, given: Given) -> Call:
    if is_measured_function(call) or isinstance(call, StandIn):
        return call
    kind: type[_Measured] = _Function
    if is_async(call):
        kind = _AsyncFunction
    elif is_async_generator(call) or is_generator(call):
        if not is_generator_function(call):
            # Such as `@contextmanager`, which FastAPI sees through
            return call
        kind = _AsyncGenerator if is_async_generator(call) else _Generator
    made = kind(call, options, given)
    return made if _is_as_before(call, made) else call


def measured_stream(call: Call, options: StepOptions) -> Call:
    """For an endpoint that yields its answer in parts. All others stay as they are."""
    if isinstance(call, StandIn) or not is_generator_function(call):
        return call
    made = (_AsyncStream if is_async_generator(call) else _Stream)(call, options)
    return made if _is_as_before(call, made) else call
