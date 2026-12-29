"""What Vittas gets from Celery, with real workers. They need the Redis of `bun run infra`."""

import os
import signal
import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
import redis
from celery import signals
from collector import Collector, Span

from vittas import flush, job, start

BROKER = f"redis://{os.environ.get('REDIS_ADDRESS', '127.0.0.1:6379')}/5"


@pytest.fixture(scope="module")
def shop(collector: Collector) -> Any:
    start(service="shop", endpoint=collector.endpoint, api_key="key")
    os.environ["SHOP_BROKER"] = BROKER
    from apps import celery_shop

    return celery_shop


@pytest.fixture(params=["solo", "prefork", "threads"])
def worker(request: Any, collector: Collector) -> Iterator[subprocess.Popen[bytes]]:
    redis.Redis.from_url(BROKER).flushdb()
    process = subprocess.Popen(
        [
            *(Path(sys.executable).parent / "celery", "-A", "apps.celery_shop", "worker"),
            *("--pool", request.param, "--concurrency", "2", "--without-gossip", "--without-mingle"),
        ],
        cwd=Path(__file__).parent,
        env={
            **os.environ,
            "SHOP_BROKER": BROKER,
            "OTEL_EXPORTER_OTLP_HEADERS": "x-vittas-key=key",
            "OTEL_EXPORTER_OTLP_ENDPOINT": collector.endpoint,
        },
    )
    yield process
    process.send_signal(signal.SIGTERM)
    process.wait(20)


def _tasks(collector: Collector, name: str, count: int = 1) -> Callable[[], list[Span]]:
    def find() -> list[Span]:
        found = [span for span in collector.spans if span.name == name and span.kind == "consumer"]
        return found if len(found) >= count else []

    return find


def test_a_task_continues_the_trace_of_whoever_asked_for_it(
    shop: Any, collector: Collector, worker: subprocess.Popen[bytes]
) -> None:
    collector.clear()
    with job("work"):
        shop.brew.delay("oolong")
        shop.order.delay("matcha")
        shop.look.delay("sencha")
    flush()
    collector.wait_for(_tasks(collector, "serve the tea"), timeout=12)
    collector.wait_for(_tasks(collector, "apps.celery_shop.order", count=2), timeout=12)
    collector.wait_for(_tasks(collector, "apps.celery_shop.look"), timeout=12)
    (trace,) = collector.traces()

    brew = trace.step("apps.celery_shop.brew")
    assert brew.resource["service.name"] == "shop-worker"
    assert brew.layer == "job"
    assert "fw.name" not in brew.attributes
    assert brew["messaging.system"] == "celery"
    assert brew["messaging.destination.name"] == "apps.celery_shop.brew"
    assert brew["celery.task.attempt"] == 1
    assert brew["celery.task.waited_ms"] >= 0
    assert "oolong" not in str(trace)

    sent = trace.step("send apps.celery_shop.brew")
    assert (sent.layer, sent.kind, sent["fw.native"]) == ("external", "producer", "Celery task")
    assert brew.parent == sent.id
    # How the queue keeps its messages does not matter
    assert not any(step.layer == "db" for step in trace.walk())
    assert brew.step("serve the tea").parent == brew.step("send serve the tea").id

    line = collector.wait_for(lambda: [line for line in collector.lines if line.message == "Brewing"])[0]
    assert (line.trace, line.span) == (trace.trace, brew.id)
    # Celery writes that a task failed, and puts the arguments of the task next to the line, where nobody sees them
    of_celery = collector.wait_for(lambda: [line for line in collector.lines if line.logger == "celery.app.trace"])
    assert not any("data" in line.attributes for line in of_celery)

    runs = sorted(_tasks(collector, "apps.celery_shop.order")(), key=lambda run: run["celery.task.attempt"])
    assert [run["celery.task.attempt"] for run in runs] == [1, 2]
    for run in runs:
        assert run.failed
        assert run["error.type"] == "apps.celery_shop.OutOfStockError"
        assert run.message == "No matcha left"
        stack = run.errors[0]["exception.stacktrace"]
        assert "in order" in stack
        # The tool that runs the app is no code of the app
        assert 'File "celery"' not in stack
    assert not trace.step("apps.celery_shop.look").failed


def test_a_task_that_runs_right_away_is_a_part_of_the_request(shop: Any, collector: Collector) -> None:
    collector.clear()
    shop.app.conf.task_always_eager = True
    with job("work"):
        shop.serve.delay("oolong")
    shop.app.conf.task_always_eager = False
    flush()
    (trace,) = collector.traces()
    assert [(step.name, step.layer) for step in trace.children] == [("serve the tea", "job")]


def test_a_task_that_fails_right_away_is_a_failure_of_the_request(shop: Any, collector: Collector) -> None:
    collector.clear()
    shop.app.conf.update(task_always_eager=True, task_eager_propagates=True)
    with pytest.raises(shop.OutOfStockError), job("work"):
        shop.sell.delay("matcha")
    shop.app.conf.update(task_always_eager=False, task_eager_propagates=False)
    flush()
    (trace,) = collector.traces()
    task = trace.step("apps.celery_shop.sell")
    assert (trace.failed, task.failed) == (True, True)
    assert [(step.name, len(step.errors)) for step in trace.walk() if step.errors] == [(task.name, 1)]


def test_the_trace_that_the_app_puts_into_a_message_by_itself_stays(shop: Any) -> None:
    sent: list[Any] = []

    def look(headers: Any = None, **_: Any) -> None:
        sent.append({**headers})

    signals.before_task_publish.connect(look)
    own = f"00-{'ab' * 16}-{'cd' * 8}-01"
    with job("work"):
        shop.look.apply_async(("sencha",), headers={"traceparent": own})
    signals.before_task_publish.disconnect(look)
    (headers,) = sent
    assert headers["traceparent"] == own
    assert headers["vittas-traceparent"] not in {None, own}
