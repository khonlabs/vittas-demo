"""FastAPI can measure requests by itself since 0.142, and does so as soon as OpenTelemetry is set up."""

from typing import Any

from vittas._core.functions import patch
from vittas._core.runtime import running
from vittas._core.safely import safely


@safely
def _hush(config: Any) -> None:
    """Every request would show up twice, once from each. An app that gave a destination of its own keeps it, and so
    does one that has set up OpenTelemetry."""
    runtime = running()
    if runtime is None:
        return
    # FastAPI asks before the request reaches us
    runtime.settle()
    if runtime.is_offered and config.get("tracer_provider") is None:
        config["tracing"] = False


def hush_own_telemetry() -> None:
    try:
        from fastapi.telemetry._asgi import NativeTelemetry
    except ImportError:
        return

    def enabled(original: Any) -> Any:
        def ask(self: Any) -> Any:
            _hush(self.config)
            return original(self)

        return ask

    patch(NativeTelemetry, "enabled", enabled)
