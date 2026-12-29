"""Talks to an app like a server for WSGI does, and keeps everything that it says."""

import io
from collections.abc import Callable
from typing import Any

from asgi import Answer


def environ(method: str, path: str, body: bytes = b"", headers: dict[str, str] | None = None) -> dict[str, Any]:
    path, _, query = path.partition("?")
    given = {"host": "shop.test", **(headers or {})}
    return {
        "REQUEST_METHOD": method,
        "SCRIPT_NAME": "",
        "PATH_INFO": path,
        "QUERY_STRING": query,
        "SERVER_NAME": "127.0.0.1",
        "SERVER_PORT": "8000",
        "SERVER_PROTOCOL": "HTTP/1.1",
        "REMOTE_ADDR": "127.0.0.1",
        "CONTENT_TYPE": given.pop("content-type", ""),
        "CONTENT_LENGTH": str(len(body)) if body else "",
        "wsgi.version": (1, 0),
        "wsgi.url_scheme": "http",
        "wsgi.input": io.BytesIO(body),
        "wsgi.errors": io.StringIO(),
        "wsgi.multithread": True,
        "wsgi.multiprocess": False,
        "wsgi.run_once": False,
        **{f"HTTP_{name.upper().replace('-', '_')}": value for name, value in given.items()},
    }


def ask(app: Any, method: str, path: str, body: bytes = b"", headers: dict[str, str] | None = None) -> Answer:
    answer = Answer()

    def start_response(status: str, headers: list[tuple[str, str]], _: Any = None) -> Callable[[bytes], None]:
        answer.status = int(status.partition(" ")[0])
        answer.headers = headers

        # An old way to answer, which some middleware still uses
        def write(part: bytes) -> None:
            answer.messages.append("part")
            answer.body += part

        return write

    try:
        parts = app(environ(method, path, body, headers), start_response)
        try:
            for part in parts:
                answer.messages.append("part")
                answer.body += part
        finally:
            if hasattr(parts, "close"):
                parts.close()
    except Exception as error:
        answer.error = f"{type(error).__name__}: {error}"
    return answer
