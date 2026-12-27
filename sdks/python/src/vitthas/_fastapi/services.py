"""Finds the classes that hold the logic of the app, through what its dependencies give."""

import enum
from typing import Any

from vitthas._core.files import is_app_module
from vitthas._core.functions import measure_class
from vitthas._core.safely import safely

# A service can hold others, such as one that reads from the database
_MAX_DEPTH = 5
_known: set[type] = set()

# These hold data. Their methods are small, and a request can go through thousands of them.
_DATA = (BaseException, enum.Enum, str, bytes, int, float, dict, list, tuple, set, frozenset)
_MODELS = ("__pydantic_validator__", "__mapper__", "__table__", "_meta", "__struct_fields__", "__attrs_attrs__")


def _is_service(kind: type) -> bool:
    is_data = issubclass(kind, _DATA) or any(hasattr(kind, name) for name in _MODELS)
    return not is_data and is_app_module(kind.__module__)


@safely
def measure_service(given: Any, depth: int = 0) -> None:
    """Measures the methods of an object that a dependency gave, and of the objects that it uses itself."""
    kind = type(given)
    if kind in _known or depth > _MAX_DEPTH:
        return
    _known.add(kind)
    if not _is_service(kind):
        return
    for parent in kind.__mro__:
        if is_app_module(parent.__module__):
            measure_class(parent)
    for part in vars(given).values() if hasattr(given, "__dict__") else ():
        measure_service(part, depth + 1)
