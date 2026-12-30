"""Servers such as Gunicorn load the app once and then copy the process for each worker."""

import os
import sys
from collections.abc import Callable
from typing import Any

from .imports import when_imported
from .safely import safely

_works: list[Callable[[], object]] = []
_process = os.getpid()
_is_copy = False


def _enter() -> None:
    """A server can say it in more than one way."""
    global _process, _is_copy
    if _process != os.getpid():
        _process, _is_copy = os.getpid(), True
        for work in _works:
            safely(work)()


def in_each_copy(work: Callable[[], object]) -> None:
    """Does the work first thing in every copy of the process, in the order in which it was asked for."""
    _works.append(work)


def is_only_copied() -> bool:
    """Whether this process loads the app and then only makes workers of itself, as with uWSGI.

    It must have no thread. uWSGI copies the lock of the interpreter as it is, and when a thread waits for it at that
    moment, the copy can stop forever."""
    uwsgi: Any = sys.modules.get("uwsgi")
    return uwsgi is not None and not _is_copy and uwsgi.worker_id() == 0


@safely
def _watch_uwsgi() -> None:
    """It copies the process without telling Python, and calls this one function."""
    uwsgi: Any = sys.modules["uwsgi"]
    original = getattr(uwsgi, "post_fork_hook", None)

    def enter() -> None:
        _enter()
        if original is not None:
            original()

    uwsgi.post_fork_hook = enter
    # Puts its own function there when the app imports it later, with a list for everyone else
    when_imported("uwsgidecorators", lambda: sys.modules["uwsgidecorators"].postfork_chain.insert(0, _enter))


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_enter)
if "uwsgi" in sys.modules:
    _watch_uwsgi()
