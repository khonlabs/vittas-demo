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
        for finder in sys.meta_path:
            # Python leaves out those without this function as well
            find = None if finder is self else getattr(finder, "find_spec", None)
            if find is not None and (spec := find(name, path, target)) is not None:
                _tell_when_loaded(spec, name)
                return spec  # type: ignore[no-any-return]
        return None


_watch = _Watch()


@safely
def _tell_when_loaded(spec: ModuleSpec, name: str) -> None:
    loader = spec.loader
    if loader is None:
        return
    load = loader.exec_module

    def exec_module(module: ModuleType) -> None:
        load(module)
        # All modules in one zip file share a loader
        if module.__name__ == name:
            for work in _waiting.pop(name, ()):
                work()

    loader.exec_module = exec_module  # type: ignore[method-assign]


def when_imported(name: str, work: Callable[[], None]) -> None:
    """Does the work as soon as the app has this module, which can be now."""
    if name in sys.modules:
        safely(work)()
        return
    if _watch not in sys.meta_path:
        sys.meta_path.insert(0, _watch)
    _waiting[name].append(safely(work))
