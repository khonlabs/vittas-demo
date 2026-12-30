"""How others wake up a thread of the SDK, and wait until it has done its work."""

import threading
from queue import Empty, SimpleQueue
from typing import NoReturn


class Bell:
    """One for each thread. A handler of a signal can run in the middle of anything here, on the same thread. The queue
    is made for that, unlike the locks and events of `threading`."""

    def __init__(self) -> None:
        # Nothing to wake up for, or the lock that whoever waits for the end holds
        self._rings: SimpleQueue[threading.Lock | None] = SimpleQueue()
        self._waiting: list[threading.Lock] = []
        self._in_vain: threading.Lock | None = None

    def ring(self) -> None:
        self._rings.put(None)

    def ask(self, timeout: float) -> bool:
        """Waits until the thread has done everything, and says whether it did. The thread works and not whoever asks,
        because Python can start no new one while it exits, and work that hangs must not hold the app for longer."""
        # Servers ask more than once when they stop. While the last one still waits in vain, so would this one.
        if self._in_vain is not None and not self._in_vain.acquire(blocking=False):
            return False
        self._in_vain = None
        is_done = threading.Lock()
        is_done.acquire()
        self._rings.put(is_done)
        if is_done.acquire(timeout=timeout):
            return True
        self._in_vain = is_done
        return False

    def wait(self, timeout: float) -> bool:
        """For the thread. Goes on when the bell rings or the time is up, and says whether someone began to wait."""
        try:
            is_done = self._rings.get(timeout=timeout)
        except Empty:
            return False
        if is_done is None:
            return False
        self._waiting.append(is_done)
        return True

    @property
    def is_awaited(self) -> bool:
        """For the thread. Whether someone still waits."""
        return bool(self._waiting)

    def sleep(self) -> NoReturn:
        """For the thread, when a copy of the process has its own. With gevent, the one of the original goes on there.
        It must not end, because Python does not know it there and would write a long error into the log of the app."""
        while True:
            self._rings.get()

    def tell(self) -> None:
        """For the thread, when it has done everything."""
        waiting, self._waiting = self._waiting, []
        for is_done in waiting:
            is_done.release()
