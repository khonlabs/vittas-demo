"""Finds the classes that hold the logic of the app, through what its dependencies give."""

import dis
import enum
import sys
import weakref
from types import CodeType, FunctionType
from typing import Any

from vittas._core.files import is_app_module
from vittas._core.functions import measure_class
from vittas._core.locks import make_lock
from vittas._core.safely import safely

# A service can hold others, such as one that reads from the database
_MAX_DEPTH = 5
# Some services make a part of themselves only when they first need it, so more than one object of a class is searched
_LOOKS = 10
_looked: weakref.WeakKeyDictionary[type, int] = weakref.WeakKeyDictionary()
_lock = make_lock()

# These hold data. Their methods are small, and a request can go through thousands of them.
_DATA = (BaseException, enum.Enum, str, bytes, int, float, dict, list, tuple, set, frozenset)
_MODELS = ("__pydantic_validator__", "__mapper__", "__table__", "_meta", "__struct_fields__", "__attrs_attrs__")


def _is_service(kind: type) -> bool:
    is_data = issubclass(kind, _DATA) or any(hasattr(kind, name) for name in _MODELS)
    return not is_data and is_app_module(kind.__module__)


def _holders_of(kind: type, name: str) -> tuple[type, int]:
    """How many places hold on to the function of a method. The number depends on the version of Python."""
    value = vars(kind)[name]
    function = value.__func__ if isinstance(value, staticmethod | classmethod) else value
    return type(value), sys.getrefcount(function)


class _Example:
    def plain(self) -> None: ...
    @staticmethod
    def static() -> None: ...
    @classmethod
    def of_class(cls) -> None: ...


_ONLY_ITS_CLASS = dict(_holders_of(_Example, name) for name in ("plain", "static", "of_class"))


def _calls_itself(code: CodeType, name: str, own: str) -> bool:
    before = ""
    for each in dis.get_instructions(code):
        if before == own and each.opname in {"LOAD_ATTR", "LOAD_METHOD"} and each.argval == name:
            return True
        # Some versions of Python load two variables at once
        loaded = each.argval[-1] if isinstance(each.argval, tuple) and each.argval else each.argval
        before = loaded if each.opname.startswith("LOAD_") else ""
    # Such as `[self.walk(child) for child in children]`
    return any(isinstance(each, CodeType) and _calls_itself(each, name, own) for each in code.co_consts)


@safely
def _can_replace(kind: type, name: str) -> bool:
    """Leaves out a method that the app keeps somewhere else too, such as in a list of handlers, because it would no
    longer find the same function there. And one that calls itself, because Python stops when too many calls are inside
    each other, and ours would count as well."""
    sort, holders = _holders_of(kind, name)
    if holders > _ONLY_ITS_CLASS.get(sort, _ONLY_ITS_CLASS[FunctionType]):
        return False
    function = getattr(vars(kind)[name], "__func__", vars(kind)[name])
    code = getattr(function, "__code__", None)
    return code is None or not code.co_varnames or not _calls_itself(code, name, code.co_varnames[0])


@safely
def measure_service(given: Any, depth: int = 0) -> None:
    """Measures the methods of an object that a dependency gave, and of the objects that it uses itself."""
    kind = type(given)
    looks = _looked.get(kind, 0)
    if looks >= _LOOKS or depth > _MAX_DEPTH:
        return
    if not _is_service(kind):
        _looked[kind] = _LOOKS
        return
    # Two requests at the same time would each find that the other one holds the functions
    with _lock:
        is_first = kind not in _looked
        _looked[kind] = looks + 1
        if is_first:
            for parent in kind.__mro__:
                if is_app_module(parent.__module__):
                    measure_class(parent, _can_replace)
    # Another thread can add a part meanwhile
    for part in list(vars(given).values()) if hasattr(given, "__dict__") else ():
        measure_service(part, depth + 1)
