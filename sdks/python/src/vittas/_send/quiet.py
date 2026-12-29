"""What the SDK does while it sends is not a part of what the app does."""

import threading
from collections.abc import Iterator
from contextlib import contextmanager


class _Thread(threading.local):
    is_unheard = False


_thread = _Thread()


def is_unheard() -> bool:
    return _thread.is_unheard


@contextmanager
def unheard() -> Iterator[None]:
    """What the HTTP client writes into the log here does not belong into the log of the app."""
    _thread.is_unheard = True
    try:
        yield
    finally:
        _thread.is_unheard = False
