"""FastAPI can measure requests by itself since 0.142, and does so as soon as OpenTelemetry is set up.

Every request would show up twice, once from each. An app that gave FastAPI a destination of its own keeps it, and so
does one that has set up OpenTelemetry."""

import os
from typing import Any

from vittas._core.functions import patch
from vittas._core.runtime import running
from vittas._core.safely import safely
from vittas._send.settings import API_KEY_HEADER


@safely
def hush_app(app: Any) -> None:
    runtime, config = running(), getattr(app, "_telemetry", None)
    if runtime is None or config is None:
        return
    # When an app asks for it, FastAPI reads the variables of the Connect page as well
    if API_KEY_HEADER in os.getenv("OTEL_EXPORTER_OTLP_HEADERS", "").lower():
        config["auto_configure"] = False
    if config.get("tracer_provider") is not None:
        runtime.stay_apart()


@safely
def _hush_request(config: Any) -> None:
    runtime = running()
    if runtime is None:
        return
    # FastAPI asks before the request reaches us
    runtime.settle()
    if runtime.is_offered and config.get("tracer_provider") is None:
        config["tracing"] = False


def hush_requests() -> None:
    try:
        from fastapi.telemetry._asgi import NativeTelemetry
    except ImportError:
        return

    def enabled(original: Any) -> Any:
        def ask(self: Any) -> Any:
            _hush_request(self.config)
            return original(self)

        return ask

    patch(NativeTelemetry, "enabled", enabled)
