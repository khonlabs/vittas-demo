import json
import time
import tracemalloc
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from vittas._core.clean import clean_message, clean_path, clean_sql, clean_url, hide_secrets, summarize_sql
from vittas._core.database import database_of

# What every SDK cleans in the same way
SHARED = json.loads((Path(__file__).parents[2] / "cleaning.json").read_text())


@pytest.mark.parametrize(("text", "hidden"), SHARED["text"])
def test_secrets_in_text_are_hidden(text: str, hidden: str) -> None:
    assert hide_secrets(text) == hidden


@pytest.mark.parametrize(("message", "cleaned"), SHARED["errors"])
def test_errors_lose_values_and_emails(message: str, cleaned: str) -> None:
    assert clean_message(message) == cleaned


@pytest.mark.parametrize(("path", "shape"), SHARED["paths"])
def test_paths_lose_their_ids(path: str, shape: str) -> None:
    assert clean_path(path) == shape


@pytest.mark.parametrize(
    "part",
    [
        *("a-", "token", "token=", "token: [", "token: {'a'", "password='", "a:", "://", "x://a:b", "x://a@", "'", " "),
        *("Duplicate entry '", "Incorrect ", "value: '", "invalid input value for ", 'out of range: "', '"'),
        *(
            'token=\\"',
            "token=[\\",
            "\\",
            "Value ",
            'for column "',
            'key violation: "',
            "dup key: {",
            "syntax to use near '",
            "[Errno 2] No such file: '",
            "[Errno 2] No such file: 'a/",
            "[Errno 2] No such file: 'a.a",
            "Signature ",
            "http://a/'",
            "/a'",
            "(1, '\\\\'",
            "expected in '",
        ),
        *SHARED["repeated"],
        *("duplicate key value is (", "invalid input for query argument $1 ", "\n", "\n params", "/", "http://a/"),
    ],
)
def test_text_that_someone_else_wrote_does_not_hold_up_the_app(part: str) -> None:
    """Anyone can ask for a long address, and it ends up in the log and in exceptions."""
    text = part * (1_000_000 // len(part))
    started_at = time.perf_counter()
    clean_message(text)
    clean_path(text)
    # Cleaned once, this takes about 2 ms. What takes longer with each repetition takes seconds.
    assert time.perf_counter() - started_at < 0.2


def test_a_secret_is_hidden_also_where_the_text_was_cut() -> None:
    assert hide_secrets("a" * 16_300 + " password='hun ter2" + "2" * 1_000) == "a" * 8_192
    assert hide_secrets("password='hun ter2") == "password=[Redacted]"
    assert clean_message("Duplicate entry 'ada@example") == "Duplicate entry '?'"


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
        pytest.param("mysql", "INSERT INTO t VALUES ('secret\\", "INSERT INTO t VALUES (?", id="cut after a backslash"),
        pytest.param("postgresql", "INSERT INTO t VALUES (E'secret\\", "INSERT INTO t VALUES (?", id="cut in E text"),
        pytest.param(
            "mariadb",
            "SELECT `id` FROM t WHERE a = \"secret\" AND b = 'it\\'s secret'",
            "SELECT `id` FROM t WHERE a = ? AND b = ?",
            id="the same in MariaDB",
        ),
        pytest.param(
            "clickhouse",
            "SELECT id FROM t WHERE a = 'it\\'s secret' AND b = 'secret'",
            "SELECT id FROM t WHERE a = ? AND b = ?",
            id="backslashes in ClickHouse",
        ),
        pytest.param("postgresql", "SELECT 1_000_4242, 0b1010, 1.5e-3", "SELECT ?, ?, ?", id="ways to write numbers"),
        pytest.param("postgresql", "SELECT a /* by /* the */ jane */ FROM t", "SELECT a", id="a comment in a comment"),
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


def test_long_queries_do_not_stay_in_memory() -> None:
    database = database_of("Django ORM", "postgresql", "shop", "db", 5432)
    tracemalloc.start()
    for number in range(20):
        database.query(f"INSERT INTO orders VALUES ({number}, " + "%s, " * 100_000)
    kept, _ = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert kept < 20 * 3 * 16_384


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
        ("'ada' is not a valid Order.Status", "? is not a valid Order.Status"),
        ("'ada' does not appear to be an IPv4 or IPv6 address", "? does not appear to be an IPv4 or IPv6 address"),
        ("Expected 4 octets in 'ada'", "Expected 4 octets in ?"),
        ("Only decimal digits permitted in 'ada' in '1.2.3.ada'", "Only decimal digits permitted in ?"),
        ("Invalid literal for Fraction: 'ada'", "Invalid literal for Fraction: ?"),
        ("'No time zone found with key Asia/Ada'", "'No time zone found with key ?"),
        ("Signature b'c2VjcmV0' does not match", "Signature ? does not match"),
        ("'ada' is not in list", "? is not in list"),
        ("unknown encoding: ada", "unknown encoding: ?"),
        (
            "[Errno 2] No such file or directory: '/uploads/ada@example.com/my letter.pdf'",
            "[Errno 2] No such file or directory: '/uploads/:id/:file.pdf'",
        ),
        (
            "[Errno 2] No such file or directory: 'a/ada.txt' -> 'b/ada'",
            "[Errno 2] No such file or directory: 'a/:file.txt' -> 'b/:file'",
        ),
        ("[Errno 2] No such file or directory: 'a/ada.tx", "[Errno 2] No such file or directory: 'a/:file.tx'"),
        (
            r"""(1062, 'Duplicate entry \'Ada "Dee" O\\\'Brien, 081\' for key \'users.name\'')""",
            "(1062, 'Duplicate entry '?' for key 'users.name'')",
        ),
        ("No answer from http://a.b/people/O'Brien?email=ada", "No answer from http://a.b/people/O'Brien"),
        ("No answer from 'http://a.b/people'", "No answer from 'http://a.b/people'"),
        ("url /people/O'Brien?email=ada", "url /people/O'Brien"),
        ("[Errno 111] Connection refused", "[Errno 111] Connection refused"),
        (
            "invalid input for query argument $1: 'ada@example.com' (invalid UUID 'ada@example.com')",
            "invalid input for query argument $1: ?",
        ),
        ("Field 'id' expected a number but got 'ada@example.com'.", "Field 'id' expected a number but got ?"),
        (
            "(psycopg.errors.UniqueViolation) duplicate key\nDETAIL:  Key (email)=(ada).\n[SQL: INSERT INTO users]",
            "(psycopg.errors.UniqueViolation) duplicate key",
        ),
    ],
)
def test_messages_of_exceptions_lose_what_is_in_their_addresses(message: str, cleaned: str) -> None:
    assert clean_message(message) == cleaned
