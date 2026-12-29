"""What an app can set. Every value can come from a standard OpenTelemetry variable instead,
so an app with the variables of the Connect page needs none of these."""

import os
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal, TypedDict, get_args
from urllib.parse import SplitResult, unquote, urlsplit, urlunsplit

from vittas._core.layer import Layer

API_KEY_HEADER = "x-vittas-key"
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
    """The key of the project. Defaults to `x-vittas-key` in OTEL_EXPORTER_OTLP_HEADERS."""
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
    # A program that has Python inside can have none
    program = Path(sys.argv[0] if sys.argv else "")
    return (
        "pytest" in sys.modules
        or program.parent.name == "unittest"
        or (program.name in {"manage.py", "django-admin"} and sys.argv[1:2] == ["test"])
    )


# A line of `.env`. Behind the value there can be a comment.
_VARIABLE = re.compile(
    r"""\s*(?:export\s+)?(?P<name>OTEL_\w+)\s*=\s*(?:"(?P<double>[^"]*)"|'(?P<single>[^']*)'|(?P<plain>.*?))\s*(?:(?<!\S)\#.*)?"""
)


def _read_file(path: Path) -> dict[str, str]:
    """Python does not read `.env`, and many apps load it only after they started. So what is missing is read from
    there, and only the variables of OpenTelemetry."""
    try:
        # Some editors put a mark in front of the text
        lines = path.read_text(encoding="utf-8-sig", errors="replace").splitlines() if path.is_file() else []
    except OSError:
        return {}
    found = filter(None, map(_VARIABLE.fullmatch, lines))
    return {each["name"]: each["double"] or each["single"] or each["plain"] or "" for each in found}


def _pairs(text: str) -> dict[str, str]:
    """Reads `service.version=1.2.0,team=shop`."""
    pairs = (pair.partition("=") for pair in text.split(","))
    return {name.strip(): unquote(value.strip()) for name, separator, value in pairs if separator}


def _checked(address: str) -> SplitResult:
    """Says what is wrong with an address while someone looks, and not each time that something is sent."""
    parts = urlsplit(address)
    try:
        # Reading it is what raises an exception for `:80a`
        is_fine = parts.scheme in {"http", "https"} and bool(parts.hostname) and parts.port != 0
    except ValueError:
        is_fine = False
    if not is_fine:
        raise ValueError(f'"{address}" is not an address, such as {DEFAULT_ENDPOINT}')
    return parts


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
        # The first variable can be for another place that the app sends to
        named = [
            value
            for variable in ("OTEL_EXPORTER_OTLP_HEADERS", "OTEL_EXPORTER_OTLP_TRACES_HEADERS")
            for name, value in _pairs(self.env.get(variable, "")).items()
            if name.lower() == API_KEY_HEADER and value
        ]
        key = (self.options.get("api_key") or next(iter(named), "")).strip()
        if not re.fullmatch(r"[!-~]*", key):
            raise ValueError("The API key has a space or a letter in it that no key has. Copy it again")
        return key

    @property
    def layers(self) -> Mapping[str, Layer]:
        given = self.options.get("layers")
        # In an app without type checks this can be anything
        layers = given if isinstance(given, Mapping) else {}
        return {name: layer for name, layer in layers.items() if layer in get_args(Layer)}

    def endpoint(self, signal: Signal) -> str:
        """The full address for sending one kind of data. Accepts the base address or one that already ends with
        `/v1/traces`."""
        own = self.env.get(f"OTEL_EXPORTER_OTLP_{signal.upper()}_ENDPOINT", "").strip()
        given = (self.options.get("endpoint") or "").strip()
        if own and not given:
            return _checked(own).geturl()
        base = given or self.first("OTEL_EXPORTER_OTLP_ENDPOINT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT").strip()
        address = _checked(base or DEFAULT_ENDPOINT)
        path = f"{_SIGNAL_PATH.sub('', address.path)}/v1/{signal}"
        return urlunsplit((address.scheme, address.netloc, path, "", ""))

    @property
    def declared_attributes(self) -> dict[str, str]:
        attributes = _pairs(self.env.get("OTEL_RESOURCE_ATTRIBUTES", ""))
        if service := self.env.get("OTEL_SERVICE_NAME"):
            attributes["service.name"] = service
        return attributes
