"""Waits for libraries of the app. An app may import them after it started the SDK, and most of them never."""

import sys
from collections import defaultdict
from collections.abc import Callable, Sequence
from importlib.abc import MetaPathFinder
from importlib.machinery import ModuleSpec
from types import ModuleType

from .safely import safely

_waiting: dict[str, list[Callable[[], None]]] = defaultdict(list)


class _Watch(MetaPathFinder):
    """Is asked for every module, and lets the others find it."""

    def find_spec(self, name: str, path: Sequence[str] | None, target: ModuleType | None = None) -> ModuleSpec | None:
        if name not in _waiting:
            return None
        found = (finder.find_spec(name, path, target) for finder in sys.meta_path if finder is not self)
        spec = next((spec for spec in found if spec is not None), None)
        if spec is not None and spec.loader is not None:
            _tell_when_loaded(spec, name)
        return spec


@safely
def _tell_when_loaded(spec: ModuleSpec, name: str) -> None:
    loader = spec.loader
    load = loader.exec_module  # type: ignore[union-attr]

    def exec_module(module: ModuleType) -> None:
        load(module)
        for work in _waiting.pop(name, ()):
            work()

    loader.exec_module = exec_module  # type: ignore[union-attr, method-assign]


def when_imported(name: str, work: Callable[[], None]) -> None:
    """Does the work as soon as the app has this module, which can be now."""
    if name in sys.modules:
        safely(work)()
        return
    if not _waiting:
        sys.meta_path.insert(0, _Watch())
    _waiting[name].append(safely(work))
