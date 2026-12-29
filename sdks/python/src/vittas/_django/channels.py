"""Messages of a WebSocket, and everything else that a consumer of Channels receives. Each one is a job."""

import functools
from typing import Any

from channels.consumer import AsyncConsumer, SyncConsumer, get_handler_name
from channels.exceptions import StopConsumer

from vittas._core.job import job
from vittas._core.safely import safely
from vittas._core.step import StepOptions, measure

from .options import options_of

# Most apps do nothing when someone comes or leaves
_LAZY = {"websocket.connect", "websocket.disconnect"}


@safely
def _describe(consumer: AsyncConsumer, message: Any) -> StepOptions:
    kind = type(consumer)
    name = f"{kind.__qualname__}.{get_handler_name(message)}"
    return options_of(name, "job", "consumer", kind, is_lazy=message["type"] in _LAZY)


def _measure_dispatch(kind: type[AsyncConsumer]) -> None:
    # For consumers without `async`, this is an object that runs the function in a thread
    original = vars(kind)["dispatch"]

    async def dispatch(self: AsyncConsumer, message: Any) -> None:
        options = _describe(self, message)
        end: StopConsumer | None = None
        with measure(None) if options is None else job(options):
            try:
                await original.__get__(self, type(self))(message)
            except StopConsumer as stop:
                # How a consumer says that it is done
                end = stop
        if end is not None:
            try:
                raise end
            finally:
                # It leads to this function, so they would hold on to each other
                del end

    kind.dispatch = functools.update_wrapper(dispatch, getattr(original, "func", original))


def measure_channels() -> None:
    _measure_dispatch(AsyncConsumer)
    _measure_dispatch(SyncConsumer)
