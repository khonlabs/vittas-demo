"""What asyncpg sends to PostgreSQL, also for libraries that are built on it, such as Tortoise ORM."""

from typing import Any
from urllib.parse import urlsplit

from asyncpg import connect_utils
from asyncpg.connection import Connection
from asyncpg.cursor import BaseCursor
from asyncpg.pool import Pool
from asyncpg.prepared_stmt import PreparedStatement

from vittas._core.database import Database
from vittas._core.functions import measured, patch
from vittas._core.step import StepOptions
from vittas._send.pools import Use

from .postgres import postgres
from .waiting import wait_for


def _database(connection: Connection) -> Database:
    address = connection._addr
    host, port = address[:2] if isinstance(address, tuple) else ("", None)
    return postgres("asyncpg", connection._params.database, host, port)


def _first(given: Any) -> Any:
    return next(iter(given), None) if isinstance(given, list | tuple) else given


def _planned(options: dict[str, Any]) -> Database:
    """The database that an app wants to connect to."""
    url = urlsplit(options.get("dsn") or "")
    # There can be several servers, of which it takes the first one that answers
    server = urlsplit(f"//{_first(url.netloc.rpartition('@')[2].split(','))}")
    return postgres(
        "asyncpg",
        options.get("database") or url.path.strip("/"),
        _first(options.get("host")) or server.hostname,
        _first(options.get("port")) or server.port,
    )


def _query(connection: Connection, sql: str, *_: Any, **__: Any) -> StepOptions:
    return _database(connection).query(sql)


def _prepared(prepared: Any, *_: Any, **__: Any) -> StepOptions:
    """Of a prepared statement, or of a cursor."""
    return _database(prepared._connection).query(prepared._query)


def _reset(connection: Connection, **_: Any) -> StepOptions:
    """Runs whenever a connection goes back to its pool."""
    return _database(connection).step("reset the connection").lazy()


def _connect(**options: Any) -> StepOptions:
    return _planned(options).step("connect").lazy()


def _read(queue: Any) -> Use:
    return Use(queue.maxsize - queue.qsize(), len(queue._getters))


def _acquire(pool: Pool, *_: Any) -> StepOptions | None:
    # Free connections wait in here, and nothing can hold on to the pool itself without keeping it alive
    queue = pool._queue
    if queue is None:
        return None
    dsn = pool._connect_args[0] if pool._connect_args else None
    return wait_for(queue, lambda: _planned({"dsn": dsn, **pool._connect_kwargs}), _read)


def measure_library() -> None:
    for name in ("execute", "_execute", "_executemany", "_prepare", "_copy_in", "_copy_out"):
        patch(Connection, name, lambda original: measured(original, _query))
    patch(Connection, "reset", lambda original: measured(original, _reset))
    patch(PreparedStatement, "_PreparedStatement__do_execute", lambda original: measured(original, _prepared))
    for name in ("_bind_exec", "_bind", "_exec"):
        patch(BaseCursor, name, lambda original: measured(original, _prepared))
    patch(connect_utils, "_connect", lambda original: measured(original, _connect))
    patch(Pool, "_acquire", lambda original: measured(original, _acquire))
