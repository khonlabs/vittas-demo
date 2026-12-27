"""FastAPI can measure requests by itself since 0.142, and does so as soon as OpenTelemetry is set up."""

from typing import Any

from vitthas._core.functions import patch

_SIGNALS = {"tracing": "tracer_provider", "metrics": "meter_provider", "logs": "logger_provider"}


def _hush(config: Any) -> None:
    """Every request would show up twice, once from each. An app that gave a destination of its own keeps it."""
    for signal, provider in _SIGNALS.items():
        if config.get(provider) is None:
            config[signal] = False


def hush_own_telemetry(app: Any) -> None:
    telemetry = getattr(app, "_native_telemetry", None)
    if telemetry is None:
        return
    _hush(telemetry.config)

    def enabled(original: Any) -> Any:
        def ask(self: Any) -> Any:
            # Also in other apps that this one holds
            _hush(self.config)
            return original(self)

        return ask

    patch(type(telemetry), "enabled", enabled)
