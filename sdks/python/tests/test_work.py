"""What code of the app can measure by itself, and work that leaves its request."""

import asyncio
import contextvars
import functools
import threading
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from collector import Collector, Span

from vitthas import flush, job, start, trace

person: contextvars.ContextVar[str] = contextvars.ContextVar("person", default="nobody")


@pytest.fixture(scope="module", autouse=True)
def _started(collector: Collector) -> None:
    start(service="shop", endpoint=collector.endpoint, api_key="key")


@pytest.fixture
def pool() -> Iterator[ThreadPoolExecutor]:
    with ThreadPoolExecutor(1) as pool:
        yield pool


@trace
def slow() -> str:
    time.sleep(0.025)
    return person.get()


def clear(collector: Collector) -> None:
    """Also of what an earlier test has not sent yet."""
    flush()
    collector.clear()


def only(collector: Collector) -> Span:
    flush()
    (found,) = collector.traces()
    return found


def test_work_for_a_pool_of_threads_stays_in_its_trace(collector: Collector, pool: ThreadPoolExecutor) -> None:
    async def work() -> None:
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(pool, slow)
        await asyncio.to_thread(slow)

    clear(collector)
    person.set("sharon")
    with job("work"):
        # What the app keeps for a context reaches no thread, with or without the SDK
        assert pool.submit(slow).result() == "nobody"
        asyncio.run(work())
    # The thread goes on with work of nobody
    pool.submit(slow).result()
    assert [step.name for step in only(collector).children] == ["slow", "slow", "slow"]


def test_a_thread_of_the_app_stays_in_the_trace_that_started_it(collector: Collector) -> None:
    class Brewing(threading.Thread):
        def run(self) -> None:
            slow()

    said: list[str] = []
    clear(collector)
    with job("work"):
        threads = [
            threading.Thread(target=slow),
            threading.Thread(target=functools.partial(slow)),
            Brewing(),
            threading.Timer(0, slow),
            # A library may keep its thread for as long as the app runs
            threading.Thread(target=time.sleep, args=(0.001,)),
        ]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
            said.append(thread.name)
    assert [step.name for step in only(collector).children] == ["slow"] * 4
    assert len(said) == 5


def test_a_thread_that_fails_says_so_like_without_the_sdk(collector: Collector) -> None:
    seen: list[Any] = []
    before, threading.excepthook = threading.excepthook, seen.append

    def fail() -> None:
        raise ValueError("no tea")

    try:
        with job("work"):
            thread = threading.Thread(target=fail)
            thread.start()
            thread.join()
    finally:
        threading.excepthook = before
    assert [str(failure.exc_value) for failure in seen] == ["no tea"]
    assert "run" not in vars(thread)


def test_work_that_goes_on_after_the_job_is_still_shown_in_it(collector: Collector) -> None:
    clear(collector)
    with job("work"):
        thread = threading.Thread(target=slow)
        thread.start()
    thread.join()
    trace = only(collector)
    assert trace.step("slow").ended_at > trace.ended_at
