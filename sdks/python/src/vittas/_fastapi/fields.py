"""Tells the names that the app declared from those that the caller chose, such as the keys of `dict[str, int]`."""

import dataclasses
import typing
from collections.abc import Collection, Iterable, Mapping
from types import UnionType
from typing import Annotated, Any, Union

from pydantic import BaseModel


def _kinds(annotation: Any) -> list[Any]:
    """All that a value can be."""
    origin = typing.get_origin(annotation)
    if origin is Annotated:
        return _kinds(annotation.__origin__)
    if origin is Union or origin is UnionType:
        return [kind for each in typing.get_args(annotation) for kind in _kinds(each)]
    # `type Prices = dict[str, int]`
    named = getattr(annotation, "__value__", None)
    return [annotation] if named is None else _kinds(named)


def _fields_of(kind: Any) -> Mapping[Any, Any]:
    if isinstance(kind, type) and issubclass(kind, BaseModel):
        fields = kind.model_fields.items()
        return {
            called: field.annotation for name, field in fields for called in (name, field.alias, field.validation_alias)
        }
    if dataclasses.is_dataclass(kind) or typing.is_typeddict(kind):
        return typing.get_type_hints(kind)
    return {}


def _is(kind: Any, sort: type) -> bool:
    origin = typing.get_origin(kind) or kind
    return isinstance(origin, type) and issubclass(origin, sort)


def _path_in(kinds: list[Any], path: Iterable[Any]) -> Iterable[object]:
    for part in path:
        shown = part
        if isinstance(part, int):
            inside = [each for kind in kinds if _is(kind, Collection) for each in typing.get_args(kind)[-1:]]
        elif declared := [fields[part] for kind in kinds if part in (fields := _fields_of(kind))]:
            inside = declared
        elif maps := [kind for kind in kinds if _is(kind, Mapping)]:
            shown = "*"
            inside = [each for kind in maps for each in typing.get_args(kind)[-1:]]
        else:
            # Pydantic also says which part of a union it tried
            yield part
            continue
        yield shown
        kinds = [kind for each in inside for kind in _kinds(each)]


def declared_path(fields: list[Any], path: tuple[object, ...], *, is_named: bool) -> tuple[object, ...]:
    """`path` starts with `body`. Then comes the name of the field, unless the only one is the whole body."""
    place, *rest = path
    by_name = {field.alias: field.field_info.annotation for field in fields}
    if is_named and rest and rest[0] in by_name:
        return (place, rest[0], *_path_in(_kinds(by_name[rest[0]]), rest[1:]))
    return (place, *_path_in([kind for each in by_name.values() for kind in _kinds(each)], rest))
