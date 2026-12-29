"""What is made once for each object of the app, and then used for every request."""

from collections.abc import Callable
from typing import Any, Generic, TypeVar

Made = TypeVar("Made")

# An app has a few hundred of them. One that makes new ones for every request must not fill the memory.
_MAX = 4_096


class Known(Generic[Made]):
    """By the object itself and not by what it is equal to. It does not even have to be hashable."""

    def __init__(self, make: Callable[[Any], Made]) -> None:
        self._make = make
        # Holds on to the object, so that no other one can get its ID
        self._made: dict[int, tuple[Any, Made]] = {}

    def of(self, thing: Any) -> Made:
        found = self._made.get(id(thing))
        if found is None:
            if len(self._made) >= _MAX:
                self._made.clear()
            found = self._made[id(thing)] = thing, self._make(thing)
        return found[1]
