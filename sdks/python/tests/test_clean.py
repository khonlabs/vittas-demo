import time
from urllib.parse import urlsplit

import pytest

from vitthas._core.clean import clean_message, clean_sql, clean_url, hide_secrets, summarize_sql


@pytest.mark.parametrize(
    ("text", "hidden"),
    [
        ("login with password=hunter2 failed", "login with password=[Redacted] failed"),
        ('{"apiKey":"sk_live_1","plan":"pro"}', '{"apiKey":[Redacted],"plan":"pro"}'),
        ("{ dbPassword: 'a b c', port: 5432 }", "{ dbPassword: [Redacted], port: 5432 }"),
        ("Authorization: Bearer eyJhbGciOi.x.y sent", "Authorization: [Redacted] sent"),
        ("GET /cb?token=abc&state=1", "GET /cb?token=[Redacted]&state=1"),
        (
            "connecting to postgres://app:s3cret@db:5432/shop",
            "connecting to postgres://app:[Redacted]@db:5432/shop",
        ),
        ("order 42 was paid", "order 42 was paid"),
        ("the token has expired", "the token has expired"),
        ("used 512 tokens, tokens: 512", "used 512 tokens, tokens: 512"),
        ("listening on http://localhost:3000/orders", "listening on http://localhost:3000/orders"),
    ],
)
def test_secrets_in_text_are_hidden(text: str, hidden: str) -> None:
    assert hide_secrets(text) == hidden


@pytest.mark.parametrize(
    ("system", "query", "shape"),
    [
        pytest.param(
            "postgresql",
            "SELECT \"e-mail\", total FROM orders WHERE name = 'O''Brien' AND total > 12.50 AND id = 0xFF",
            'SELECT "e-mail", total FROM orders WHERE name = ? AND total > ? AND id = ?',
            id="values of every kind",
        ),
        pytest.param(
            "postgresql",
            "SELECT col1 FROM table2 WHERE a = $1 AND b = $2",
            "SELECT col1 FROM table2 WHERE a = $1 AND b = $2",
            id="parameters and digits in names stay",
        ),
        pytest.param(
            "postgresql",
            "SELECT a FROM t WHERE a = %s AND b = %(name)s LIMIT 21",
            "SELECT a FROM t WHERE a = %s AND b = %(name)s LIMIT ?",
            id="parameters of Python stay",
        ),
        pytest.param(
            "sqlite",
            "SELECT a FROM t WHERE a = ?1 AND b = :name AND c = @p1",
            "SELECT a FROM t WHERE a = ?1 AND b = :name AND c = @p1",
            id="parameters of SQLite and SQL Server stay",
        ),
        pytest.param(
            "postgresql",
            "SELECT $body$it's secret$body$, E'a\\'secret', $$secret$$",
            "SELECT ?, ?, ?",
            id="dollar quotes and escapes",
        ),
        pytest.param(
            "mysql",
            "SELECT `id` FROM t WHERE a = \"secret\" AND b = 'it\\'s secret'",
            "SELECT `id` FROM t WHERE a = ? AND b = ?",
            id="double quotes and backslashes in MySQL",
        ),
        pytest.param(
            "postgresql",
            "SELECT 1 /* user=somchai */ -- secret\n FROM t WHERE a = 'secret",
            "SELECT ? FROM t WHERE a = ?",
            id="comments and text without an end",
        ),
        pytest.param("mysql", "SELECT 1 # user=somchai\n FROM t", "SELECT ? FROM t", id="comments of MySQL"),
        pytest.param("postgresql", "SELECT data #> $1 FROM t", "SELECT data #> $1 FROM t", id="JSON operators"),
        pytest.param("postgresql", "SELECT ชื่อ1 FROM t", "SELECT ชื่อ1 FROM t", id="names that are not in English"),
    ],
)
def test_queries_keep_only_their_shape(system: str, query: str, shape: str) -> None:
    assert clean_sql(query, system) == shape


@pytest.mark.parametrize(
    "query",
    [
        "INSERT INTO t VALUES " + "('x''y', 1), " * 50_000,
        "SELECT " + "/*" * 8_000,
        "SELECT " + "$a$ " * 4_000,
        "SELECT '" + "''" * 8_000 + "\\" * 300,
    ],
)
def test_a_very_long_query_does_not_hold_up_the_app(query: str) -> None:
    started_at = time.perf_counter()
    clean_sql(query, "postgresql")
    assert time.perf_counter() - started_at < 1


@pytest.mark.parametrize(
    ("query", "summary"),
    [
        ('select * from public."orders" where id = ?', "SELECT orders"),
        ("INSERT INTO orders (id) VALUES (?)", "INSERT orders"),
        ("UPDATE ONLY orders SET a = ?", "UPDATE orders"),
        ("CREATE TABLE IF NOT EXISTS orders (id int)", "CREATE orders"),
        ("SELECT EXTRACT(HOUR FROM created_at) FROM orders", "SELECT orders"),
        ("BEGIN", "BEGIN"),
        ("", ""),
    ],
)
def test_queries_have_a_short_name(query: str, summary: str) -> None:
    assert summarize_sql(query) == summary


@pytest.mark.parametrize(
    ("address", "cleaned"),
    [
        ("https://api.bank.com/charges/tok_9f8e7d6c5b4a?key=secret", "https://api.bank.com/charges/:id"),
        ("https://user:secret@api.bank.com/v1/orders/42", "https://api.bank.com/v1/orders/:id"),
        ("http://localhost:8080", "http://localhost:8080"),
    ],
)
def test_addresses_lose_their_ids_and_their_query(address: str, cleaned: str) -> None:
    assert clean_url(urlsplit(address)).url == cleaned


@pytest.mark.parametrize(
    ("message", "cleaned"),
    [
        (
            "Client error '402 Payment Required' for url 'https://api.bank.com/charges/42?key=secret'",
            "Client error '402 Payment Required' for url 'https://api.bank.com/charges/:id'",
        ),
        (
            "HTTPConnectionPool(host='bank', port=80): Max retries exceeded with url: /charges/42?key=1 (Caused by x)",
            "HTTPConnectionPool(host='bank', port=80): Max retries exceeded with url: /charges/:id (Caused by x)",
        ),
        ("wrong password=hunter2", "wrong password=[Redacted]"),
    ],
)
def test_messages_of_exceptions_lose_what_is_in_their_addresses(message: str, cleaned: str) -> None:
    assert clean_message(message) == cleaned
