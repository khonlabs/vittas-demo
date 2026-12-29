"""How busy the pools of database connections are. A query that waits for a connection looks slow, although the
database never saw it."""

import weakref
from collections import defaultdict
from collections.abc import Callable, Iterable
from typing import NamedTuple, TypeVar

from opentelemetry.metrics import Observation

from vittas._core.locks import make_lock
from vittas._core.safely import safely

from . import process
from .metrics import observe

Pool = TypeVar("Pool")


class Use(NamedTuple):
    used: float
    """Connections that run a query or belong to a transaction."""
    waiting: float
    """Queries and transactions that can't go on until a connection is free."""


class _Watched(NamedTuple):
    name: str
    # Nothing when the app has let go of the pool
    read: Callable[[], Use | None]


_lock = make_lock()
_known: list[_Watched] = []
_sums: dict[str, Use] = {}
_looks = 0


def watch_pool(name: str, pool: Pool, read: Callable[[Pool], Use]) -> None:
    """Measures a pool for as long as the app has it. Pools with the same name are added up."""
    reference = weakref.ref(pool)

    read_safely = safely(read)

    def read_if_alive() -> Use | None:
        alive = reference()
        return None if alive is None else read_safely(alive)

    with _lock:
        _known.append(_Watched(name, read_if_alive))


def look() -> None:
    global _looks
    process.look()
    with _lock:
        _looks += 1
        now: dict[str, Use] = defaultdict(lambda: Use(0, 0))
        for pool in list(_known):
            use = pool.read()
            if use is None:
                _known.remove(pool)
            else:
                now[pool.name] = Use(now[pool.name].used + use.used, now[pool.name].waiting + use.waiting)
        for name, use in now.items():
            sum_ = _sums.get(name, Use(0, 0))
            _sums[name] = Use(sum_.used + use.used, sum_.waiting + use.waiting)


def _averages() -> dict[str, Use]:
    """The average of each pool since the last time this was called."""
    global _sums, _looks
    look()
    with _lock:
        averages = {name: Use(use.used / _looks, use.waiting / _looks) for name, use in _sums.items()}
        _sums, _looks = {}, 0
    return averages


def measure_pools() -> None:
    latest: dict[str, Use] = {}

    def used() -> Iterable[Observation]:
        latest.clear()
        latest.update(_averages())
        for name, use in latest.items():
            yield Observation(use.used, {"db.client.connection.pool.name": name, "db.client.connection.state": "used"})

    def waiting() -> Iterable[Observation]:
        for name, use in latest.items():
            yield Observation(use.waiting, {"db.client.connection.pool.name": name})

    # In this order, because the second one says what the first one read
    observe("db.client.connection.count", used, unit="{connection}", description="Busy with a query or a transaction")
    observe(
        "db.client.connection.pending_requests",
        waiting,
        unit="{request}",
        description="Queries that wait until one is free",
    )
