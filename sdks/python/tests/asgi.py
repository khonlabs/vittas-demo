"""Talks to an app like a server does, and keeps every message, so two answers can be compared byte by byte."""

import asyncio
from dataclasses import dataclass, field
from typing import Any


@dataclass
class Answer:
    status: int = 0
    headers: list[tuple[str, str]] = field(default_factory=list)
    body: bytes = b""
    messages: list[str] = field(default_factory=list)
    error: str = ""


async def ask(
    app: Any,
    method: str,
    path: str,
    body: bytes = b"",
    headers: dict[str, str] | None = None,
    size_of_parts: int = 65_536,
    **scope: Any,
) -> Answer:
    answer = Answer()
    path, _, query = path.partition("?")
    given = {"host": "shop.test", **(headers or {})}
    if body:
        given["content-length"] = str(len(body))
    parts = [body[start : start + size_of_parts] for start in range(0, len(body) or 1, size_of_parts)]
    waiting = [
        {"type": "http.request", "body": part, "more_body": rest > 0}
        for rest, part in zip(reversed(range(len(parts))), parts, strict=True)
    ]
    is_done = asyncio.Event()

    async def receive() -> Any:
        if waiting:
            return waiting.pop(0)
        await is_done.wait()
        return {"type": "http.disconnect"}

    async def send(message: Any) -> None:
        answer.messages.append(message["type"])
        if message["type"] == "http.response.start":
            answer.status = message["status"]
            answer.headers = [(name.decode(), value.decode()) for name, value in message["headers"]]
        elif message["type"] == "http.response.body":
            answer.body += message.get("body", b"")
            if not message.get("more_body"):
                is_done.set()

    about = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": query.encode(),
        "root_path": "",
        "headers": [(name.encode(), value.encode()) for name, value in given.items()],
        "client": ("127.0.0.1", 5000),
        "server": ("127.0.0.1", 8000),
        "state": {},
        **scope,
    }

    async def run() -> None:
        try:
            await app(about, receive, send)
        except Exception as error:
            answer.error = f"{type(error).__name__}: {error}"

    # Servers run every request in a task of its own
    await asyncio.create_task(run())
    return answer


async def talk(app: Any, path: str, *said: str) -> list[Any]:
    """Opens a WebSocket, says something, and leaves."""
    waiting: list[Any] = [
        {"type": "websocket.connect"},
        *({"type": "websocket.receive", "text": text} for text in said),
        {"type": "websocket.disconnect", "code": 1000},
    ]
    heard: list[Any] = []

    async def receive() -> Any:
        return waiting.pop(0)

    async def send(message: Any) -> None:
        heard.append(message)

    async def run() -> None:
        try:
            await app(
                {
                    "type": "websocket",
                    "asgi": {"version": "3.0", "spec_version": "2.4"},
                    "http_version": "1.1",
                    "scheme": "ws",
                    "path": path,
                    "raw_path": path.encode(),
                    "query_string": b"",
                    "root_path": "",
                    "headers": [(b"host", b"shop.test")],
                    "subprotocols": [],
                    "client": ("127.0.0.1", 5000),
                    "server": ("127.0.0.1", 8000),
                    "state": {},
                },
                receive,
                send,
            )
        except Exception as error:
            heard.append(f"{type(error).__name__}: {error}")

    await asyncio.create_task(run())
    return heard
