"""Pools of connections for psycopg 3."""

from typing import Any

from psycopg_pool import AsyncConnectionPool, ConnectionPool

from vitthas._core.database import Database
from vitthas._core.functions import measured, patch
from vitthas._core.step import StepOptions
from vitthas._send.pools import Use

from .psycopg import database_for
from .waiting import wait_for


def _read(pool: Any) -> Use:
    now = pool.get_stats()
    return Use(now["pool_size"] - now["pool_available"], now["requests_waiting"])


def _database(pool: Any) -> Database:
    # An app can give functions that say where to connect to, which are not for us to call
    options = {} if callable(pool.kwargs) else pool.kwargs or {}
    return database_for("" if callable(pool.conninfo) else pool.conninfo, **options)


def _wait(pool: Any, *_: Any, **__: Any) -> StepOptions:
    return wait_for(pool, lambda: _database(pool), _read)


def measure_library() -> None:
    for kind in (ConnectionPool, AsyncConnectionPool):
        patch(kind, "getconn", lambda original: measured(original, _wait))
