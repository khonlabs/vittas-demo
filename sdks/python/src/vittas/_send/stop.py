"""Ways in which a process ends without running what Python runs at its end. What is still waiting goes out before."""

import asyncio
import importlib
import signal
import sys
import threading
from collections.abc import Callable
from types import FrameType
from typing import Any

from vittas._core.functions import patch
from vittas._core.imports import when_imported

Flush = Callable[[], None]

# These servers are written in C and have Python inside. They handle signals and exceptions without telling Python.
IS_EMBEDDED = not {"uwsgi", "mod_wsgi"}.isdisjoint(sys.modules)


def _watch_signal(flush: Flush) -> None:
    """`docker stop` ends a process with this signal, right in the middle of its work unless something handles it.
    Servers that do so set their own handler in place of this one."""
    is_main = threading.current_thread() is threading.main_thread()
    if not is_main or signal.getsignal(signal.SIGTERM) is not signal.SIG_DFL:
        return

    def stop(number: int, _: FrameType | None) -> None:
        flush()
        signal.signal(number, signal.SIG_DFL)
        signal.raise_signal(number)

    signal.signal(signal.SIGTERM, stop)


def _watch_uvicorn(flush: Flush) -> None:
    """It sends the signal to itself again when all requests have ended."""
    from uvicorn.server import Server

    def around(original: Any) -> Any:
        async def shutdown(self: Server, *args: Any, **kwargs: Any) -> None:
            await original(self, *args, **kwargs)
            await asyncio.to_thread(flush)

        return shutdown

    patch(Server, "shutdown", around)


def _watch_children(library: str, flush: Flush) -> None:
    """A process that copied itself ends without the functions of `atexit`, but has a list of its own."""
    util = importlib.import_module(library)

    def at_exit(flush: Flush) -> None:
        util.Finalize(None, flush, exitpriority=0)

    # A copy starts with an empty list
    util.register_after_fork(flush, at_exit)
    process = importlib.import_module(library.replace("util", "process"))
    if getattr(process.current_process(), "_parent_pid", None) is not None:
        # The SDK starts in a copy
        at_exit(flush)


def _watch_uwsgi(flush: Flush) -> None:
    """It runs one function of its own choice at the end, and none of `atexit`."""
    uwsgi: Any = sys.modules["uwsgi"]
    original = getattr(uwsgi, "atexit", None)

    def at_exit() -> None:
        if original is not None:
            original()
        flush()

    uwsgi.atexit = at_exit


def flush_at_the_end(flush: Flush) -> None:
    if not IS_EMBEDDED:
        _watch_signal(flush)
    if "uwsgi" in sys.modules:
        _watch_uwsgi(flush)
    when_imported("uvicorn.server", lambda: _watch_uvicorn(flush))
    # The second one is a version of the first one that Celery uses
    when_imported("multiprocessing.util", lambda: _watch_children("multiprocessing.util", flush))
    when_imported("billiard.util", lambda: _watch_children("billiard.util", flush))
