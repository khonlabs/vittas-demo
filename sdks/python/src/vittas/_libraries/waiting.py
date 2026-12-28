"""The step of a request that waits until a pool of connections has one for it."""

from collections.abc import Callable
from typing import TypeVar
from weakref import WeakKeyDictionary

from vittas._core.database import Database
from vittas._core.locks import make_lock
from vittas._core.step import StepOptions
from vittas._send.pools import Use, watch_pool

Pool = TypeVar("Pool")

_lock = make_lock()
_steps: WeakKeyDictionary[object, StepOptions] = WeakKeyDictionary()


def wait_for(pool: Pool, describe: Callable[[], Database], read: Callable[[Pool], Use] | None) -> StepOptions:
    """Also measures how busy the pool is, from the first time that the app wants a connection from it.
    `read` is nothing for a pool that never makes anyone wait."""
    step = _steps.get(pool)
    if step is None:
        database = describe()
        step = database.step("wait for a connection").lazy()
        with _lock:
            is_new = pool not in _steps
            _steps[pool] = step
        if is_new and read is not None:
            watch_pool(database.pool_name, pool, read)
    return step
