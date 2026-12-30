"""Which fields of the models of Pydantic are maps. An error under one of them has the key in it, which the caller
chose, and looks the same as one in a field that the app declared."""

import sys
import time
from collections.abc import Iterator, Mapping
from typing import Any, get_args, get_origin

# Models are made while an app loads, and looking at all of them takes a moment
_LOOK_AGAIN = 60.0
_looked_at = float("-inf")
_depths: dict[str, int] = {}


def _depth(annotation: Any) -> int:
    """How many maps are inside each other, such as 2 for `dict[str, list[dict[str, int]]]`."""
    origin = get_origin(annotation) or annotation
    is_map = isinstance(origin, type) and issubclass(origin, Mapping)
    return is_map + max(map(_depth, get_args(annotation)), default=0)


def _models(kind: type) -> Iterator[type]:
    subclasses: list[type] = kind.__subclasses__()
    for each in subclasses:
        yield each
        yield from _models(each)


def _look() -> dict[str, int]:
    base = getattr(sys.modules.get("pydantic"), "BaseModel", None)
    depths: dict[str, int] = {}
    for model in _models(base) if base is not None else ():
        for name, field in getattr(model, "model_fields", {}).items():
            if depth := _depth(field.annotation):
                names = (each for each in (name, field.alias, field.validation_alias) if isinstance(each, str))
                depths.update({each: max(depth, depths.get(each, 0)) for each in names})
    return depths


def without_keys(path: list[Any]) -> list[Any]:
    """Puts a position in place of each key of a map."""
    global _looked_at, _depths
    if time.monotonic() - _looked_at > _LOOK_AGAIN:
        _depths, _looked_at = _look(), time.monotonic()
    kept: list[Any] = []
    keys = 0
    for part in path:
        # The position in a list between two maps is no key
        is_key = keys > 0 and isinstance(part, str)
        kept.append(0 if is_key else part)
        keys = keys - 1 if is_key else max(keys, _depths.get(part, 0) if isinstance(part, str) else 0)
    return kept
