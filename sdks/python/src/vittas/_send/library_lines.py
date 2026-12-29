"""Lines that a library writes into the log of the app. Nobody chose what is on them, so they show no values.

What the app writes itself stays the way it is, because there someone decided what to say."""

import logging
import re

from vittas._core.clean import clean_message, clean_path

_LIBRARIES = re.compile(
    r"(?:aiohttp|celery|channels|daphne|django|granian|gunicorn|httpx|hypercorn|kombu|urllib3|uvicorn)(?:\.|$)"
)
# Apps also use the name `django` for lines of their own, so only what is below it is from Django
_OF_APPS = {"django"}

# Gunicorn says who sent something that is no request, and repeats what it was
_NO_REQUEST = re.compile(r"(Invalid request) from ip=\S*(: [^:\n]*+).*", re.DOTALL)
_PATH = re.compile(r"(?<!\S)/\S*+")


def is_from_library(logger: str) -> bool:
    return logger not in _OF_APPS and _LIBRARIES.match(logger) is not None


def _shape_of(value: object) -> object:
    if isinstance(value, BaseException):
        return f"{type(value).__name__}: {clean_message(str(value))}"
    # Here it still has a beginning and an end, also when there is a space in it
    return clean_path(value.partition("?")[0]) if isinstance(value, str) and value[:1] == "/" else value


def text_of(record: logging.LogRecord) -> str:
    args = record.args
    if isinstance(args, tuple):
        return str(record.msg) % tuple(map(_shape_of, args)) if args else str(record.msg)
    if record.name == "celery.app.trace" and isinstance(args, dict):
        # The exception is next to the line, where it is clean. What a task returns is as private as its arguments.
        failed = str(args.get("exc")).partition("(")[0]
        return str(record.msg) % {**args, "exc": failed, "return_value": "?"}
    return record.getMessage()


def clean_text(text: str) -> str:
    text = _NO_REQUEST.sub(r"\1\2", clean_message(text))
    return _PATH.sub(lambda found: clean_path(found[0].partition("?")[0]), text)
