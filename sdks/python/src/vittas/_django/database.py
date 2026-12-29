"""Everything that the ORM and raw cursors send to a database, whichever library they use for it."""

from typing import Any

from django.db.backends.base.base import BaseDatabaseWrapper
from django.db.backends.utils import CursorWrapper

from vittas._core.database import Database, database_of
from vittas._core.functions import measured, patch
from vittas._core.step import StepOptions


def _database_of(connection: BaseDatabaseWrapper) -> Database:
    settings = connection.settings_dict
    port = str(settings["PORT"])
    return database_of(
        "Django ORM",
        connection.vendor,
        str(settings["NAME"] or ""),
        str(settings["HOST"]),
        int(port) if port.isdecimal() else None,
    )


def _query(cursor: CursorWrapper, sql: Any, *_: Any) -> StepOptions:
    # psycopg has queries that are put together from parts
    text = sql if isinstance(sql, str) else sql.as_string(cursor.cursor)
    return _database_of(cursor.db).query(text)


def _procedure(cursor: CursorWrapper, name: str, *_: Any, **__: Any) -> StepOptions:
    return _database_of(cursor.db).step(f"CALL {name}")


def _round_trip(name: str) -> Any:
    def describe(connection: BaseDatabaseWrapper) -> StepOptions | None:
        # There is nothing to end when no query needed a connection
        return None if connection.connection is None else _database_of(connection).step(name)

    return lambda original: measured(original, describe)


def _connect(connection: BaseDatabaseWrapper) -> StepOptions:
    return _database_of(connection).step("connect").lazy()


def measure_database() -> None:
    for name in ("_execute", "_executemany"):
        patch(CursorWrapper, name, lambda original: measured(original, _query))
    patch(CursorWrapper, "callproc", lambda original: measured(original, _procedure))
    patch(BaseDatabaseWrapper, "connect", lambda original: measured(original, _connect))
    patch(BaseDatabaseWrapper, "_commit", _round_trip("COMMIT"))
    patch(BaseDatabaseWrapper, "_rollback", _round_trip("ROLLBACK"))
