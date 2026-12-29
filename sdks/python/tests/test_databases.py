"""What Vittas gets from the libraries that talk to PostgreSQL and Redis. They need `bun run infra`."""

import asyncio
import contextlib
import os
from collections.abc import Callable, Coroutine, Iterator
from typing import Any
from urllib.parse import urlsplit

import asyncpg
import psycopg
import psycopg_pool
import pytest
import redis
import redis.asyncio
import sqlalchemy as sa
from collector import Collector, Span
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column

from vittas import flush, job, start

POSTGRES = os.environ.get("DATABASE_URL", "postgresql://vittas:vittas@127.0.0.1:5432/vittas")
REDIS = urlsplit(f"redis://{os.environ.get('REDIS_ADDRESS', '127.0.0.1:6379')}")
SERVER = urlsplit(POSTGRES)
DRIVER = POSTGRES.replace("postgresql://", "postgresql+{}://")

Measure = Callable[[Callable[[], Any]], Span]


@pytest.fixture(scope="module", autouse=True)
def _started(collector: Collector) -> Iterator[None]:
    with psycopg.connect(POSTGRES) as connection:
        connection.execute("DROP TABLE IF EXISTS sdk_teas")
        connection.execute("CREATE TABLE sdk_teas (id serial PRIMARY KEY, name text UNIQUE, price int)")
    start(service="teas", endpoint=collector.endpoint, api_key="key")
    yield
    with psycopg.connect(POSTGRES) as connection:
        connection.execute("DROP TABLE sdk_teas")


@pytest.fixture
def measure(collector: Collector) -> Measure:
    """Does the work in a job, and gives its trace."""

    def run(work: Callable[[], Any]) -> Span:
        collector.clear()
        try:
            with job("work"):
                if asyncio.iscoroutine(result := work()):
                    _run(result)
        except Exception:
            pass
        flush()
        (trace,) = collector.traces()
        return trace

    return run


def _run(work: Coroutine[Any, Any, Any]) -> None:
    asyncio.run(work)


def names(trace: Span) -> list[str]:
    """Without what is only sent when it takes long, such as opening a connection."""
    return [step.name for step in trace.children if step.name not in {"wait for a connection", "connect"}]


def natives(trace: Span) -> set[str]:
    return {step["fw.native"] for step in trace.children}


class Base(DeclarativeBase):
    pass


class Tea(Base):
    __tablename__ = "sdk_teas"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str]
    price: Mapped[int]


def about(span: Span) -> dict[str, Any]:
    return {name: value for name, value in span.attributes.items() if not name.startswith("fw.")}


def test_sqlalchemy_shows_each_query_and_transaction_without_values(measure: Measure) -> None:
    engine = sa.create_engine(DRIVER.format("psycopg"))

    def work() -> None:
        with Session(engine) as session:
            session.add_all([Tea(name="oolong", price=60), Tea(name="matcha", price=90)])
            session.flush()
            session.scalars(sa.select(Tea).where(Tea.name == "oolong")).one()
            session.commit()
            session.execute(sa.text("SELECT count(*) FROM sdk_teas WHERE name = 'matcha'"))

    trace = measure(work)
    assert names(trace) == ["INSERT sdk_teas", "SELECT sdk_teas", "COMMIT", "SELECT sdk_teas", "ROLLBACK"]
    assert natives(trace) == {"SQLAlchemy"}
    query = trace.children[-2]
    assert query.kind == "client"
    assert about(query) == {
        "db.system.name": "postgresql",
        "db.namespace": SERVER.path.strip("/"),
        "server.address": SERVER.hostname,
        "server.port": SERVER.port,
        "db.query.text": "SELECT count(*) FROM sdk_teas WHERE name = ?",
    }


@pytest.mark.parametrize("driver", ["asyncpg", "psycopg"])
def test_sqlalchemy_shows_the_same_when_it_works_with_asyncio(measure: Measure, driver: str) -> None:
    async def work() -> None:
        engine = create_async_engine(DRIVER.format(driver))
        async with AsyncSession(engine) as session:
            session.add(Tea(name=f"sencha {driver}", price=70))
            await session.commit()
            await session.execute(sa.delete(Tea).where(Tea.price == 70))
            await session.rollback()
        await engine.dispose()

    assert names(measure(work)) == ["INSERT sdk_teas", "COMMIT", "DELETE sdk_teas", "ROLLBACK"]


def test_a_query_that_fails_says_why_without_the_values(measure: Measure) -> None:
    engine = sa.create_engine(DRIVER.format("psycopg"))

    def work() -> None:
        with Session(engine) as session:
            session.add(Tea(name="oolong", price=1))
            session.commit()

    trace = measure(work)
    query = trace.step("INSERT sdk_teas")
    assert trace.failed
    assert query.failed
    assert query["error.type"] == "23505"
    assert query.message == 'duplicate key value violates unique constraint "sdk_teas_name_key"'
    assert "oolong" not in str(query)


def test_a_database_that_does_not_answer_says_which_one(measure: Measure) -> None:
    async def with_asyncpg() -> None:
        await asyncpg.connect("postgresql://127.0.0.1:1/teas")

    trace = measure(lambda: sa.create_engine("postgresql+psycopg://127.0.0.1:1/teas").connect())
    assert trace.step("wait for a connection").message == "Connection refused: 127.0.0.1:1"
    assert measure(lambda: psycopg.connect("host=127.0.0.1 port=1")).step("connect").message == (
        "Connection refused: 127.0.0.1:1"
    )
    assert measure(with_asyncpg).step("connect").message == "Connection refused: 127.0.0.1:1"
    assert measure(lambda: redis.Redis(host="127.0.0.1", port=1, retry=None).get("a")).step("GET").message == (
        "Connection refused: 127.0.0.1:1"
    )


def test_asyncpg_shows_queries_transactions_prepared_statements_and_cursors(measure: Measure) -> None:
    async def work() -> None:
        async with asyncpg.create_pool(POSTGRES, min_size=1, max_size=2) as pool, pool.acquire() as connection:
            await connection.execute("INSERT INTO sdk_teas (name, price) VALUES ('hojicha', 55)")
            await connection.fetchrow("SELECT * FROM sdk_teas WHERE name = $1", "hojicha")
            await connection.executemany("UPDATE sdk_teas SET price = $1 WHERE name = $2", [(1, "a"), (2, "b")])
            async with connection.transaction():
                ready = await connection.prepare("SELECT price FROM sdk_teas")
                await ready.fetchval()
                async for _ in connection.cursor("SELECT name FROM sdk_teas"):
                    pass

    trace = measure(work)
    assert names(trace) == [
        "INSERT sdk_teas",
        "SELECT sdk_teas",
        "UPDATE sdk_teas",
        "BEGIN",
        "SELECT sdk_teas",
        "SELECT sdk_teas",
        "SELECT sdk_teas",
        "COMMIT",
    ]
    assert natives(trace) == {"asyncpg"}
    assert about(trace.step("INSERT sdk_teas"))["db.query.text"] == "INSERT INTO sdk_teas (name, price) VALUES (?, ?)"
    assert trace.step("INSERT sdk_teas")["server.port"] == SERVER.port


def _with_psycopg() -> None:
    with psycopg.connect(POSTGRES) as connection:
        connection.execute("SELECT name FROM sdk_teas WHERE price = 55")
        connection.commit()
        # There is no transaction to end now
        connection.commit()
        with connection.transaction(), connection.cursor() as cursor:
            cursor.executemany("UPDATE sdk_teas SET price = %s WHERE id = %s", [(1, 1), (2, 2)])
            with connection.transaction(force_rollback=True):
                cursor.execute(psycopg.sql.SQL("DELETE FROM {}").format(psycopg.sql.Identifier("sdk_teas")))


async def _with_async_psycopg() -> None:
    async with await psycopg.AsyncConnection.connect(POSTGRES) as connection:
        await connection.execute("SELECT name FROM sdk_teas WHERE price = 55")
        await connection.commit()
        await connection.commit()
        async with connection.transaction(), connection.cursor() as cursor:
            await cursor.executemany("UPDATE sdk_teas SET price = %s WHERE id = %s", [(1, 1), (2, 2)])
            async with connection.transaction(force_rollback=True):
                await cursor.execute(b"DELETE FROM sdk_teas")


@pytest.mark.parametrize("work", [_with_psycopg, _with_async_psycopg])
def test_psycopg_shows_queries_and_every_kind_of_transaction(measure: Measure, work: Callable[[], Any]) -> None:
    trace = measure(work)
    assert names(trace) == [
        "SELECT sdk_teas",
        "COMMIT",
        "BEGIN",
        "UPDATE sdk_teas",
        "SAVEPOINT",
        "DELETE sdk_teas",
        "ROLLBACK TO SAVEPOINT",
        "COMMIT",
    ]
    assert not trace.failed


def test_a_query_that_waits_for_the_pool_says_so(measure: Measure) -> None:
    async def hold(pool: Any, get: str) -> None:
        async with getattr(pool, get)() as connection:
            await connection.execute("SELECT pg_sleep(0.2)")

    async def with_asyncpg() -> None:
        async with asyncpg.create_pool(POSTGRES, min_size=1, max_size=1) as pool:
            await asyncio.gather(hold(pool, "acquire"), hold(pool, "acquire"))

    async def with_psycopg() -> None:
        async with psycopg_pool.AsyncConnectionPool(POSTGRES, min_size=1, max_size=1) as pool:
            await pool.wait()
            await asyncio.gather(hold(pool, "connection"), hold(pool, "connection"))

    async def with_sqlalchemy() -> None:
        engine = create_async_engine(DRIVER.format("asyncpg"), pool_size=1, max_overflow=0)
        async with engine.connect():
            pass

        async def query() -> None:
            async with engine.connect() as connection:
                await connection.execute(sa.text("SELECT pg_sleep(0.2)"))

        await asyncio.gather(query(), query())
        await engine.dispose()

    # Making the first connection takes a while as well, but not this long
    for work in (with_asyncpg, with_psycopg, with_sqlalchemy):
        waits = [step for step in measure(work).walk() if step.name == "wait for a connection" and step.ms > 150]
        assert len(waits) == 1, work


def test_redis_shows_the_name_of_a_command_and_never_its_key(measure: Measure) -> None:
    client = redis.Redis(host=REDIS.hostname or "", port=REDIS.port or 0, db=3)
    script = client.register_script("return redis.call('GET', KEYS[1])")
    client.script_flush()

    def work() -> None:
        client.set("cart:sharon", "2 oolong")
        client.pipeline().get("cart:sharon").delete("cart:sharon").execute()
        script(keys=["cart:sharon"])
        with contextlib.suppress(redis.ResponseError):
            client.execute_command("GTE cart:sharon")

    async def work_async() -> None:
        async with redis.asyncio.Redis(host=REDIS.hostname or "", port=REDIS.port or 0, db=3) as client:
            await client.set("cart:sharon", "2 oolong")
            await client.pipeline().get("cart:sharon").delete("cart:sharon").execute()

    trace = measure(work)
    assert names(trace) == ["SET", "PIPELINE 2", "EVALSHA", "SCRIPT LOAD", "EVALSHA", "GTE"]
    assert about(trace.step("SET")) == {
        "db.system.name": "redis",
        "db.namespace": "3",
        "server.address": REDIS.hostname,
        "server.port": REDIS.port,
    }
    assert "sharon" not in str(trace)
    assert names(measure(work_async)) == ["SET", "PIPELINE 2"]


def test_the_pools_of_the_app_say_how_busy_they_are(collector: Collector) -> None:
    engine = sa.create_engine(DRIVER.format("psycopg"), pool_size=2)
    collector.clear()
    with job("work"), engine.connect(), engine.connect():
        flush()

    def busy() -> bool:
        return any(
            name == "db.client.connection.count"
            and about["db.client.connection.pool.name"] == f"{SERVER.hostname}{SERVER.path}"
            and point.as_double > 0
            for name, about, point, _ in collector.metrics
        )

    assert collector.wait_for(busy)
