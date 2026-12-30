"""Locks for what threads change together."""

import threading

from .forks import in_each_copy


def make_lock() -> threading.RLock:
    """For as long as the process runs, and for each copy that a server makes of it.

    The same thread can open it twice, because Python frees memory of the app at any moment, which can end a step."""
    lock = threading.RLock()
    # A copy has none of the threads, so nobody would open a lock that one of them held
    in_each_copy(lock._at_fork_reinit)  # type: ignore[attr-defined]
    return lock
