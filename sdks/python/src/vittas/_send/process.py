"""What a slow request cannot tell about itself, because the whole process is short of something."""

import asyncio
import contextvars
import gc
import math
import os
import sys
import threading
import time
from collections import deque
from collections.abc import Callable
from pathlib import Path

from .metrics import gauge, histogram

_STATM = Path("/proc/self/statm")
# Where Linux says how much of the processors a container may use
_GROUP = Path("/proc/self/cgroup")
_GROUPS = Path("/sys/fs/cgroup")
# How often the event loop is asked whether it is on time
_LOOP_INTERVAL = 0.02
_NOWHERE = contextvars.Context()
# More than there are until the metrics are sent. Nobody takes them away while that hangs.
_MAX_WAITING = 4_096


def _resident_memory() -> float:
    """Linux says how much there is now, and the others only the most that there ever was."""
    if _STATM.exists():
        return int(_STATM.read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE")
    import resource

    most = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return most if sys.platform == "darwin" else most * 1024


def _limit_of_container() -> float:
    """In whole processors, because Node.js counts them like this too."""
    try:
        group = _GROUP.read_text().removeprefix("0::/").strip()
        quota, period = (_GROUPS / group / "cpu.max").read_text().split()
        return int(quota) // int(period)
    except (OSError, ValueError):
        # There is none
        return math.inf


def _processors() -> float:
    """That this process may use, which can be fewer than the machine has."""
    allowed = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count() or 1
    return max(min(allowed, _limit_of_container()), 1)


def _processor_share() -> Callable[[], float]:
    """How much this process used of what it could have since the last time it was asked, so 1 means that it is short of
    processors."""
    used, at = time.process_time(), time.monotonic()

    def read() -> float:
        nonlocal used, at
        now_used, now = time.process_time(), time.monotonic()
        # A copy of the process starts to count again
        share = max(now_used - used, 0) / (now - at) / _processors()
        used, at = now_used, now
        return share

    return read


def _measure_collections() -> None:
    """While Python looks for memory to free, the app stands still."""
    duration = histogram(
        "cpython.gc.duration",
        unit="s",
        description="How long the app stood still to free memory",
        boundaries=[0.00001, 0.00005, 0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1],
    )
    started_at = 0

    def watch(phase: str, info: dict[str, int]) -> None:
        nonlocal started_at
        if phase == "start":
            started_at = time.perf_counter_ns()
        elif started_at:
            waiting.append(((time.perf_counter_ns() - started_at) / 1e9, info["generation"]))
            started_at = 0

    # A collection can start in the middle of anything, also while the library of the metrics holds a lock
    waiting: deque[tuple[float, int]] = deque(maxlen=_MAX_WAITING)
    gc.callbacks.append(watch)

    def record() -> None:
        while waiting:
            seconds, generation = waiting.pop()
            duration.record(seconds, {"cpython.gc.generation": generation})

    _looks.append(record)


_looks: list[Callable[[], None]] = []


def look() -> None:
    for each in _looks:
        each()


class LoopDelay:
    """While the event loop is busy with one thing, every other request has to wait. No trace shows that wait."""

    def __init__(self) -> None:
        # Nobody would read what is measured while metrics are turned off
        self.is_wanted = False
        self._delays: deque[float] = deque(maxlen=_MAX_WAITING)
        self._watched: asyncio.AbstractEventLoop | None = None

    def watch(self) -> None:
        """Watches the loop that is running now. A server has one for each process. An app can have more for work of
        its own, and those don't take turns."""
        if not self.is_wanted or (self._watched is not None and not self._watched.is_closed()):
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            # An app can also run on a loop that is not from Python
            return
        self._watched = loop
        gauge(
            "asyncio.eventloop.delay.p99",
            self._slowest,
            unit="s",
            description="How late the slowest 1% of checks were",
        )
        self._check(loop, loop.time())

    def _check(self, loop: asyncio.AbstractEventLoop, due: float) -> None:
        now = loop.time()
        self._delays.append(max(now - due, 0))
        # In the context of nothing, or it would hold on to the request that started this
        loop.call_later(_LOOP_INTERVAL, self._check, loop, now + _LOOP_INTERVAL, context=_NOWHERE)

    def _slowest(self) -> float:
        measured, self._delays = self._delays, deque(maxlen=_MAX_WAITING)
        delays = sorted(measured)
        return delays[int(len(delays) * 0.99)] if delays else 0


loop_delay = LoopDelay()


def measure_process() -> None:
    loop_delay.is_wanted = True
    gauge("process.memory.usage", _resident_memory, unit="By", description="Memory that the process holds")
    gauge("process.cpu.utilization", _processor_share(), unit="1", description="Share of all processors of the machine")
    gauge(
        "process.thread.count",
        threading.active_count,
        unit="{thread}",
        description="Threads that Python runs, which take turns",
    )
    _measure_collections()
