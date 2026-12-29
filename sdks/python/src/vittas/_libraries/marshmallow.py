"""The schemas of marshmallow, also with webargs, Flask-Smorest and APIFlask."""

from collections.abc import Iterable, Mapping
from itertools import islice
from typing import Any

from marshmallow import Schema, ValidationError, fields

from vittas._core.functions import module_of, name_of, patch
from vittas._core.invalid import MAX_READ, remember_fields
from vittas._core.safely import safely
from vittas._core.step import StepOptions, current_step, measure

_NATIVE = "marshmallow schema"


class _Rule:
    """What is wrong with a field, in the way that `invalid.py` reads it."""

    def __init__(self, code: str) -> None:
        self.code = code


_INVALID = _Rule("invalid")


def _first(problems: Mapping[Any, Any]) -> Iterable[tuple[Any, Any]]:
    return islice(problems.items(), MAX_READ)


def _in_field(field: Any, problems: Any) -> Any:
    """marshmallow only keeps the messages, and the app can write those itself. So a rule is known when it has the
    message that the field comes with."""
    if not isinstance(problems, Mapping):
        rules = {message: name for name, message in field.error_messages.items() if isinstance(message, str)}
        messages = problems if isinstance(problems, list) else [problems]
        return [_Rule(rules.get(message, "invalid")) if isinstance(message, str) else _INVALID for message in messages]
    if isinstance(field, fields.Nested):
        return _in_schema(field.schema, problems, is_list=field.many or field.schema.many)
    if isinstance(field, fields.List):
        return {position: _in_field(field.inner, inside) for position, inside in _first(problems)}
    if isinstance(field, fields.Mapping) and field.value_field is not None:
        # The caller chose the keys, so they become positions
        pairs = [pair for _, pair in _first(problems) if isinstance(pair, Mapping)]
        return {
            position: _in_field(field.value_field, pair["value"]) if "value" in pair else _INVALID
            for position, pair in enumerate(pairs)
        }
    return _INVALID


def _in_schema(schema: Schema, problems: Mapping[Any, Any], *, is_list: bool) -> Any:
    if is_list and all(isinstance(position, int) for position in problems):
        return {position: _in_schema(schema, inside, is_list=False) for position, inside in _first(problems)}
    declared = {**schema.fields, **{field.data_key: field for field in schema.fields.values() if field.data_key}}
    # The caller chose the other names, so they are values
    whole = [
        _INVALID if name == "_schema" else _Rule("undeclared field")
        for name, _ in _first(problems)
        if name not in declared
    ]
    known = {name: _in_field(declared[name], inside) for name, inside in problems.items() if name in declared}
    return {**known, "__all__": whole}


@safely
def _describe(schema: Schema) -> StepOptions | None:
    around = current_step()
    if around is not None and around.options.native == _NATIVE:
        # A field of a schema can be a schema as well, one for every item of a list
        return None
    kind = type(schema)
    return StepOptions(name_of(kind), "pipe", _NATIVE, module_of(kind), is_lazy=True)


@safely
def _remember(schema: Schema, many: bool | None, error: ValidationError) -> None:
    messages = error.normalized_messages()  # type: ignore[no-untyped-call]
    remember_fields(error, _in_schema(schema, messages, is_list=schema.many if many is None else many))


def _measure_load(original: Any) -> Any:
    def _do_load(self: Schema, data: Any, *, many: bool | None = None, **named: Any) -> Any:
        with measure(_describe(self)):
            try:
                return original(self, data, many=many, **named)
            except ValidationError as error:
                _remember(self, many, error)
                raise

    return _do_load


def measure_library() -> None:
    patch(Schema, "_do_load", _measure_load)
