"""What psycopg 3 sends to PostgreSQL."""

import functools
import inspect
from collections.abc import Callable
from typing import Any

import psycopg
from psycopg import (
    AsyncConnection,
    AsyncCursor,
    AsyncServerCursor,
    AsyncTransaction,
    Connection,
    Cursor,
    ServerCursor,
    Transaction,
    sql,
)
from psycopg.conninfo import conninfo_to_dict
from psycopg.pq import TransactionStatus

from vittas._core.database import Database
from vittas._core.functions import measured, patch
from vittas._core.safely import safely
from vittas._core.step import StepOptions

from .postgres import postgres


def database_for(conninfo: str = "", **options: Any) -> Database:
    """The database that an app wants to connect to."""
    # The other options say how to work with the connection, and psycopg would not know them here
    where = {name: options[name] for name in ("dbname", "host", "port") if name in options}
    given = conninfo_to_dict(conninfo, **where)
    return postgres("psycopg", given.get("dbname"), given.get("host"), given.get("port"))


def _database(connection: Any) -> Database:
    info = connection.info
    return postgres("psycopg", info.dbname, info.host, info.port)


def _text(query: Any, cursor: Any) -> str:
    if isinstance(query, str):
        return query
    if isinstance(query, bytes):
        return query.decode()
    # A template string, which psycopg takes since 3.3
    return query.as_string(cursor) if isinstance(query, sql.Composable) else sql.as_string(query, cursor)


def _query(cursor: Any, query: Any, *_: Any, **__: Any) -> StepOptions:
    return _database(cursor.connection).query(_text(query, cursor))


def _end(name: str) -> Callable[[Any], Any]:
    def describe(connection: Any) -> StepOptions | None:
        # Without a transaction, there is nothing to tell the database
        is_idle = connection.info.transaction_status is TransactionStatus.IDLE
        return None if is_idle else _database(connection).step(name)

    return lambda original: measured(original, describe)


def _in_two_phases(name: str) -> Callable[[Any], Any]:
    """Of a transaction in more than one database."""
    return lambda original: measured(original, lambda connection, *_: _database(connection).step(name))


def _begin_block(transaction: Any) -> StepOptions:
    """Of `with connection.transaction()`. One inside another one is a savepoint."""
    is_first = transaction.connection.info.transaction_status is TransactionStatus.IDLE
    return _database(transaction.connection).step("BEGIN" if is_first else "SAVEPOINT")


def _end_block(transaction: Any, kind: type[BaseException] | None, *_: Any) -> StepOptions:
    is_undone = kind is not None or transaction.force_rollback
    if transaction._outer_transaction:
        name = "ROLLBACK" if is_undone else "COMMIT"
    else:
        name = "ROLLBACK TO SAVEPOINT" if is_undone else "RELEASE SAVEPOINT"
    return _database(transaction.connection).step(name)


def _connect(conninfo: str = "", **options: Any) -> StepOptions:
    return database_for(conninfo, **options).step("connect").lazy()


@safely
def _measure_connecting(connection: Any, *, is_async: bool) -> None:
    # The app can have put something of its own around the method already
    original = inspect.getattr_static(connection, "connect")

    def connect(kind: type, /, *args: Any, **kwargs: Any) -> Any:
        return measured(original.__get__(None, kind), _connect, is_async=is_async)(*args, **kwargs)

    connection.connect = classmethod(functools.update_wrapper(connect, connection.connect))


def measure_library() -> None:
    for cursor in (Cursor, ServerCursor, AsyncCursor, AsyncServerCursor):
        for name in ("execute", "executemany"):
            # A class that inherits one gets it measured already
            if name in vars(cursor):
                patch(cursor, name, lambda original: measured(original, _query))
    for connection in (Connection, AsyncConnection):
        patch(connection, "commit", _end("COMMIT"))
        patch(connection, "rollback", _end("ROLLBACK"))
        patch(connection, "tpc_prepare", _in_two_phases("PREPARE TRANSACTION"))
        patch(connection, "tpc_commit", _in_two_phases("COMMIT PREPARED"))
        patch(connection, "tpc_rollback", _in_two_phases("ROLLBACK PREPARED"))
        _measure_connecting(connection, is_async=connection is AsyncConnection)
    # A second name for the same method, which still leads to the one from before
    patch(psycopg, "connect", lambda original: measured(original, _connect))
    for transaction, enter, leave in (
        (Transaction, "__enter__", "__exit__"),
        (AsyncTransaction, "__aenter__", "__aexit__"),
    ):
        patch(transaction, enter, lambda original: measured(original, _begin_block))
        patch(transaction, leave, lambda original: measured(original, _end_block))
