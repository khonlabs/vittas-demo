"""The way to the receiver. Reports when it starts to fail and when it works again, not on every batch,
which would bury the app's own log."""

import os
from collections.abc import Mapping
from typing import NamedTuple
from urllib.parse import urlsplit

import requests

from vittas._core.safely import warn
from vittas._version import SDK_VERSION

from .quiet import unheard
from .settings import API_KEY_HEADER, Signal

# A receiver that takes longer has a problem, and holding on to it helps nobody
_TIMEOUT = 5.0
# How many times nobody answers before the app hears about it. A short restart is nothing to act on.
_PATIENCE = 3
# A proxy that limits requests can ask for a longer rest, but not for one without end
_LONGEST_ASKED_REST = 60.0


class Answer(NamedTuple):
    # Whether the same batch can work later
    is_away: bool
    # How long the receiver wants to be left alone, in seconds
    rest: float = 0.0


def _is_temporary(status: int) -> bool:
    # Some proxies, such as Traefik, answer 404 while the service behind them restarts.
    # 500 is a mistake of Vittas, which it would make again with the same data.
    return status in {404, 429} or status > 500


class Connection:
    def __init__(self, address: str, api_key: str) -> None:
        parts = urlsplit(address)
        self._target = f"{parts.scheme}://{parts.netloc.rpartition('@')[2]}"
        self._headers = {
            API_KEY_HEADER: api_key,
            "content-encoding": "gzip",
            "content-type": "application/x-protobuf",
            "user-agent": f"vittas-python/{SDK_VERSION}",
        }
        # The variable that the exporters of OpenTelemetry read as well
        self._certificate = os.environ.get("OTEL_EXPORTER_OTLP_CERTIFICATE") or None
        # How many times in a row, for each kind of data
        self._failures: dict[Signal, int] = {}
        # Whether nobody answered the last time
        self.is_silent = False
        self._problems: dict[Signal, str] = {}
        self._has_dropped = False
        self.open()

    def open(self) -> None:
        """Also in a copy of the process. With the connections of the original, both would read each other's answers."""
        self._session = requests.Session()

    @property
    def is_away(self) -> bool:
        """Whether there is no point in waiting for it."""
        return any(failures >= _PATIENCE for failures in self._failures.values())

    def send(self, signal: Signal, address: str, body: bytes) -> Answer:
        status, headers = self._post(address, body)
        self.is_silent = status is None
        if status is None or _is_temporary(status):
            self._failures[signal] = self._failures.get(signal, 0) + 1
            if self._failures[signal] >= _PATIENCE:
                self._say(signal, self._explain(signal, status))
            asked = headers.get("retry-after", "")
            return Answer(is_away=True, rest=min(float(asked), _LONGEST_ASKED_REST) if asked.isdecimal() else 0.0)
        self._failures.pop(signal, None)
        if status < 300:
            self._works(signal)
        else:
            self._say(signal, self._explain(signal, status, headers.get("location", "")))
        return Answer(is_away=False)

    def _post(self, address: str, body: bytes) -> tuple[int | None, Mapping[str, str]]:
        """Goes around `Session.send`, because tools that measure an app put themselves there. This also follows no
        redirect, after which it would arrive as a GET without the data."""
        try:
            with (
                unheard(),
                self._session.get_adapter(address).send(
                    self._session.prepare_request(requests.Request("POST", address, self._headers, data=body)),
                    timeout=_TIMEOUT,
                    **self._session.merge_environment_settings(address, {}, None, self._certificate, None),
                ) as response,
            ):
                return response.status_code, response.headers
        except Exception:
            return None, {}

    def _explain(self, signal: Signal, status: int | None, location: str = "") -> str:
        if status is None:
            return (
                f"Cannot send data to {self._target}. Check that Vittas is running and the address is right. "
                "Your app keeps working as usual."
            )
        if status in {401, 403}:
            return "The API key is wrong or has been revoked. Find the key on your project's Connect page."
        hint = f". It wants the data at {location}" if location else ""
        return f"{self._target} answered HTTP {status} instead of accepting {signal}{hint}"

    def _say(self, signal: Signal, message: str) -> None:
        is_known = message in self._problems.values()
        self._problems[signal] = message
        if not is_known:
            warn(message)

    def _works(self, signal: Signal) -> None:
        if self._problems.pop(signal, None) is not None and not self._problems:
            self._has_dropped = False
            warn("Sending data works again")

    def give_up(self) -> None:
        """The app may end now, and then nobody would hear why its data is missing."""
        if not self._problems:
            self._say("traces", self._explain("traces", None))

    def dropped(self) -> None:
        if not self._has_dropped:
            self._has_dropped = True
            warn("There is more data than can be sent or kept, so some of it is dropped")
