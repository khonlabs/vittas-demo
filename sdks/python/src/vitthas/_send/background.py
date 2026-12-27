"""One thread that looks at the process every second, and that sends what is waiting when the app stops."""

import os
import threading
from collections.abc import Callable

from vitthas._core.safely import safely

# Metrics are sent every 30 seconds. A pool that is only looked at that often hides a rush of a few seconds.
_INTERVAL = 1.0


class Background:
    def __init__(self, look: Callable[[], None], send: Callable[[], None]) -> None:
        self._look = safely(look)
        self._send = safely(send)
        self._start()
        if hasattr(os, "register_at_fork"):
            # A copy of the process has no threads
            os.register_at_fork(after_in_child=self._start)

    def _start(self) -> None:
        self._is_wanted = threading.Event()
        self._is_sent = threading.Event()
        threading.Thread(target=self._run, args=(self._is_wanted, self._is_sent), name="vitthas", daemon=True).start()

    def _run(self, is_wanted: threading.Event, is_sent: threading.Event) -> None:
        while True:
            if is_wanted.wait(_INTERVAL):
                is_wanted.clear()
                self._send()
                is_sent.set()
            self._look()

    def send(self, timeout: float) -> None:
        """Waits until everything is sent. The work is done by the thread, because Python can start no new one while
        it exits, and a receiver that does not answer must not hold the app for longer."""
        self._is_sent.clear()
        self._is_wanted.set()
        self._is_sent.wait(timeout)
