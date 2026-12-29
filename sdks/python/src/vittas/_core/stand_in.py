"""An object in the place of a function that a framework looks at, compares, or uses as a key."""

from collections.abc import Callable
from typing import Any


class StandIn:
    """Equal to the function, and has everything that the function has. Also stands for other objects that can be
    called, such as a middleware."""

    __call__: Callable[..., Any]

    def __init__(self, call: Callable[..., Any]) -> None:
        self.__wrapped__ = call

    @property  # type: ignore[misc]
    def __class__(self) -> Any:
        """What `isinstance` finds. `type` still knows better."""
        kind = self.__wrapped__.__class__
        # What stands in for a class is no class, and Python would look for the parameters in the wrong place
        return type(self) if issubclass(kind, type) else kind

    def __eq__(self, other: object) -> bool:
        return bool(self.__wrapped__ == (other.__wrapped__ if isinstance(other, StandIn) else other))

    def __hash__(self) -> int:
        return hash(self.__wrapped__)

    def __repr__(self) -> str:
        return repr(self.__wrapped__)

    def __getattr__(self, name: str) -> Any:
        # Python asks for some names before the object is complete
        if name == "__wrapped__":
            raise AttributeError(name)
        return getattr(self.__wrapped__, name)
