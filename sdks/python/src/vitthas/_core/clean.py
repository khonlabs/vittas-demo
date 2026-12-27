"""Takes values out of text before it leaves the app, and keeps the shape of the text."""

import functools
import re
from typing import NamedTuple
from urllib.parse import SplitResult, urlsplit

HIDDEN = "[Redacted]"

# Names of things that nobody else may read, whatever comes before or after them, such as DB_PASSWORD or x-api-key
_SECRET = r"(?:pass(?:word|wd|phrase)|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential)"
_SECRET_NAME = re.compile(_SECRET, re.IGNORECASE)
# `password: 'x'`, `"apiKey":"x"`, `token=x` and `Authorization: Bearer x`
_SECRET_IN_TEXT = re.compile(
    rf"\b([\w-]*{_SECRET}[\w-]*[\"']?\s*[:=]\s*)"
    r"(?:\"[^\"]*\"|'[^']*'|(?:Bearer|Basic)\s+\S+|[^\s,;&)}\]]+)",
    re.IGNORECASE,
)
# `tokens: 512` counts something
_COUNT = re.compile(r"tokens[\"']?\s*[:=]\s*\d+$", re.IGNORECASE)
# The password in an address, such as `postgres://user:password@db`
_PASSWORD_IN_URL = re.compile(r"(\w+://[^\s:/@]*:)[^\s/@]+@")


def is_secret(name: str) -> bool:
    """Says whether a value with this name must not be sent."""
    return _SECRET_NAME.search(name) is not None


def hide_secrets(text: str) -> str:
    """Hides what is named like a secret in text that people wrote for themselves. It cannot know about the rest."""

    def hide(found: re.Match[str]) -> str:
        return found[0] if _COUNT.search(found[0]) else found[1] + HIDDEN

    return _SECRET_IN_TEXT.sub(hide, _PASSWORD_IN_URL.sub(rf"\1{HIDDEN}@", text))


class Address(NamedTuple):
    """What is left of a URL without its query, its user and the ids in its path."""

    url: str
    """Such as `https://api.bank.com/charges/:id`."""
    target: str
    """The same without the scheme."""


def _is_variable(segment: str) -> bool:
    """Parts of a path that are ids or keys, such as `/bot<token>/sendMessage`."""
    if len(segment) >= 32:
        return True
    digits = sum(letter.isdigit() for letter in segment)
    return digits > 0 and (digits == len(segment) or len(segment) >= 8)


def clean_path(path: str) -> str:
    return "/".join(":id" if _is_variable(segment) else segment for segment in path.split("/"))


def clean_url(address: SplitResult) -> Address:
    """Keeps only the shape of the path, because addresses of external services often contain keys."""
    # The part before `@` is a user and a password
    target = address.netloc.rpartition("@")[2] + clean_path(address.path)
    return Address(f"{address.scheme}://{target}", target)


_URL_IN_TEXT = re.compile(r"\bhttps?://[^\s\"'<>]+")
# How urllib3 says which page it wanted, in the middle of its message
_PATH_IN_TEXT = re.compile(r"(?<=with url: )/\S*")


def clean_message(text: str) -> str:
    """Hides secrets in the message of an exception, and cleans the addresses in it."""

    def clean(found: re.Match[str]) -> str:
        trimmed = found[0].rstrip(".,:;)")
        try:
            return clean_url(urlsplit(trimmed)).url + found[0][len(trimmed) :]
        except ValueError:
            return HIDDEN

    text = _URL_IN_TEXT.sub(clean, text)
    text = _PATH_IN_TEXT.sub(lambda found: clean_path(found[0].partition("?")[0]), text)
    return hide_secrets(text)


# Longer text is an insert of many rows, or has a file in it. The rest would only cost time, and is not kept anyway.
_MAX_SQL = 16_384

# Read from left to right in one pass, so quotes inside text are not misread. Text without an end goes to the end of
# the query, because the query was cut or mistyped. `*+` never goes back, so no query can take long.
_NAME = r"[\w\x80-\U0010ffff]++|[$?:@]\w++|\"[^\"]*+(?:\"|\Z)|`[^`]*+(?:`|\Z)"
_NUMBER = r"0x[\da-f]++|\d++(?:\.\d++)?(?:e[+-]?\d++)?"
_STANDARD_SQL = re.compile(
    r"(?P<space>(?:\s++|--[^\n]*+|/\*.*?(?:\*/|\Z))+)"
    r"|(?P<value>'[^']*+(?:''[^']*+)*+(?:'|\Z)"
    r"|e'[^'\\]*+(?:(?:''|\\.)[^'\\]*+)*+(?:'|\Z)"
    r"|\$(?P<tag>\w*)\$.*?(?:\$(?P=tag)\$|\Z)"
    rf"|{_NUMBER})"
    rf"|{_NAME}",
    re.IGNORECASE | re.DOTALL,
)
_MYSQL = re.compile(
    r"(?P<space>(?:\s++|(?:--|\#)[^\n]*+|/\*.*?(?:\*/|\Z))+)"
    r"|(?P<value>'[^'\\]*+(?:(?:''|\\.)[^'\\]*+)*+(?:'|\Z)"
    r"|\"[^\"\\]*+(?:(?:\"\"|\\.)[^\"\\]*+)*+(?:\"|\Z)"
    rf"|{_NUMBER})"
    rf"|{_NAME}",
    re.IGNORECASE | re.DOTALL,
)


def _shape(found: re.Match[str]) -> str:
    match found.lastgroup:
        case "space":
            return " "
        case "value" | "tag":
            return "?"
        case _:
            return found[0]


# An app sends the same few queries again and again, because their values are apart from the text
@functools.lru_cache(maxsize=512)
def clean_sql(query: str, system: str) -> str:
    """Replaces every value in a query with `?`, leaving only its shape.
    Comments are removed because apps often put data in them."""
    return (_MYSQL if system == "mysql" else _STANDARD_SQL).sub(_shape, query[:_MAX_SQL]).strip(" ")


_OPERATION = re.compile(r"\W*(\w+)")
# `EXTRACT(HOUR FROM created_at)` uses the word FROM with a column name
_FROM_IN_FUNCTION = re.compile(r"\b(?:extract|substring|trim|overlay)\s*\([^()]*\)", re.IGNORECASE)
_TABLE = re.compile(
    r"\b(?:from|into|update|join|table)\s+(?:only\s+|if\s+(?:not\s+)?exists\s+)?([\w.\"`]+)", re.IGNORECASE
)


@functools.lru_cache(maxsize=512)
def summarize_sql(query: str) -> str:
    """The short name of a query, such as `SELECT orders`."""
    words = []
    if operation := _OPERATION.match(query):
        words.append(operation[1].upper())
    if table := _TABLE.search(_FROM_IN_FUNCTION.sub("", query)):
        words.append(re.sub(r"[\"`]", "", table[1]).rpartition(".")[2])
    return " ".join(words)
