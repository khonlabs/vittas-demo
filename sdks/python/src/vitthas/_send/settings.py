"""What an app can set. Every value can come from a standard OpenTelemetry variable instead,
so an app with the variables of the Connect page needs none of these."""

import os
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, TypedDict
from urllib.parse import unquote, urlsplit, urlunsplit

from vitthas._core.layer import Layer

API_KEY_HEADER = "x-vitthas-key"
DEFAULT_ENDPOINT = "http://localhost:4318"

Signal = Literal["traces", "logs", "metrics"]

# The end of an address that someone copied with the path of one kind of data
_SIGNAL_PATH = re.compile(r"/(v1/(traces|logs|metrics)/?)?$")


class Options(TypedDict, total=False):
    """What an app can set in code."""

    service: str
    """The name of the app, such as `orders`. Defaults to OTEL_SERVICE_NAME."""
    endpoint: str
    """The address of the receiver, such as `http://localhost:4318`. Defaults to OTEL_EXPORTER_OTLP_ENDPOINT."""
    api_key: str
    """The key of the project. Defaults to `x-vitthas-key` in OTEL_EXPORTER_OTLP_HEADERS."""
    version: str
    """What runs, used to compare before and after a deploy. Defaults to OTEL_RESOURCE_ATTRIBUTES, then the commit
    that the host deployed or that is checked out, then an ID made from the code."""
    environment: str
    """Such as `production`. Defaults to OTEL_RESOURCE_ATTRIBUTES, APP_ENV or ENVIRONMENT."""
    layers: Mapping[str, Layer]
    """Sets the layer of a middleware or dependency by its name when the SDK guesses wrong,
    such as `{"get_tenant": "guard"}`."""
    logs: bool
    """Whether logs are sent. The same as OTEL_LOGS_EXPORTER=none when it is False."""
    metrics: bool
    """Whether metrics are sent. The same as OTEL_METRICS_EXPORTER=none when it is False."""


def is_test() -> bool:
    """Tests run the app as well, and what they do is not what its users do."""
    return (
        "pytest" in sys.modules
        or Path(sys.argv[0]).parent.name == "unittest"
        or (Path(sys.argv[0]).name in {"manage.py", "django-admin"} and sys.argv[1:2] == ["test"])
    )


def _read_file(path: Path) -> dict[str, str]:
    """Python does not read `.env`, and many apps load it only after they started. So what is missing is read from
    there, and only the variables of OpenTelemetry."""
    found = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeDecodeError):
        return {}
    for line in lines:
        name, separator, value = line.strip().removeprefix("export ").partition("=")
        if separator and name.startswith("OTEL_"):
            found[name.strip()] = value.strip().strip("\"'")
    return found


def _pairs(text: str) -> dict[str, str]:
    """Reads `service.version=1.2.0,team=shop`."""
    pairs = (pair.partition("=") for pair in text.split(","))
    return {name.strip(): unquote(value.strip()) for name, separator, value in pairs if separator}


@dataclass(frozen=True, slots=True)
class Settings:
    options: Options
    env: Mapping[str, str] = field(default_factory=lambda: {**_read_file(Path(".env")), **os.environ})

    def first(self, *names: str) -> str:
        return next((self.env[name] for name in names if self.env.get(name)), "")

    @property
    def is_disabled(self) -> bool:
        return self.env.get("OTEL_SDK_DISABLED", "").lower() == "true"

    def sends(self, signal: Literal["logs", "metrics"]) -> bool:
        return self.options.get(signal, True) and self.env.get(f"OTEL_{signal.upper()}_EXPORTER") != "none"

    @property
    def api_key(self) -> str:
        headers = _pairs(self.first("OTEL_EXPORTER_OTLP_HEADERS", "OTEL_EXPORTER_OTLP_TRACES_HEADERS"))
        named = (value for name, value in headers.items() if name.lower() == API_KEY_HEADER)
        return self.options.get("api_key") or next(named, "")

    def endpoint(self, signal: Signal) -> str:
        """The full address for sending one kind of data. Accepts the base address or one that already ends with
        `/v1/traces`."""
        own = self.env.get(f"OTEL_EXPORTER_OTLP_{signal.upper()}_ENDPOINT")
        given = self.options.get("endpoint")
        if own and not given:
            return own
        base = given or self.first("OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
        address = urlsplit(base or DEFAULT_ENDPOINT)
        if not address.netloc:
            raise ValueError(f'"{base}" is not an address, such as {DEFAULT_ENDPOINT}')
        path = f"{_SIGNAL_PATH.sub('', address.path)}/v1/{signal}"
        return urlunsplit((address.scheme, address.netloc, path, "", ""))

    @property
    def declared_attributes(self) -> dict[str, str]:
        attributes = _pairs(self.env.get("OTEL_RESOURCE_ATTRIBUTES", ""))
        if service := self.env.get("OTEL_SERVICE_NAME"):
            attributes["service.name"] = service
        return attributes
