"""Answers that end when someone closes them, and not when the app is done. Their length says nothing about how long
the caller waited, so the span of such a request says when the answer began.

The SDK of every language works it out like this, and proves it with the examples in `sdks/open-ended.json`."""

import re

_OPEN_ENDED = {
    "text/event-stream",
    "application/x-ndjson",
    "application/ndjson",
    "application/jsonl",
    "application/jsonlines",
    "application/x-jsonlines",
    "application/json-seq",
    "application/stream+json",
    "multipart/x-mixed-replace",
}
_MEDIA_TYPE = re.compile(r"[\w.+-]+/[\w.+-]+")
# From here on the connection belongs to another protocol, such as a WebSocket
SWITCHING_PROTOCOLS = 101
# A subscription, on which nothing may happen for hours. Every other method asks for something.
_SUBSCRIBES = {"GET", "HEAD"}


def is_open_ended(status: int | None, content_type: str | None) -> bool:
    """One that is only sent in parts, such as a page or a file, is not."""
    if status == SWITCHING_PROTOCOLS:
        return True
    found = _MEDIA_TYPE.search(content_type or "")
    return found is not None and found[0].lower() in _OPEN_ENDED


def answered_ms(
    method: str,
    status: int | None,
    content_type: str | None,
    *,
    headers: float | None,
    first_part: float | None,
    end: float,
) -> float | None:
    """When the answer began, in milliseconds from the start of the request like the others. The first two are when the
    headers and the first part of the body left the app, and nothing when they never did."""
    if not is_open_ended(status, content_type):
        return None
    began = headers if status == SWITCHING_PROTOCOLS or method in _SUBSCRIBES else first_part
    return end if began is None else began
