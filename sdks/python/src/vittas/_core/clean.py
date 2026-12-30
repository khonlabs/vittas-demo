"""Takes values out of text before it leaves the app, and keeps the shape of the text."""

import re
from typing import NamedTuple
from urllib.parse import SplitResult, urlsplit

HIDDEN = "[Redacted]"
# Longer text is a payload that someone wrote down whole. Vittas keeps no more of it either.
MAX_TEXT = 8_192

# Anyone can ask for a long address, which then ends up in a message. So the time of every pattern here has to grow with
# the length of the text and not faster. `*+` keeps what it has read, and never tries again with less.

# Names of things that nobody else may read, whatever comes before or after them, such as DB_PASSWORD or x-api-key
_SECRET = (
    r"(?:pass(?:word|wd|phrase)|pwd|secret|token|authorization|cookie|credential"
    r"|(?:api|private|access|account)[-_]?key)"
)
_SECRET_NAME = re.compile(_SECRET, re.IGNORECASE)
# Much faster to look for than the pattern, and most text has none of them
_HINTS = ("pass", "pwd", "secret", "token", "authorization", "cookie", "key", "credential")
# `password: `, `"apiKey":`, `\"apiKey\":`, `token=`, `'token' => ` and `[token] => `. In YAML, a name with nothing
# behind it has other names in the lines below.
_BEFORE_SECRET = re.compile(
    rf"(?<![\w-])(?=[\w-]*?{_SECRET})(?P<name>[\w-]++)\\*+[\"']?+\]?+\s*+(?P<sign>=>|[:=])"
    r"(?:\s*+(?=[\[{(\"'\\])|[^\S\n]*+)",
    re.IGNORECASE,
)
# The rest of a header is its value
_HEADER = re.compile(r"(?:authorization|cookies?)$", re.IGNORECASE)
_REST_OF_LINE = re.compile(r"[^\r\n]*+")
# Text without an end was cut, so all of it belongs to the value
_QUOTED = (
    r"\"(?:[^\"\\]++|\\.)*+(?:\"|\\?\Z)|'(?:[^'\\]++|\\.)*+(?:'|\\?\Z)"
    # `\"x\"` is JSON inside of other text. A quote with more backslashes in front of it belongs to the value.
    r"|(?<!\\)(?P<quote>\\++[\"'])(?s:.*?)(?:(?<!\\)(?P=quote)|\Z)"
)
_IN_QUOTES = re.compile(_QUOTED, re.DOTALL)
_BRACKET = re.compile(rf"{_QUOTED}|(?P<opens>[\[{{(])|[\]}})]", re.DOTALL)
_WORD = re.compile(r"(?:Bearer|Basic)\s++\S++|[^\s,;&)}\]]*+", re.IGNORECASE)
# In a connection string such as `Server=db;Password=a b, c;Database=shop`, a value goes on to the next semicolon, and
# the last one to the end of the line. What has a colon and a space in it is a sentence.
_BEFORE_ANOTHER = re.compile(r"(?:[^;\n\":]|:(?! )){0,300}+(?=;\s?\w[\w ]{0,40}=)")
_AFTER_ANOTHER = re.compile(r";\s?[\w ]*+\Z")
_REST_OF_PART = re.compile(r"(?:[^;\n\":]++|:(?! ))*+(?=[;\n\"]|\Z)")
# A signed or an encrypted token says who someone is, whatever it is called. The first part is always JSON.
_WEB_TOKEN = re.compile(r"(?<![\w-])eyJ[\w-]{12,}+\.[\w-]*+\.[\w-]*+(?:\.[\w-]++){0,2}+")
# Who opens an address, such as `postgres://user:password@db`. The name of a user in front of a password can stay.
# A password can have an @ or a / in it, and a number in front of a / is a port.
_USER_IN_URL = re.compile(
    r"://(?:((?:[^\s:/@\"'<>]*+:)?)[^\s/\"'<>]*|([^\s:/@\"'<>]*+:)\d*+[^\s/\"'<>][^\s\"'<>]{0,200})@"
)


def is_secret(name: str) -> bool:
    """Says whether a value with this name must not be sent."""
    return _SECRET_NAME.search(name) is not None


def _end_of_brackets(text: str, start: int) -> int:
    depth = 0
    for found in _BRACKET.finditer(text, start):
        if found["opens"]:
            depth += 1
        elif len(found[0]) == 1:
            depth -= 1
            if depth == 0:
                return found.end()
    return len(text)


def _end_of_value(text: str, before: re.Match[str]) -> int:
    start = before.end()
    if text.startswith(("[", "{", "("), start):
        return _end_of_brackets(text, start)
    if quoted := _IN_QUOTES.match(text, start):
        return quoted.end()
    if before["sign"] == "=":
        if value := _BEFORE_ANOTHER.match(text, start):
            return value.end()
        # Only what is near, or a long text would be read again for each name in it
        if _AFTER_ANOTHER.search(text[max(before.start() - 40, 0) : before.end("name")]) and (
            value := _REST_OF_PART.match(text, start)
        ):
            return value.end()
    is_header = before["sign"] == ":" and _HEADER.search(before["name"])
    value = (_REST_OF_LINE if is_header else _WORD).match(text, start)
    return value.end() if value else start


def hide_secrets(text: str, limit: int = MAX_TEXT) -> str:
    """Hides what is named like a secret in text that people wrote for themselves. It cannot know about the rest.
    Long text is cut first, because cleaning what is not sent would only hold up the app."""
    text = _USER_IN_URL.sub(rf"://\1\2{HIDDEN}@", text[: 2 * limit])
    return _WEB_TOKEN.sub(HIDDEN, _hide_named(text))[:limit]


def _hide_named(text: str) -> str:
    lower = text.lower()
    if not any(hint in lower for hint in _HINTS):
        return text
    parts: list[str] = []
    done = 0
    while before := _BEFORE_SECRET.search(text, done):
        start, end = before.end(), _end_of_value(text, before)
        value = text[start:end]
        # `max_tokens: 512` counts something
        is_count = value.isdigit() and before["name"].lower().endswith("tokens")
        parts += text[done:start], HIDDEN if value and not is_count else value
        done = end
    return "".join([*parts, text[done:]])


class Address(NamedTuple):
    """What is left of a URL without its query, its user and the ids in its path."""

    url: str
    """Such as `https://api.bank.com/charges/:id`."""
    target: str
    """The same without the scheme."""


def _is_variable(segment: str) -> bool:
    """Parts of a path that are ids, keys or people, such as `/bot<token>/sendMessage`."""
    if len(segment) >= 32 or "@" in segment:
        return True
    # Most are words, and every request has some
    digits = 0 if segment.isalpha() else sum(map(str.isdigit, segment))
    return digits > 0 and (digits == len(segment) or len(segment) >= 8)


def clean_path(path: str) -> str:
    return "/".join(":id" if _is_variable(segment) else segment for segment in path[:MAX_TEXT].split("/"))


def clean_url(address: SplitResult) -> Address:
    """Keeps only the shape of the path, because addresses of external services often contain keys."""
    # The part before `@` is a user and a password
    target = address.netloc.rpartition("@")[2] + clean_path(address.path)
    return Address(f"{address.scheme}://{target}", target)


# A quote inside is a part of it, such as in `/people/O'Brien?page=2`
_URL_IN_TEXT = re.compile(r"\b(?:https?|wss?|ftp)://(?:[^\s\"'<>]++|'(?=\w))++")
# How urllib3 says which page it wanted, in the middle of its message, and any other address with a query
_PATH_IN_TEXT = re.compile(r"(?<=with url: )/\S*+|(?<![\w:/.])/(?:[^\s?\"'<>]++|'(?=\w))*+\?(?:[^\s\"'<>]++|'(?=\w))*+")
# Such as the person who a mail server does not know. No error needs it to be understood. What has a version behind the
# @ is a package.
_EMAIL = re.compile(r"(?<![\w.+-])[\w.+-]++@(?!v?\d++\.\d)[\w-]++(?:\.[\w-]++)++")
# What databases and their libraries add, with the values that were sent
_DETAILS = re.compile(
    r"(?:\n[^\S\n]*+(?:(?i:detail|where|params|\[?parameters):|(?:CONTEXT|HINT|LINE \d++):|\[SQL: )"
    # H2 and ClickHouse
    r"|; SQL statement:\n|[:.] In scope |: while executing '?(?i:function) ).*",
    re.DOTALL,
)
# Databases repeat the value that they did not accept. It ends at the last quote, or where the text was cut.
_REPEATED_VALUES = [
    # PostgreSQL
    (r"((?:invalid input (?:syntax|value) for|out of range)[^:\n]{0,99}+: )\"(?:.*\"|.*)", r'\1"?"'),
    (r"(\bKey \([^\n]{1,500}?\)=)\((?:.*\)|.*)", r"\1(?)"),
    (r"(malformed \w++ literal: |in tsquery: )\"(?:.*\"|.*)", r'\1"?"'),
    (r"\"[^\"]*+\"(?= is out of range)", '"?"'),
    # MySQL and SQL Server
    (
        r"(Duplicate entry |[Ii]ncorrect [^:'\n]{1,64}+: |Truncated value: |converting the \w++ value )"
        r"'(?:[^']++|'(?! for (?:key|column|function) | to data type |\W{0,9}\Z))*+(?:'|\Z)",
        r"\1'?'",
    ),
    (r"(syntax to use near )'(?:.*'(?= at line )|.*)", r"\1'?'"),
    (r"(duplicate key value is )\((?:[^)]++|\)(?!\.))*+(?:\)|\Z)", r"\1(?)"),
    # MongoDB
    (r"(dup key: )\{(?:.*\}|.*)", r"\1{?}"),
    # H2
    (
        r"((?:error converting|for column \"[^\n]{1,200}?\":|Cannot parse \"[^\"\n]{1,60}\" constant) )"
        r"\"(?:.*\"|.*)",
        r'\1"?"',
    ),
    (r"(key violation: \"[^\n]{1,500}?\( /\* )(?:.*\)\"|.*)", r'\1?)"'),
    # ClickHouse
    (r"((?:Cannot (?:parse|convert) string|Unknown element) )'(?:.*'(?= )|.*)", r"\1'?'"),
    (r"(\(parsed just )'(?:.*'\)|.*)", r"\1'?')"),
    (r"(\bValue )[^\n]{1,1000}?(?= cannot be parsed as )", r"\1?"),
    (
        r"(Cannot (?:parse uuid|parse date here:|read floating point value here:) )(?:.*(?=: Cannot parse )|.*)",
        r"\1?",
    ),
    (r"(invalid value )\".*\"(?= for \")", r'\1"?"'),
    # Redis, which repeats the whole command
    (r"(unknown command .{0,99}?, with args beginning with: ).*", r"\1?"),
    (r"(Command # \d++ \(\w++ ).*(?=\) of pipeline caused error: )", r"\1?"),
    # Python itself, when the app reads a number, a date or a choice from what the caller sent
    (r"((?:invalid literal for \w++\(\) with base \d++|could not convert string to (?:float|complex)): ).*", r"\1?"),
    (r"((?:Invalid isoformat string|Invalid (?:date|time|datetime) string): ).*", r"\1?"),
    (r"(time data ).*(?= does not match format )", r"\1?"),
    (r"(unconverted data remains: ).*", r"\1?"),
    (r"\A.*(?= is not a valid [\w.<>]++\Z)", "?"),
    (r"(Invalid literal for Fraction: ).*", r"\1?"),
    (r"\A.*(?= does not appear to be an IPv[46])", "?"),
    (r"\A.*(?= (?:is not in list|has bits set after|has host bits set)\b)", "?"),
    (r"(\b(?:permitted|expected|octets|Unexpected '/') in )'.*", r"\1?"),
    (r"(No time zone found with key |unknown encoding: |Port could not be cast to integer value as ).*", r"\1?"),
    (r"(Invalid date value or format ).*", r"\1?"),
    # itsdangerous, with the signature of a link or a cookie
    (r"(Signature ).*(?= does not match\Z)", r"\1?"),
    # asyncpg and Django, which look at a value before the database does
    (r"(invalid input for query argument [^:\n]{1,64}+: |expected a number but got ).*", r"\1?"),
]
_REPEATED = [(re.compile(pattern, re.DOTALL), shape) for pattern, shape in _REPEATED_VALUES]

# PyMySQL gives a number and a text, and Python writes the quotes in that text as `\'`
_IN_TUPLE = re.compile(r"\(\d++, ['\"]")
_ESCAPED = re.compile(r"\\([\\'\"])")
# Which file is missing is worth knowing, and its name can be the one of what someone uploaded
_ERROR_OF_FILE = re.compile(r"\[Errno -?\d++\] [^:\n]{1,99}+: (?=['\"])")
_FILE = re.compile(r"(['\"])(?P<folders>(?:[^/'\"]*+/)*+)[^/'\"]*?(?P<ending>\.[A-Za-z]\w{0,7})?(?:\1|\Z)")


def _clean_files(text: str) -> str:
    before = _ERROR_OF_FILE.search(text)
    if before is None:
        return text
    files = _FILE.sub(
        lambda found: f"'{clean_path(found['folders'])}:file{found['ending'] or ''}'", text[before.end() :]
    )
    return text[: before.end()] + files


def clean_message(text: str) -> str:
    """Hides secrets, emails and the values of a database in the message of an exception, and cleans the addresses."""

    def clean(found: re.Match[str]) -> str:
        trimmed = found[0].rstrip(".,:;)")
        try:
            return clean_url(urlsplit(trimmed)).url + found[0][len(trimmed) :]
        except ValueError:
            return HIDDEN

    text = _DETAILS.sub("", text[: 2 * MAX_TEXT]).rstrip()
    if _IN_TUPLE.search(text):
        text = _ESCAPED.sub(r"\1", text)
    for pattern, shape in _REPEATED:
        text = pattern.sub(shape, text)
    text = _clean_files(text)
    text = _URL_IN_TEXT.sub(clean, text)
    text = _PATH_IN_TEXT.sub(lambda found: clean_path(found[0].partition("?")[0]), text)
    # Secrets come first, because the end of `user:password@db.example.com` looks like an email
    return _EMAIL.sub("?", hide_secrets(text, 2 * MAX_TEXT))[:MAX_TEXT]


# Longer text is an insert of many rows, or has a file in it. The rest would only cost time, and is not kept anyway.
MAX_SQL = 16_384

# Read from left to right in one pass, so quotes inside text are not misread. Text without an end goes to the end of
# the query, because the query was cut or mistyped. `*+` never goes back, so no query can take long.
_NAME = r"[\w\x80-\U0010ffff]++|[$?:@]\w++|\"[^\"]*+(?:\"|\Z)|`[^`]*+(?:`|\Z)"
_NUMBER = r"0[xob][\da-f_]++|\d[\d_]*+(?:\.[\d_]++)?(?:e[+-]?\d++)?"
# A comment can have another one inside. A pattern can't count them, so then all that follows is left out as well.
_STANDARD_SQL = re.compile(
    r"(?P<space>(?:\s++|--[^\n]*+|/\*(?:[^*/]++|\*(?!/)|/(?!\*))*+(?:\*/|.*))+)"
    r"|(?P<value>'[^']*+(?:''[^']*+)*+(?:'|\Z)"
    r"|e'[^'\\]*+(?:(?:''|\\(?:.|\Z))[^'\\]*+)*+(?:'|\Z)"
    r"|\$(?P<tag>\w*)\$.*?(?:\$(?P=tag)\$|\Z)"
    rf"|{_NUMBER})"
    rf"|{_NAME}",
    re.IGNORECASE | re.DOTALL,
)
_MYSQL = re.compile(
    r"(?P<space>(?:\s++|(?:--|\#)[^\n]*+|/\*.*?(?:\*/|\Z))+)"
    r"|(?P<value>'[^'\\]*+(?:(?:''|\\(?:.|\Z))[^'\\]*+)*+(?:'|\Z)"
    r"|\"[^\"\\]*+(?:(?:\"\"|\\(?:.|\Z))[^\"\\]*+)*+(?:\"|\Z)"
    rf"|{_NUMBER})"
    rf"|{_NAME}",
    re.IGNORECASE | re.DOTALL,
)


# These read a backslash in text as the beginning of an escape
_LIKE_MYSQL = {"mysql", "mariadb", "clickhouse"}


# SQLite reads text in double quotes as a value, unless there is a column with that name
_SQLITE_VALUE = re.compile(r'"(?!\w*+")')


def _shape_in_sqlite(found: re.Match[str]) -> str:
    return "?" if _SQLITE_VALUE.match(found[0]) else _shape(found)


def _shape(found: re.Match[str]) -> str:
    match found.lastgroup:
        case "space":
            return " "
        case "value" | "tag":
            return "?"
        case _:
            return found[0]


def clean_sql(query: str, system: str) -> str:
    """Replaces every value in a query with `?`, leaving only its shape.
    Comments are removed because apps often put data in them."""
    pattern = _MYSQL if system in _LIKE_MYSQL else _STANDARD_SQL
    return pattern.sub(_shape_in_sqlite if system == "sqlite" else _shape, query[:MAX_SQL]).strip(" ")


_OPERATION = re.compile(r"\W*(\w+)")
# `EXTRACT(HOUR FROM created_at)` uses the word FROM with a column name
_FROM_IN_FUNCTION = re.compile(r"\b(?:extract|substring|trim|overlay)\s*\([^()]*\)", re.IGNORECASE)
_TABLE = re.compile(
    r"\b(?:from|into|update|join|table)\s+(?:only\s+|if\s+(?:not\s+)?exists\s+)?([\w.\"`]+)", re.IGNORECASE
)


def summarize_sql(query: str) -> str:
    """The short name of a query, such as `SELECT orders`."""
    words = []
    if operation := _OPERATION.match(query):
        words.append(operation[1].upper())
    if table := _TABLE.search(_FROM_IN_FUNCTION.sub("", query)):
        words.append(re.sub(r"[\"`]", "", table[1]).rpartition(".")[2])
    return " ".join(words)
