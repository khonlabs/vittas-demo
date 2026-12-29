"""Apps that send their own traces with the packages of OpenTelemetry. Prints which spans they recorded."""

import asyncio
import os
import sys
import threading
import time
from collections.abc import Callable
from typing import Any

from asgi import ask, talk
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from wsgi import ask as ask_wsgi

import vittas

is_measured = "WITHOUT_VITTAS" not in os.environ
memory = InMemorySpanExporter()
own = TracerProvider()
own.add_span_processor(SimpleSpanProcessor(memory))
if "WITHOUT_OWN" not in os.environ:
    trace.set_tracer_provider(own)
tracer = trace.get_tracer("shop")
# The end of `traceparent`, for a client that only Vittas measures
flags: list[str] = []


def call_the_next_service() -> None:
    flags.append(vittas.headers().get("traceparent", "")[-2:])


@vittas.trace
def pour() -> str:
    # Long enough for a step that is only sent when it matters
    time.sleep(0.03)
    call_the_next_service()
    with tracer.start_as_current_span("own"):
        thread = threading.Thread(target=in_a_thread)
        thread.start()
        thread.join()
    return "tea"


def in_a_thread() -> None:
    call_the_next_service()
    with tracer.start_as_current_span("in a thread"):
        pass


def fastapi() -> None:
    from fastapi import FastAPI, WebSocket
    from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor

    from vittas.fastapi import vittas as measure

    app = FastAPI()
    if is_measured:
        measure(app)
    FastAPIInstrumentor.instrument_app(app)

    @app.get("/teas")
    async def teas() -> str:
        return pour()

    @app.websocket("/live")
    async def live(socket: WebSocket) -> None:
        await socket.accept()
        async for _ in socket.iter_text():
            await socket.send_text(pour())

    asyncio.run(ask(app, "GET", "/teas"))
    asyncio.run(talk(app, "/live", "a", "b"))


def django() -> None:
    import django as framework
    from django.conf import settings
    from django.core.wsgi import get_wsgi_application
    from django.http import HttpRequest, HttpResponse
    from django.urls import path
    from opentelemetry.instrumentation.django import DjangoInstrumentor

    def teas(_: HttpRequest) -> HttpResponse:
        return HttpResponse(pour())

    settings.configure(
        ALLOWED_HOSTS=["*"],
        INSTALLED_APPS=["vittas.django"] if is_measured else [],
        ROOT_URLCONF=(path("teas", teas),),
        SECRET_KEY="key",
    )
    DjangoInstrumentor().instrument()
    framework.setup()
    ask_wsgi(get_wsgi_application(), "GET", "/teas")


def flask() -> None:
    from flask import Flask
    from opentelemetry.instrumentation.flask import FlaskInstrumentor

    from vittas.flask import vittas as measure

    app = Flask("shop")
    if is_measured:
        measure(app)
    FlaskInstrumentor().instrument_app(app)

    @app.get("/teas")
    def teas() -> str:
        return pour()

    ask_wsgi(app, "GET", "/teas")


APPS: dict[str, Callable[[], Any]] = {"fastapi": fastapi, "django": django, "flask": flask}
APPS[sys.argv[1]]()
vittas.flush()
if is_measured:
    sys.stderr.write(f"said {' '.join(flags)}\n")
spans = memory.get_finished_spans()
names = {span.context.span_id: span.name for span in spans if span.context}
for span in spans:
    sys.stdout.write(f"{span.name} < {names.get(span.parent.span_id) if span.parent else 'nothing'}\n")
