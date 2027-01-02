"""Which lines of the log Vittas gets, and what is in them."""

import io
import logging
from collections.abc import Callable, Iterator
from typing import Any

import pytest
import structlog
from collector import Collector, Line

from vittas import flush, job, start


@pytest.fixture(scope="module", autouse=True)
def _started(collector: Collector) -> Iterator[None]:
    start(service="shop", endpoint=collector.endpoint, api_key="key")
    handler = logging.StreamHandler(io.StringIO())
    log.addHandler(handler)
    log.setLevel(logging.INFO)
    yield
    log.removeHandler(handler)


log = logging.getLogger("shop")
Write = Callable[[Callable[[], Any]], list[Line]]


@pytest.fixture
def write(collector: Collector) -> Write:
    """Writes to the log in a job, and gives the lines that arrived."""

    def run(work: Callable[[], Any]) -> list[Line]:
        flush()
        collector.clear()
        with job("work"):
            work()
        flush()
        return list(collector.lines)

    return run


def test_a_line_belongs_to_the_step_that_wrote_it(write: Write, collector: Collector) -> None:
    (line,) = write(lambda: log.warning("Only %s left", 2, extra={"tea": "oolong", "weight": 1.5}))
    (work,) = collector.traces()
    assert (line.trace, line.span) == (work.trace, work.id)
    assert (line.level, line.message, line.logger) == ("warn", "Only 2 left", "shop")
    assert line.attributes == {"tea": "oolong", "weight": 1.5}
    assert line.resource["service.name"] == "shop"


def test_secrets_are_hidden_in_the_message_and_in_the_values(write: Write) -> None:
    (line,) = write(
        lambda: log.info(
            "Connecting to postgres://shop:hunter2@db/shop with token=abc123",
            extra={"api_key": "abc123", "user": {"name": "sharon", "password": "hunter2"}},
        )
    )
    assert line.message == "Connecting to postgres://shop:[Redacted]@db/shop with token=[Redacted]"
    assert line.attributes["api_key"] == "[Redacted]"
    assert "hunter2" not in str(line)
    assert "abc123" not in str(line)


FAILED_QUERY = "Failed query: insert into users values ($1)\nparams: ada@example.com"


def test_an_error_that_is_only_text_shows_no_values_of_the_database(write: Write) -> None:
    (line,) = write(lambda: log.error(FAILED_QUERY, extra={"error": FAILED_QUERY, "tried": [FAILED_QUERY]}))
    shape = "Failed query: insert into users values ($1)"
    assert line.message == shape
    assert line.attributes == {"error": shape, "tried": [shape]}


def test_an_email_is_hidden_in_a_line_about_an_error_and_stays_in_others(write: Write) -> None:
    failed, sent = write(lambda: (log.error("no mail to ada@tea.example"), log.info("mail to ada@tea.example")))
    assert (failed.message, sent.message) == ("no mail to ?", "mail to ada@tea.example")


def test_a_line_that_is_no_error_stays_as_the_app_wrote_it(write: Write) -> None:
    (line,) = write(lambda: log.warning("Slow query\nparams: %s", "https://tea.example/orders/12345?page=2"))
    assert line.message == "Slow query\nparams: https://tea.example/orders/12345?page=2"


def test_the_stack_of_an_exception_stays_whole_next_to_an_error(write: Write) -> None:
    def fail() -> None:
        try:
            raise ValueError("no tea")
        except ValueError:
            log.exception("It broke")

    (line,) = write(fail)
    assert line.attributes["exception.message"] == "no tea"
    assert ".fail\nValueError: no tea" in line.attributes["exception.stacktrace"]


def test_a_secret_is_hidden_whatever_kind_of_value_it_is(write: Write) -> None:
    (line,) = write(lambda: log.info("here", extra={"pin_token": 1234, "password": ["a", "b"], "max_tokens": 50}))
    assert line.attributes == {"pin_token": "[Redacted]", "password": "[Redacted]", "max_tokens": 50}


def test_the_path_in_a_line_of_django_shows_nobody(write: Write) -> None:
    line = write(lambda: logging.getLogger("django.request").warning("Not Found: %s", "/users/ada@shop.test/"))[0]
    assert line.message == "Not Found: /users/:id/"


@pytest.mark.parametrize(
    ("logger", "level", "text", "values", "shown"),
    [
        (
            "django.security.csrf",
            logging.WARNING,
            "Forbidden (%s): %s",
            ("CSRF cookie not set.", "/reset/c2VjcmV0-9d1/ada lovelace@x"),
            "Forbidden (CSRF cookie not set.): /reset/:id/:id",
        ),
        (
            "gunicorn.error",
            logging.ERROR,
            "Error handling request %s %s",
            ("GET", "/orders/ada@example.com?email=ada@example.com"),
            "Error handling request GET /orders/:id",
        ),
        (
            "gunicorn.error",
            logging.WARNING,
            "Invalid request from ip=10.0.0.7: Invalid HTTP Header: 'ada@example.com'",
            (),
            "Invalid request: Invalid HTTP Header",
        ),
        (
            "httpx",
            logging.INFO,
            'HTTP Request: %s %s "%s %d %s"',
            ("GET", "https://api.example.com/users/ada@example.com?key=1", "HTTP/1.1", 200, "OK"),
            'HTTP Request: GET https://api.example.com/users/:id "HTTP/1.1 200 OK"',
        ),
        (
            "urllib3.connectionpool",
            logging.WARNING,
            "Retrying (%r) after connection broken by '%r': %s",
            (2, ValueError("no answer from https://ada@example.com/a?b=c"), "/v1/teas?name=ada"),
            "Retrying (2) after connection broken by ''ValueError: no answer from https://example.com/a'': /v1/teas",
        ),
        (
            "celery.app.trace",
            logging.ERROR,
            "Task %(name)s[%(id)s] %(description)s: %(exc)s",
            {"name": "pay", "id": "1", "description": "raised unexpected", "exc": "ValueError('ada@example.com')"},
            "Task pay[1] raised unexpected: ValueError",
        ),
        (
            "celery.app.trace",
            logging.INFO,
            "Task %(name)s[%(id)s] succeeded in %(runtime)ss: %(return_value)s",
            {"name": "pay", "id": "1", "runtime": 0.5, "return_value": "'ada@example.com'"},
            "Task pay[1] succeeded in 0.5s: ?",
        ),
        ("uvicorn.error", logging.INFO, "Uvicorn running on %s", ("http://0.0.0.0:8000",), None),
        # An app can use this name for its own lines
        ("django", logging.INFO, "Told %s", ("ada@example.com about /orders/12345678?page=2",), None),
    ],
)
def test_a_line_that_a_library_writes_shows_no_values(
    write: Write, logger: str, level: int, text: str, values: Any, shown: str | None
) -> None:
    library = logging.getLogger(logger)
    handler = logging.StreamHandler(io.StringIO())
    library.addHandler(handler)
    before = library.level
    library.setLevel(logging.INFO)
    try:
        # A map in the place of the values has names in the text
        (line,) = write(lambda: library.log(level, text, *(values if isinstance(values, tuple) else (values,))))
    finally:
        library.removeHandler(handler)
        library.setLevel(before)
    assert line.message == (shown or text % values)


def test_the_path_in_a_line_of_flask_shows_nobody_whatever_the_method_is(write: Write) -> None:
    (line,) = write(lambda: log.error("Exception on %s [%s]", "/orders/ada@example.com", "M-SEARCH"))
    assert line.message == "Exception on /orders/:id [M-SEARCH]"


def test_a_line_whose_values_do_not_fit_is_still_sent(write: Write, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(logging, "raiseExceptions", False)
    (line,) = write(lambda: log.info("%s and %s", *["tea"]))
    assert line.message == "%s and %s"


def test_a_line_shows_the_app_as_the_place_that_wrote_it(write: Write) -> None:
    said = io.StringIO()
    handler = logging.StreamHandler(said)
    handler.setFormatter(logging.Formatter("%(filename)s %(funcName)s"))
    log.addHandler(handler)

    def work() -> None:
        log.info("here")

    write(work)
    log.removeHandler(handler)
    assert said.getvalue() == "test_logs.py work\n"


def test_a_line_that_goes_from_logging_to_loguru_is_sent_once(write: Write) -> None:
    from loguru import logger

    class Intercept(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            logger.opt(exception=record.exc_info).log(record.levelname, record.getMessage())

    logger.remove()
    said = io.StringIO()
    logger.add(said, format="{message}")
    intercept = Intercept()
    log.addHandler(intercept)
    lines = write(lambda: log.warning("only once"))
    log.removeHandler(intercept)
    assert [line.message for line in lines] == ["only once"]
    assert said.getvalue() == "only once\n"


def test_what_a_place_of_loguru_leaves_out_is_not_sent(write: Write) -> None:
    from loguru import logger

    logger.remove()
    logger.add(io.StringIO(), filter=lambda record: "private" not in record["message"])
    lines = write(lambda: (logger.info("private matters"), logger.info("open matters")))
    assert [line.message for line in lines] == ["open matters"]


def test_an_exception_comes_with_its_line_and_does_not_make_the_job_fail(write: Write, collector: Collector) -> None:
    def work() -> None:
        try:
            raise ValueError("no tea")
        except ValueError:
            log.exception("Could not brew")

    (line,) = write(work)
    assert (line.level, line.message) == ("error", "Could not brew")
    assert line.attributes["exception.type"] == "ValueError"
    assert line.attributes["exception.message"] == "no tea"
    assert "in test_an_exception_comes" in line.attributes["exception.stacktrace"]
    assert not collector.traces()[0].failed


def test_only_lines_that_the_app_writes_are_sent(write: Write) -> None:
    def work() -> None:
        log.debug("too detailed")
        logging.getLogger("uvicorn.access").warning("GET /?token=secret")
        log.info("this one")

    assert [line.message for line in write(work)] == ["this one"]


@pytest.mark.parametrize("place", ["logger", "handler"])
def test_a_filter_of_the_app_decides_before_we_do(write: Write, place: str) -> None:
    def hide(record: logging.LogRecord) -> bool:
        record.msg = str(record.msg).replace("sharon", "someone")
        return "nothing" not in record.msg

    # As most apps have it, and unlike the logger that pytest reads
    log.propagate = False
    filtered = log if place == "logger" else log.handlers[0]
    filtered.addFilter(hide)
    lines = write(lambda: (log.info("tea for sharon"), log.info("nothing to say")))
    filtered.removeFilter(hide)
    log.propagate = True
    assert [line.message for line in lines] == ["tea for someone"]


def test_a_line_that_a_handler_writes_while_it_handles_another_one_does_not_take_its_place(write: Write) -> None:
    class Chatty(logging.Handler):
        def emit(self, record: logging.LogRecord) -> None:
            logging.getLogger("other").warning("sending a line")

    chatty = Chatty()
    log.handlers.insert(0, chatty)
    (line,) = write(lambda: log.info("tea is ready"))
    log.removeHandler(chatty)
    assert line.message == "tea is ready"


def test_a_long_message_is_cut(write: Write) -> None:
    (line,) = write(lambda: log.info("a" * 10_000))
    assert len(line.message) == 8_192


def test_a_line_keeps_a_part_of_a_large_object(write: Write) -> None:
    (line,) = write(lambda: log.info("the bank answered", extra={"rows": ["a" * 1_000] * 100, "page": "b" * 40_000}))
    assert line.attributes["rows"] == ["a" * 1_000] * 17
    (line,) = write(lambda: log.info("the bank answered", extra={"page": "b" * 40_000}))
    assert line.attributes["page"] == "b" * 8_192


def test_what_an_app_logs_that_cannot_be_read_costs_only_that_value(write: Write) -> None:
    class Odd:
        def __str__(self) -> str:
            raise RuntimeError("cannot say")

    (line,) = write(lambda: log.info("here", extra={"odd": Odd(), "fine": 1}))
    assert line.attributes == {"fine": 1}


def test_structlog_keeps_its_values(write: Write) -> None:
    structlog.configure(
        processors=[structlog.stdlib.add_log_level, structlog.processors.JSONRenderer()],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
    )
    (line,) = write(lambda: structlog.get_logger("shop").warning("Sold out", tea="oolong", token="abc"))
    structlog.reset_defaults()
    assert (line.message, line.level) == ("Sold out", "warn")
    assert line.attributes == {"tea": "oolong", "token": "[Redacted]"}


def test_loguru_is_read_also_after_the_app_set_it_up_again(write: Write) -> None:
    from loguru import logger

    logger.remove()
    said = io.StringIO()
    logger.add(said, format="{message}", level="INFO")
    logger.add(io.StringIO(), level="INFO")

    (line,) = write(lambda: (logger.debug("no"), logger.bind(tea="oolong").warning("Sold {}", "out")))
    assert (line.message, line.level, line.attributes) == ("Sold out", "warn", {"tea": "oolong"})
    assert said.getvalue() == "Sold out\n"
