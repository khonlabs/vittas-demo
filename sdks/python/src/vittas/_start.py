"""Starts the SDK: sending what is measured, and the steps that are the same for every framework."""

import atexit
import threading
from typing import Unpack

from ._core.runtime import Runtime, run, running
from ._core.safely import safely, warn
from ._core.threads import follow_threads
from ._libraries.all import measure_libraries
from ._send.settings import Options, Settings, is_test
from ._send.stop import IS_EMBEDDED, flush_at_the_end
from ._send.uncaught import watch_process, watch_tasks, watch_threads

_starting = threading.Lock()
_said: set[str] = set()


def _say_once(message: str) -> None:
    """A process can have several apps, and all of them start the same way."""
    if message not in _said:
        _said.add(message)
        warn(message)


def _start(framework: str, options: Options, name: str) -> None:
    if is_test():
        return
    settings = Settings(options)
    if settings.is_disabled:
        return
    if not settings.api_key:
        _say_once(
            "No API key is set, so nothing is sent. Set the variables from the Connect page, or put them into .env"
        )
        return
    from ._send.destination import Destination
    from ._send.resource import describe_app

    # All that can go wrong comes first, so that an app is either measured or left alone
    destination = Destination(settings, describe_app(framework, settings, name))
    run(
        Runtime(
            framework,
            destination.tracer,
            layers=settings.layers,
            flush=destination.flush,
            stop=destination.stop,
            offer=safely(destination.offer),
        )
    )
    safely(measure_libraries)()
    safely(follow_threads)()
    safely(destination.capture_logs)()
    atexit.register(destination.flush)
    safely(flush_at_the_end)(destination.flush)
    safely(watch_threads)()
    safely(watch_tasks)()
    if not IS_EMBEDDED:
        watch_process()


def start_for(framework: str, options: Options, name: str = "") -> bool:
    """Says whether the app is measured. Calling it again does nothing.

    Measuring must never stop an app from starting, so wrong settings only cause a warning and the app runs unmeasured.

    `name` is what the framework calls the app, in case nothing else names it."""
    with _starting:
        if (runtime := running()) is not None:
            # Code that is shared with a worker may have started it first
            runtime.framework = runtime.framework or framework
            return True
        try:
            _start(framework, options, name)
        except Exception as error:
            _say_once(f"Could not start. Your app keeps running without sending anything: {error}")
        return running() is not None


def start(**options: Unpack[Options]) -> None:
    """For a process that has no web app, such as the worker of a queue. Calling it again does nothing."""
    start_for("", options)


@safely
def flush() -> None:
    """Sends everything that is waiting, which takes at most two seconds."""
    runtime = running()
    if runtime is not None:
        runtime.flush()
