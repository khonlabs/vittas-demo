"""Sending to one receiver. Reports when it starts to fail and when it works again, not on every batch,
which would bury the app's own log."""

import os
import time
from typing import Any, NamedTuple

import requests

from vittas._core.locks import make_lock
from vittas._core.safely import warn

from .logs import unheard
from .settings import Signal

EXPORT_TIMEOUT = 5.0
# The receiver may just be restarting
_FIRST_PAUSE = 0.5
_LONGEST_PAUSE = 2.0


class _Problem(NamedTuple):
    message: str
    # The other kinds of data cannot get through either, so there is no point in saying it three times
    is_everything: bool


def _is_temporary(status: int) -> bool:
    # Some proxies, such as Traefik, answer 404 while the service behind them restarts.
    # 500 is a mistake of Vittas, which it would make again with the same data.
    return status in {404, 429} or status > 500


class Connection:
    def __init__(self, target: str) -> None:
        self._target = target
        self._lock = make_lock()
        self._problems: dict[Signal, _Problem] = {}

    def _explain(self, signal: Signal, status: int | None) -> _Problem:
        if status is None:
            return _Problem(
                f"Cannot send data to {self._target}. Check that Vittas is running and the address is right. "
                "Your app keeps working as usual.",
                is_everything=True,
            )
        if status in {401, 403}:
            return _Problem(
                "The API key is wrong or has been revoked. Find the key on your project's Connect page.",
                is_everything=True,
            )
        return _Problem(
            f"{self._target} answered HTTP {status} instead of accepting {signal}", is_everything=status >= 500
        )

    def is_failing(self, signal: Signal) -> bool:
        return signal in self._problems or any(problem.is_everything for problem in self._problems.values())

    def report(self, signal: Signal, status: int | None) -> None:
        with self._lock:
            was_failing = self.is_failing(signal)
            if status is None or status >= 300:
                self._problems[signal] = problem = self._explain(signal, status)
                message = None if was_failing else problem.message
            else:
                self._problems = {
                    failing: problem
                    for failing, problem in self._problems.items()
                    if failing != signal and not problem.is_everything
                }
                message = "Sending data works again" if was_failing and not self._problems else None
        if message:
            warn(message)


class Route(requests.Session):
    """One kind of data on its way to the receiver.

    The exporters of OpenTelemetry write every failure to the log of the app, and try again for longer than an app
    wants to wait when it stops. So they always hear that it went well, and this decides about the rest."""

    def __init__(self, signal: Signal, connection: Connection) -> None:
        super().__init__()
        self._signal = signal
        self._connection = connection
        self._process = os.getpid()

    def is_failing(self) -> bool:
        return self._connection.is_failing(self._signal)

    def send(self, request: requests.PreparedRequest, **options: Any) -> requests.Response:
        if self._process != os.getpid():
            # Another process shares the open connections, and both would read each other's answers
            self._process = os.getpid()
            for prefix in list(self.adapters):
                self.mount(prefix, requests.adapters.HTTPAdapter())
        self._connection.report(self._signal, self._deliver(request, options))
        answer = requests.Response()
        answer.status_code = 200
        answer._content = b""
        answer.request = request
        return answer

    def _deliver(self, request: requests.PreparedRequest, options: dict[str, Any]) -> int | None:
        until = time.monotonic() + EXPORT_TIMEOUT
        pause = _FIRST_PAUSE
        while True:
            options["timeout"] = max(until - time.monotonic(), 0.1)
            try:
                with unheard(), super().send(request, **options) as response:
                    status: int | None = response.status_code
            except requests.RequestException:
                status = None
            is_final = status is not None and not _is_temporary(status)
            if is_final or self.is_failing() or time.monotonic() + pause > until:
                return status
            time.sleep(pause)
            pause = min(pause * 2, _LONGEST_PAUSE)
