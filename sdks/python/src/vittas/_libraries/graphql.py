"""Operations of GraphQL, for every server that is built on graphql-core, such as Strawberry, Graphene and Ariadne.

Every request has the same address and is answered with status 200, so the operation says which request it is, and the
functions that give the values of its fields say how it went."""

import functools
import inspect
from collections.abc import Awaitable, Callable
from typing import Any
from weakref import WeakSet

import graphql.type.validate
from graphql import GraphQLError, GraphQLObjectType, GraphQLSchema

from vittas._core.functions import patch
from vittas._core.locks import make_lock
from vittas._core.safely import safely
from vittas._core.step import StepOptions, current_step, measure_turns

_lock = make_lock()
_known: WeakSet[GraphQLSchema] = WeakSet()


@safely
def _name_request(info: Any) -> None:
    step = current_step()
    # A request can have several operations, and the first one is as good as any
    if step is None or step.entry is None or step.entry.name:
        return
    kind = info.operation.operation.value
    name = info.operation.name.value if info.operation.name else info.field_name
    step.entry.name = f"{kind} {name}"
    step.entry.attributes = {"graphql.operation.type": kind, "graphql.operation.name": name}


@safely
def _fail(around: measure_turns, error: BaseException) -> None:
    step = around.step
    if step is None:
        return
    # The app made this one for the caller to read
    is_answer = isinstance(error, GraphQLError) and error.original_error is None
    failure = step.failure_of(error, is_answer=is_answer)
    if step.entry is not None and isinstance(error, Exception) and not is_answer:
        step.entry.hidden = step.entry.hidden or failure
    step.fail(failure)


def _end(around: measure_turns, value: object) -> None:
    # GraphQL raises an exception that a function returns
    if isinstance(value, Exception):
        _fail(around, value)
    else:
        around.end()


async def _wait_for(result: Awaitable[Any], around: measure_turns) -> Any:
    try:
        with around:
            value = await result
    except BaseException as error:
        _fail(around, error)
        raise
    _end(around, value)
    return value


def _measured(resolve: Callable[..., Any], name: str, *, is_root: bool) -> Callable[..., Any]:
    # A field is asked for once for every item of a list, and most of them only read a value
    options = StepOptions(name, "handler", "GraphQL resolver", is_lazy=not is_root)

    @functools.wraps(resolve)
    def run(source: Any, info: Any, /, *args: Any, **kwargs: Any) -> Any:
        if is_root:
            _name_request(info)
        around = measure_turns(options, is_always_ended=True)
        try:
            with around as step:
                result = resolve(source, info, *args, **kwargs)
        except BaseException as error:
            _fail(around, error)
            raise
        if step is not None and inspect.isawaitable(result):
            return _wait_for(result, around)
        _end(around, result)
        return result

    return run


def _only_reads(resolve: Any) -> bool:
    """What Strawberry and Graphene put on fields that the app has no function for."""
    while isinstance(resolve, functools.partial):
        resolve = resolve.func
    return getattr(resolve, "_is_default", False) or getattr(resolve, "__module__", "") == "graphene.types.resolver"


@safely
def _measure_schema(schema: GraphQLSchema) -> None:
    with _lock:
        if schema in _known:
            return
        _known.add(schema)
    roots = (schema.query_type, schema.mutation_type)
    for kind in schema.type_map.values():
        # GraphQL itself answers questions about the schema with the ones that start like this
        if not isinstance(kind, GraphQLObjectType) or kind.name.startswith("__"):
            continue
        for name, field in kind.fields.items():
            # Some libraries read whole lists from the database by themselves, when a field of a query asks for one
            is_root = kind in roots
            if field.resolve is not None and (is_root or not _only_reads(field.resolve)):
                field.resolve = _measured(field.resolve, f"{kind.name}.{name}", is_root=is_root)


def _validate(original: Any) -> Any:
    def validate_schema(schema: GraphQLSchema) -> Any:
        """Every operation begins with this, whichever server runs it."""
        errors = original(schema)
        if not errors:
            _measure_schema(schema)
        return errors

    return validate_schema


def measure_library() -> None:
    patch(graphql.type.validate, "validate_schema", _validate)
