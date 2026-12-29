"""What SQLAlchemy sends to a database, whichever driver it uses. SQLModel is built on it."""

from typing import Any

from sqlalchemy.engine import Connection, Engine
from sqlalchemy.pool import QueuePool

from vittas._core.database import Database, database_of
from vittas._core.functions import measured, patch
from vittas._core.step import StepOptions
from vittas._send.pools import Use

from .waiting import wait_for


def _database(engine: Engine) -> Database:
    url = engine.url
    return database_of("SQLAlchemy", engine.dialect.name, url.database or "", url.host or "", url.port)


def _query(connection: Connection, dialect: Any, context: Any, statement: Any, *_: Any) -> StepOptions:
    return _database(connection.engine).query(str(statement))


def _batches(connection: Connection, dialect: Any, context: Any) -> StepOptions:
    """Rows that go in with as few queries as possible. Together they are one step."""
    return _database(connection.engine).query(context.statement)


def _query_for_value(connection: Connection, cursor: Any, statement: str, *_: Any) -> StepOptions:
    """Such as the next number of a sequence, which the database gives before the row is made."""
    return _database(connection.engine).query(statement)


def _round_trip(name: str) -> Any:
    return lambda original: measured(original, lambda connection, *_: _database(connection.engine).step(name))


def _read(pool: Any) -> Use:
    """SQLAlchemy does not count who waits, and its queue is not the same for threads as for tasks."""
    queue = pool._pool
    waiting = queue.not_empty._waiters if hasattr(queue, "not_empty") else queue._queue._getters
    return Use(pool.checkedout(), len(waiting))


def _connection(engine: Engine) -> StepOptions:
    pool = engine.pool
    return wait_for(pool, lambda: _database(engine), _read if isinstance(pool, QueuePool) else None)


def measure_library() -> None:
    patch(Connection, "_exec_single_context", lambda original: measured(original, _query))
    patch(Connection, "_exec_insertmany_context", lambda original: measured(original, _batches))
    patch(Connection, "_cursor_execute", lambda original: measured(original, _query_for_value))
    patch(Connection, "_commit_impl", _round_trip("COMMIT"))
    patch(Connection, "_rollback_impl", _round_trip("ROLLBACK"))
    # A transaction in more than one database
    patch(Connection, "_prepare_twophase_impl", _round_trip("PREPARE TRANSACTION"))
    patch(Connection, "_commit_twophase_impl", _round_trip("COMMIT PREPARED"))
    patch(Connection, "_rollback_twophase_impl", _round_trip("ROLLBACK PREPARED"))
    patch(Engine, "raw_connection", lambda original: measured(original, _connection))
