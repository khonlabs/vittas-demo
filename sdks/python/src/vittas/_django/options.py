"""Remembers what the steps of a request are, because an app has the same ones again and again."""

import functools

from vittas._core.functions import module_of
from vittas._core.layer import Layer
from vittas._core.step import StepOptions


@functools.lru_cache(maxsize=4096)
def _make(name: str, layer: Layer, native: str, module: str | None, is_lazy: bool) -> StepOptions:
    return StepOptions(name, layer, native, {"fw.module": module} if module else {}, is_lazy=is_lazy)


def options_of(name: str, layer: Layer, native: str, owner: object, *, is_lazy: bool = False) -> StepOptions:
    """Only keeps names. An app can make views, forms and receivers while it runs, and has to be able to let go of
    them again."""
    module = module_of(owner).get("fw.module")
    return _make(name, layer, native, module if isinstance(module, str) else None, is_lazy)
