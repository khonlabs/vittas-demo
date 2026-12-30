"""The declared fields that were not accepted and the rules they broke, such as `body.amount: greater_than`.
Never the value, and not the message either, because it can contain the value."""

import json
import re
from collections.abc import Iterable, Mapping
from itertools import islice
from typing import Any, TypeVar
from weakref import WeakKeyDictionary

from .maps import without_keys

# Enough to see what is wrong, even when every item of a long list is
_MAX = 20
# A body can have thousands of wrong items, which mostly have the same few problems
MAX_READ = 200
# Positions in a list and keys of a map are not names of fields
_FIELD = re.compile(r"[A-Za-z_][\w-]*")


def _describe(path: Iterable[object], rule: str) -> str:
    names = [part if isinstance(part, str) and _FIELD.fullmatch(part) else "*" for part in path]
    return f"{'.'.join(names)}: {rule}" if names else rule


def _join(problems: Iterable[str]) -> str:
    return "\n".join(list(dict.fromkeys(islice(problems, MAX_READ)))[:_MAX])


def _is_from(error: BaseException, *names: str) -> bool:
    return any(f"{kind.__module__}.{kind.__qualname__}" in names for kind in type(error).__mro__)


_PYDANTIC = "pydantic_core._pydantic_core.ValidationError"
# The rest takes longer to put together, and has the values in it
_ONLY_PATHS = {"include_url": False, "include_context": False, "include_input": False}
# Exceptions of an app can have something of their own with the same name
_WITH_ERRORS = (
    _PYDANTIC,
    "pydantic.v1.error_wrappers.ValidationError",
    "fastapi.exceptions.ValidationException",
    "ninja.errors.ValidationError",
)


def _errors_in(error: BaseException) -> list[Mapping[str, Any]]:
    """What Pydantic found, also when FastAPI or Django Ninja made another exception from it."""
    if not _is_from(error, *_WITH_ERRORS):
        return []
    found = error.errors  # type: ignore[attr-defined]
    if callable(found):
        found = found(**_ONLY_PATHS) if _is_from(error, _PYDANTIC) else found()
    if not isinstance(found, list | tuple):
        return []
    return [each for each in found[:MAX_READ] if isinstance(each, Mapping) and "loc" in each and "type" in each]


def _in_pydantic(errors: list[Mapping[str, Any]]) -> Iterable[str]:
    for problem in errors:
        path = without_keys(list(problem["loc"]))
        if problem["type"] == "extra_forbidden":
            # The caller chose this name, so it is a value
            yield _describe(path[:-1], "undeclared field")
        elif problem["type"] == "json_invalid":
            # The rest of the path is a position in the text
            yield _describe(path[:1], "json_invalid")
        else:
            yield _describe(path, str(problem["type"]))


def _in_django(details: object, path: tuple[object, ...] = ()) -> Iterable[str]:
    """Django keeps a list of errors for each field, and Django REST Framework puts such maps into each other."""
    if isinstance(details, Mapping):
        for key, inside in details.items():
            yield from _in_django(inside, path if key in {"__all__", "non_field_errors"} else (*path, key))
    elif isinstance(details, list | tuple):
        for inside in details:
            yield from _in_django(inside, (*path, "*") if isinstance(inside, Mapping) else path)
    else:
        code = getattr(details, "code", None)
        yield _describe(path, code if isinstance(code, str) else "invalid")


# Libraries whose exceptions do not tell which names the app declared
_REMEMBERED = ("marshmallow.exceptions.ValidationError", "wtforms.validators.ValidationError")
_remembered: WeakKeyDictionary[BaseException, str] = WeakKeyDictionary()
E = TypeVar("E", bound=BaseException)


def remember_fields(error: E, details: object) -> E:
    """For an exception of `_REMEMBERED` or of Django REST Framework. `details` has the problems of each field, as in
    Django."""
    _remembered[error] = _join(_in_django(details))
    return error


def _remembered_of(error: BaseException) -> str | None:
    try:
        return _remembered.get(error)
    except TypeError:
        # Those of Python itself can't be in there
        return None


def invalid_fields(error: BaseException) -> str:
    """Gives an empty text when the exception is not about the input."""
    if isinstance(error, json.JSONDecodeError):
        return "json_invalid"
    if (known := _remembered_of(error)) is not None:
        return known
    if errors := _errors_in(error):
        return _join(_in_pydantic(errors))
    if _is_from(error, "rest_framework.exceptions.ValidationError", "rest_framework.exceptions.ParseError"):
        # A serializer can have keys in it that the caller chose
        return _remembered.get(error) or _join(_in_django(error.detail))  # type: ignore[attr-defined]
    if _is_from(error, "django.core.exceptions.ValidationError"):
        inside = error.error_dict if hasattr(error, "error_dict") else error.error_list  # type: ignore[attr-defined]
        return _join(_in_django(inside))
    if _is_from(error, *_REMEMBERED):
        # The text of the others can have names in it that the caller chose
        return "invalid"
    return ""


def describe_validation(error: BaseException, fields: str) -> str:
    """The messages of these exceptions contain what the caller sent. Empty for the others."""
    if isinstance(error, json.JSONDecodeError):
        return ""
    title = getattr(error, "title", None)
    count = f"{len(fields.splitlines())} validation error{'s' if chr(10) in fields else ''}"
    return f"{f'{count} for {title}' if isinstance(title, str) else count}\n{fields}"
