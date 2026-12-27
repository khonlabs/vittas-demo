"""Messages of a WebSocket, and everything else that a consumer of Channels receives. Each one is a job."""

import functools
from typing import Any

from channels.consumer import AsyncConsumer, SyncConsumer, get_handler_name
from channels.exceptions import StopConsumer

from vitthas._core.functions import module_of
from vitthas._core.job import job
from vitthas._core.safely import safely
from vitthas._core.step import StepOptions, measure

# Most apps do nothing when someone comes or leaves
_LAZY = {"websocket.connect", "websocket.disconnect"}


@safely
def _describe(consumer: AsyncConsumer, message: Any) -> StepOptions:
    kind = type(consumer)
    name = f"{kind.__qualname__}.{get_handler_name(message)}"
    return StepOptions(name, "job", "consumer", module_of(kind), is_lazy=message["type"] in _LAZY)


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
            raise end

    kind.dispatch = functools.update_wrapper(dispatch, getattr(original, "func", original))


def measure_channels() -> None:
    _measure_dispatch(AsyncConsumer)
    _measure_dispatch(SyncConsumer)
