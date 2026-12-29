"""Asks a sample app everything that it can answer, and prints the answers.

Tests run this twice, with the SDK and without it, and both have to print the same."""

import asyncio
import gzip
import json
import logging
import os
import re
import sys
from dataclasses import asdict
from typing import Any

import wsgi
from asgi import Answer, ask, talk

JSON = {"content-type": "application/json"}
FORM = {"content-type": "application/x-www-form-urlencoded"}

FASTAPI: list[tuple[Any, ...]] = [
    ("GET", "/"),
    ("HEAD", "/"),
    ("OPTIONS", "/"),
    ("GET", "/orders/1"),
    ("GET", "/orders/1/"),
    ("GET", "/orders/500"),
    ("GET", "/orders/abc"),
    ("GET", "/v2/orders/1"),
    ("POST", "/orders", b'{"product":"tea","amount":2,"note":"hot"}', JSON),
    ("POST", "/orders", b'{"product":"tea","amount":13}', JSON),
    ("POST", "/orders", b'{"product":"tea","amount":60}', JSON),
    ("POST", "/orders", b'{"product":"a very long name","amount":0}', JSON),
    ("POST", "/orders", b'{"product', JSON),
    ("POST", "/orders", b"", JSON),
    ("POST", "/orders", b"product=tea"),
    ("DELETE", "/orders/1"),
    ("DELETE", "/orders/1", b"", {"x-key": "admin"}),
    ("DELETE", "/orders/1", b"", {"x-key": "guest"}),
    ("PATCH", "/orders/1"),
    ("GET", "/tenant"),
    ("GET", "/connection?page=3"),
    ("GET", "/connection?size=99"),
    ("GET", "/crash"),
    ("GET", "/crash/late"),
    ("GET", "/wrong"),
    ("GET", "/stream"),
    ("HEAD", "/stream"),
    ("GET", "/file"),
    ("GET", "/file", b"", {"range": "bytes=1-2"}),
    ("GET", "/old"),
    ("GET", "/count"),
    ("GET", "/events"),
    ("GET", "/headers", b"", {"x-number": "4"}),
    ("GET", "/headers", b"", {"x-number": "four"}),
    ("GET", "/headers"),
    ("POST", "/numbers", b"[1,2,3]", JSON),
    ("POST", "/numbers", b'["x"]', JSON),
    ("POST", "/form", b"name=ann&age=3", {"content-type": "application/x-www-form-urlencoded"}),
    ("POST", "/form", b"age=old", {"content-type": "application/x-www-form-urlencoded"}),
    ("POST", "/raw", b"12345"),
    ("GET", "/nothing"),
    ("GET", "/reports/2025/sales"),
    ("GET", "/reports/broken"),
    ("GET", "/reports/nothing"),
    ("GET", "/static/logo.txt"),
    ("GET", "/static/nothing"),
    ("GET", "/openapi.json"),
    ("GET", "/docs"),
    ("GET", "/", b"", {"x-closed": "1"}),
    ("GET", "/", b"", {"origin": "https://shop.test"}),
    ("OPTIONS", "/", b"", {"origin": "https://shop.test", "access-control-request-method": "GET"}),
    ("OPTIONS", "/", b"", {"origin": "https://other.test", "access-control-request-method": "GET"}),
]
CORNERS: list[tuple[Any, ...]] = [
    *[
        ("GET", f"/given/{name}{boom}")
        for name in ("swallow?x", "convert?x", "twice?x", "part?second=1", "caller?number=4", "logged?first=3")
        for boom in ("", "&boom=value", "&boom=stop", "&boom=stop-async")
    ],
    ("GET", "/settings"),
    ("GET", "/settings?page=3&size=2"),
    ("GET", "/settings?size=x"),
    ("GET", "/tree"),
    ("GET", "/behind"),
    ("GET", "/closed"),
    ("POST", "/prices", b'{"prices":{"tea":1}}', JSON),
    ("POST", "/prices", b'{"prices":{"tea":"x"}}', JSON),
    ("GET", "/group"),
    ("GET", "/tasks"),
    ("GET", "/parts"),
    ("GET", "/nothing"),
    ("GET", "/tenants/a/users/1"),
    ("PUT", "/tenants/a/users/1"),
    ("DELETE", "/tenants/a/users/1"),
    ("GET", "/tenants/a/users/x"),
    ("GET", "/shops/a/teas/oolong"),
    ("GET", "/shops/a/nothing"),
    ("GET", "/part/4", b"", {"host": "north.shop.test"}),
]
CONVERSATIONS = [
    ("/chat/tea",),
    ("/chat/tea", "1", "2"),
    ("/chat/tea", "crash"),
    ("/chat/tea", "rude"),
    ("/chat/tea", "500"),
    ("/chat/closed",),
    ("/chat",),
]
DJANGO: list[tuple[Any, ...]] = [
    *[
        ("GET", path)
        for path in [
            "/",
            "/orders/1/",
            "/orders/9/",
            "/orders/500/",
            "/orders/1",
            "/none/",
            "/pages/1/",
            "/pages/9/",
            "/cart/",
            "/shelves/a/",
            "/account/",
            "/close/",
            "/ledger/",
            "/crash/",
            "/late/",
            "/forbidden/",
            "/suspect/",
            "/check/",
            "/nothing/",
            "/stream/",
            "/stream/?broken",
            "/async-stream/",
            "/async-stream/?broken",
            "/file/",
            "/old/",
            "/only-get/",
            "/async/1/",
            "/async/9/",
            "/async-crash/",
            "/page/",
            "/broken-page/",
            "/raw/",
            "/wrong-query/",
            "/rolled-back/",
            "/taken/",
            "/reports/2025/sales/",
            "/task/",
            "/signal/",
            "/same/",
            "/ask-itself/",
            "/receivers/",
            "/ledger-once/",
            "/wrong-letter/",
            "/people/ann/",
            "/people/nobody/",
            "/api/hours/",
            "/ninja/orders/15",
            "/static/nothing",
            "/api/",
            "/api/orders/",
            "/api/orders/1/",
            "/api/orders/2/",
            "/api/orders/9/",
            "/api/orders.json",
            "/api/status/",
            "/api/check/",
            "/ninja/orders/1",
            "/ninja/orders/1?size=x",
            "/ninja/orders/13",
            "/ninja/orders/14",
            "/ninja/orders/500",
            "/ninja/orders/async/1",
            "/ninja/orders/often",
            "/ninja/openapi.json",
            "/ninja/docs",
        ]
    ],
    ("HEAD", "/"),
    ("HEAD", "/stream/"),
    ("HEAD", "/shelves/a/"),
    ("OPTIONS", "/shelves/a/"),
    ("OPTIONS", "/api/orders/"),
    ("PATCH", "/shelves/a/"),
    ("PURGE", "/shelves/a/"),
    ("POST", "/shelves/a/"),
    ("POST", "/protected/a/"),
    ("POST", "/only-get/"),
    ("POST", "/orders/", b"product=tea&amount=2", FORM),
    ("POST", "/orders/", b"product=a very long name&amount=99", FORM),
    ("POST", "/orders/", b"product=lost&amount=2", FORM),
    ("POST", "/orders/", b"--x\r\n", {"content-type": "multipart/form-data"}),
    ("POST", "/import/", b'{"product":"far too long","amount":"x"}', JSON),
    ("POST", "/import/", b"{", JSON),
    ("GET", "/", b"", {"x-closed": "1"}),
    ("GET", "/", b"", {"x-broken": "1"}),
    ("GET", "/", b"", {"x-moved": "1"}),
    ("GET", "/", b"", {"host": "bad host"}),
    ("GET", "/broken-page/", b"", {"accept-encoding": "gzip"}),
    ("GET", "/ninja/docs", b"", {"accept-encoding": "gzip"}),
    ("GET", "/stream/", b"", {"accept-encoding": "gzip"}),
    ("DELETE", "/api/orders/1/", b"", {"x-key": "guest"}),
    ("DELETE", "/api/orders/3/", b"", {"x-key": "admin"}),
    ("GET", "/api/orders/", b"", {"x-key": "wrong"}),
    ("GET", "/api/orders/", b"", {"x-often": "1"}),
    ("GET", "/api/status/", b"", {"accept": "text/csv"}),
    ("GET", "/api/hours/", b"", {"x-late": "1"}),
    ("POST", "/api/orders/", b'{"product":"tea","amount":99}', JSON),
    ("POST", "/api/orders/", b'{"product":"tea","amount":3}', JSON),
    ("POST", "/api/orders/", b"{", JSON),
    ("POST", "/api/orders/", b"x", {"content-type": "text/csv"}),
    ("POST", "/api/check/", b'[{"product":"tea","amount":"many"}]', JSON),
    ("POST", "/ninja/orders/", b'{"product":"tea","amount":"x"}', JSON),
    ("POST", "/ninja/orders/", b'{"product":"tea","amount":4}', JSON),
    ("POST", "/ninja/orders/", b"{", JSON),
    ("DELETE", "/ninja/orders/1"),
    ("DELETE", "/ninja/orders/1", b"", {"authorization": "Bearer broken"}),
    ("DELETE", "/ninja/orders/1", b"", {"authorization": "Bearer admin"}),
]
FLASK: list[tuple[Any, ...]] = [
    *[
        ("GET", path)
        for path in [
            "/",
            "/orders/1",
            "/orders/2",
            "/orders/9",
            "/orders/500",
            "/orders/x",
            "/orders/1/",
            "/none",
            "/orders",
            "/members",
            "/moved",
            "/stock",
            "/bad-gateway",
            "/sign-in",
            "/account",
            "/nothing",
            "/late/",
            "/late",
            "/page",
            "/broken-page",
            "/stream-page",
            "/stream",
            "/stream?broken",
            "/closing",
            "/closing?broken=1",
            "/file",
            "/async/1",
            "/async/9",
            "/thread",
            "/ask-itself",
            "/letters/a",
            "/letters/z",
            "/environ",
            "/raw",
            "/taken",
            "/lambda",
            "/shelves/a",
            "/pages",
            "/teas/green",
            "/teas/none",
            "/static/nothing",
            "/api/status/1",
            "/api/status/9",
            "/api/status/500",
            "/admin/users/1",
            "/admin/users/x",
            "/admin/crash",
            "/wsgi/late",
            "/wsgi/list",
            "/wsgi/write",
            "/wsgi/crash",
        ]
    ],
    ("HEAD", "/"),
    ("HEAD", "/stream"),
    ("HEAD", "/shelves/a"),
    ("OPTIONS", "/orders/1"),
    ("OPTIONS", "/shelves/a"),
    ("DELETE", "/orders/1"),
    ("DELETE", "/letters/z"),
    ("PURGE", "/shelves/a"),
    ("POST", "/shelves/a"),
    ("POST", "/pages"),
    ("POST", "/orders", b'{"items":[{"product":"tea","howMany":2}]}', JSON),
    ("POST", "/orders", b'{"items":[{"howMany":99}],"evil":1,"prices":{"tea":"x"}}', JSON),
    ("POST", "/orders", b"{", JSON),
    ("POST", "/orders", b"x"),
    ("POST", "/import", b'[{"product":1}]', JSON),
    ("POST", "/form", b"product=tea&amount=2", FORM),
    ("POST", "/form", b"amount=99", FORM),
    ("GET", "/account", b"", {"x-key": "admin"}),
    ("GET", "/file", b"", {"range": "bytes=1-2"}),
    *[("GET", "/", b"", {name: "1"}) for name in ("x-closed", "x-broken", "x-stamp", "x-teardown", "x-no-session")],
    ("GET", "/", b"", {"upgrade": "websocket"}),
    ("GET", "/", b"", {"x-forwarded-for": "1.2.3.4", "x-forwarded-proto": "https"}),
]
# These are different in every run
_CHANGING = re.compile(r"\b(date|last-modified|etag)\b", re.IGNORECASE)


def _comparable(answer: Answer) -> dict[str, Any]:
    about = asdict(answer)
    if ("Content-Encoding", "gzip") in answer.headers:
        # Django puts random bytes into it
        about["body"] = gzip.decompress(answer.body)
        about["headers"] = [header for header in answer.headers if header[0] != "Content-Length"]
    about["headers"] = [
        # Flask signs its cookies with the time
        (name, re.sub(r"^(session=[^.;]*\.)[^;]+", r"\1", value))
        for name, value in about["headers"]
        if not _CHANGING.search(name)
    ]
    return about


async def ask_all(app: Any, requests: list[tuple[Any, ...]]) -> list[Any]:
    # Twice, because the SDK prepares things when it sees them for the first time
    return [(request, _comparable(await ask(app, *request))) for request in requests * 2]


async def talk_all(app: Any) -> list[Any]:
    return [(said, await talk(app, *said)) for said in CONVERSATIONS * 2]


def ask_fastapi(kind: str, is_measured: bool) -> list[Any]:
    from apps import fastapi_corners, fastapi_shop

    app = fastapi_corners.make_app() if kind == "corners" else fastapi_shop.make_app()
    if is_measured:
        from vittas.fastapi import vittas

        app = vittas(app)

    async def all_of() -> list[Any]:
        if kind == "corners":
            return await ask_all(app, CORNERS)
        return [*await ask_all(app, FASTAPI), *await talk_all(app)]

    return asyncio.run(all_of())


def ask_django(kind: str) -> list[Any]:
    from apps.django_shop.make import make_app

    app = make_app(kind)
    if kind == "asgi":
        return asyncio.run(ask_all(app, DJANGO))
    return [(request, _comparable(wsgi.ask(app, *request))) for request in DJANGO * 2]


def ask_flask(is_measured: bool) -> list[Any]:
    from apps.flask_shop import make_app

    app = make_app()
    if is_measured:
        from vittas.flask import vittas

        app = vittas(app)
    return [(request, _comparable(wsgi.ask(app, *request))) for request in FLASK * 2]


def main() -> None:
    logging.disable(logging.CRITICAL)
    framework, _, kind = sys.argv[1].partition("-")
    is_measured = "OTEL_EXPORTER_OTLP_HEADERS" in os.environ
    if framework == "flask":
        answers = ask_flask(is_measured)
    else:
        answers = ask_django(kind) if framework == "django" else ask_fastapi(kind, is_measured)
    json.dump(answers, sys.stdout, default=repr, indent=1)


if __name__ == "__main__":
    main()
