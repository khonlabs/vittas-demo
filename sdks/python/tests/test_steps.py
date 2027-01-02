"""How steps, exceptions and jobs are described."""

import contextlib
import gc
import inspect
import pickle
import threading
import time
import weakref
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import pytest
from collector import Collector, Span
from opentelemetry import baggage, context
from opentelemetry.trace import get_tracer
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, text

from vittas import counter, flush, gauge, headers, histogram, job, record_error, start, trace
from vittas._core.step import Step


class OrderMissingError(Exception):
    pass


@pytest.fixture(scope="module", autouse=True)
def _started(collector: Collector) -> None:
    start(
        service="shop",
        version="1.2.0",
        environment="test",
        endpoint=collector.endpoint,
        api_key="key",
    )


@pytest.fixture
def measure(collector: Collector) -> Callable[[Callable[[], Any]], Span]:
    """Does the work in a job, and gives its trace."""

    def run(work: Callable[[], Any]) -> Span:
        flush()
        collector.clear()
        try:
            with job("work"):
                work()
        except Exception:
            pass
        flush()
        (found,) = collector.traces()
        return found

    return run


Measure = Callable[[Callable[[], Any]], Span]


@trace
class Orders:
    def read(self, order: int) -> None:
        time.sleep(0.025)

    def find(self, order: int) -> None:
        self._look_up(order)

    def _look_up(self, order: int) -> None:
        try:
            {}[order]
        except KeyError as error:
            raise OrderMissingError(f"Order {order} does not exist, password=hunter2") from error

    @staticmethod
    def count() -> int:
        time.sleep(0.025)
        return 1

    @classmethod
    def make(cls) -> "Orders":
        time.sleep(0.025)
        return cls()


def test_every_public_method_of_a_class_is_a_step(measure: Measure) -> None:
    def work() -> None:
        Orders().read(1)
        assert Orders.count() == 1
        assert isinstance(Orders.make(), Orders)

    request = measure(work)
    assert [step.name for step in request.children] == ["Orders.read", "Orders.count", "Orders.make"]
    assert request.step("Orders.read")["fw.module"] == "test_steps"
    assert request.step("Orders.read").layer == "provider"


def test_steps_that_did_nothing_are_left_out(measure: Measure) -> None:
    @trace
    def quick() -> None: ...

    @trace
    def calls_something() -> None:
        quick()
        with trace("the slow part"):
            time.sleep(0.025)

    assert measure(calls_something).tree() == (
        "work [job: job]\n  calls_something [provider: service function]\n"
        "    the slow part [provider: service function]"
    )


def test_an_exception_is_recorded_once_with_what_caused_it(measure: Measure) -> None:
    @trace
    def show() -> None:
        Orders().find(4)

    request = measure(show)
    (error,) = [error for step in request.walk() for error in step.errors]
    assert request.step("Orders.find").errors == [error]
    assert error["exception.type"] == "KeyError"
    assert "hunter2" not in str(request)
    assert all(step.failed for step in request.walk())
    assert "_look_up" in error["exception.stacktrace"]
    assert "vittas/" not in error["exception.stacktrace"]


def test_code_that_a_library_was_compiled_from_does_not_belong_to_the_app(measure: Measure) -> None:
    def work() -> None:
        with create_engine("sqlite://").connect() as connection:
            connection.execute(text("SELECT 1 WHERE 1 = 0")).one()

    (error,) = measure(work).errors
    assert error["exception.type"] == "sqlalchemy.exc.NoResultFound"
    assert 'File "site-packages/sqlalchemy/' in error["exception.stacktrace"]
    assert 'File "sqlalchemy/' not in error["exception.stacktrace"]


def test_an_exception_that_other_instrumentation_recorded_has_no_values(measure: Measure) -> None:
    def work() -> None:
        with get_tracer("opentelemetry.instrumentation.psycopg2").start_as_current_span("INSERT"):
            try:
                raise ValueError('invalid input syntax for type integer: "ada@example.com"')
            except ValueError as error:
                raise OrderMissingError("duplicate key\nDETAIL:  Key (email)=(bob@example.com) exists.") from error

    query = measure(work).step("INSERT")
    (error,) = query.errors
    assert query.failed
    assert query.message == "OrderMissingError: duplicate key"
    assert error["exception.message"] == "duplicate key"
    assert error["exception.stacktrace"].endswith("\ntest_steps.OrderMissingError: duplicate key")
    assert "in work\n" in error["exception.stacktrace"]
    assert "example.com" not in str(query)


def test_an_exception_that_the_app_dealt_with_is_not_a_failure(measure: Measure) -> None:
    def work() -> None:
        with pytest.raises(OrderMissingError):
            Orders().find(4)

    request = measure(work)
    assert not request.failed
    assert not request.step("Orders.find").failed
    assert request.step("Orders.find")["error.type"]


class Row:
    """What a function has in its hands when something goes wrong."""


def test_a_job_that_goes_on_for_long_lets_go_of_what_the_app_dealt_with(measure: Measure) -> None:
    rows: weakref.WeakSet[Row] = weakref.WeakSet()

    @trace
    def add(number: int) -> None:
        row = Row()
        rows.add(row)
        raise OrderMissingError(f"Order {number}")

    def work() -> None:
        for number in range(1_000):
            with contextlib.suppress(OrderMissingError):
                add(number)
        gc.collect()
        kept.append((len(rows), sum(isinstance(each, Step) for each in gc.get_objects())))

    kept: list[tuple[int, int]] = []
    request = measure(work)
    ((held, waiting),) = kept
    assert held < 50
    assert waiting < 300
    assert len(request.children) == 1_000
    assert not any(step.failed for step in request.walk())
    assert request.children[0]["error.type"] == request.children[-1]["error.type"] == "test_steps.OrderMissingError"


def test_a_job_that_is_over_holds_on_to_nothing_that_failed_in_it(measure: Measure) -> None:
    rows: weakref.WeakSet[Row] = weakref.WeakSet()

    @trace
    def add() -> None:
        row = Row()
        rows.add(row)
        raise OrderMissingError

    def handled() -> None:
        with contextlib.suppress(OrderMissingError):
            add()

    # Python frees an object right away, unless something still leads to it
    gc.disable()
    try:
        measure(handled)
        measure(add)
        assert not rows
    finally:
        gc.enable()


def test_a_job_can_say_that_it_failed_without_raising(measure: Measure) -> None:
    def work() -> None:
        try:
            Orders().find(4)
        except OrderMissingError as error:
            record_error(error)

    request = measure(work)
    assert request.failed
    assert len([error for step in request.walk() for error in step.errors]) == 1


def test_a_job_continues_the_trace_of_the_message(measure: Measure, collector: Collector) -> None:
    sent: dict[str, str] = {}
    request = measure(lambda: sent.update(headers()))
    flush()
    collector.clear()
    with job("receipts", headers=sent):
        pass
    flush()
    (receipt,) = collector.spans
    assert (receipt.trace, receipt.parent) == (request.trace, request.id)


@pytest.mark.parametrize("flag", ["00", "01"])
def test_a_message_that_a_job_sends_says_the_same_about_sampling_as_the_one_it_got(
    collector: Collector, flag: str
) -> None:
    flush()
    collector.clear()
    with job("work", headers={"traceparent": f"00-{'a' * 32}-{'b' * 16}-{flag}"}):
        sent = headers()
        with job("next", headers=sent):
            pass
    flush()
    work, following = sorted(collector.spans, key=lambda span: span.name, reverse=True)
    assert sent["traceparent"] == f"00-{'a' * 32}-{work.id}-{flag}"
    assert (following.trace, following.parent) == ("a" * 32, work.id)


def test_a_job_that_waited_too_long_gets_its_own_trace(measure: Measure, collector: Collector) -> None:
    sent: dict[str, str] = {}
    request = measure(lambda: sent.update(headers()))
    sent["vittas-sent-at"] = str(int(time.time() * 1000) - 61_000)
    with job("receipts", headers=sent):
        pass
    flush()
    assert collector.spans[-1].trace != request.trace


def test_a_function_that_calls_itself_stops_adding_steps(measure: Measure) -> None:
    @trace
    def dig(depth: int) -> None:
        if depth:
            dig(depth - 1)
        else:
            time.sleep(0.025)

    assert len(list(measure(lambda: dig(300)).walk())) == 101


def test_the_app_and_its_process_are_described(measure: Measure) -> None:
    about = measure(lambda: None).resource
    assert about["service.name"] == "shop"
    assert about["service.version"] == "1.2.0"
    assert about["deployment.environment.name"] == "test"
    assert about["process.runtime.name"] == "cpython"
    assert {"host.name", "service.instance.id", "process.creation.time"} <= about.keys()


def test_metrics_of_the_app_and_of_the_process(collector: Collector) -> None:
    collector.clear()
    with job("work"):
        counter("orders", description="Orders that were made").add(2, {"tea": "oolong"})
        histogram("weight", unit="g").record(50)
    gauge("queue", lambda: 7)
    flush()

    def names() -> set[str]:
        found = {name for name, *_ in collector.metrics}
        return found if "queue" in found else set()

    assert {"orders", "weight", "queue"} <= collector.wait_for(names)
    (about, point) = next((about, point) for name, about, point, _ in collector.metrics if name == "orders")
    assert about == {"tea": "oolong"}
    assert point.as_int or point.as_double == 2


def test_a_metric_leads_to_what_was_measured_in_it(collector: Collector) -> None:
    def points(metric: str) -> list[Any]:
        return [point for name, _, point, _ in collector.metrics if name == metric and point.exemplars]

    flush()
    collector.clear()
    for grams in (10, 60, 200):
        with job(f"pack {grams} g"):
            counter("packed").add(1)
            histogram("packed.weight", unit="g").record(grams)
    flush()
    (packed,), (weight,) = collector.wait_for(lambda: points("packed")), points("packed.weight")
    traces = {trace.trace: trace for trace in collector.traces()}
    assert {example.trace_id.hex() for example in packed.exemplars} == traces.keys()
    for example in weight.exemplars:
        trace = traces[example.trace_id.hex()]
        assert trace.name == f"pack {example.as_double or example.as_int:g} g"
        assert trace.id == example.span_id.hex()
    # A trace leads to how its process did
    (_, _, _, process) = collector.metrics[0]
    assert {trace.resource["service.instance.id"] for trace in traces.values()} == {process["service.instance.id"]}


def test_a_method_stays_what_it_was_for_everyone_who_looks_at_it() -> None:
    class Plain:
        def read(self, order: int, *, fast: bool = False) -> str:
            """Reads an order."""
            return f"{order} {fast}"

        @classmethod
        def make(cls) -> "Plain":
            return cls()

    signatures = [inspect.signature(function) for function in (Plain.read, Plain.make)]
    Plain.read.event = "read"  # type: ignore[attr-defined]
    measured = trace(Plain)
    assert measured is Plain
    assert [inspect.signature(function) for function in (Plain.read, Plain.make)] == signatures
    assert (Plain.read.__doc__, Plain.read.event) == ("Reads an order.", "read")  # type: ignore[attr-defined]
    assert Plain.make().read(1, fast=True) == "1 True"


def test_an_exception_that_cannot_say_what_it_is_stays_the_exception_of_the_app(measure: Measure) -> None:
    class SilentError(Exception):
        def __str__(self) -> str:
            raise RuntimeError("cannot say")

    raised = []

    def work() -> None:
        try:
            with trace("step"):
                raise SilentError
        except SilentError as error:
            raised.append(error)
            raise

    request = measure(work)
    assert len(raised) == 1
    assert request.failed
    assert request.step("step")["error.type"].endswith("SilentError")


def test_steps_in_another_thread_belong_to_the_job_that_started_it(measure: Measure) -> None:
    @trace
    def brew() -> None:
        time.sleep(0.025)

    def work() -> None:
        with ThreadPoolExecutor(1) as pool:
            pool.submit(brew).result()
        thread = threading.Thread(target=brew)
        thread.start()
        thread.join()

    assert [step.name for step in measure(work).children] == ["brew", "brew"]


def test_what_an_exception_holds_is_let_go_as_soon_as_the_app_has_dealt_with_it(measure: Measure) -> None:
    """Such as the lock on a file, which the app may want again in the same request."""
    rows: weakref.WeakSet[Row] = weakref.WeakSet()
    held = []

    @trace
    def add(kind: type[Exception]) -> None:
        row = Row()
        rows.add(row)
        raise kind("No row")

    def work() -> None:
        for kind in (OrderMissingError, ValueError):
            with contextlib.suppress(kind):
                add(kind)
            held.append(len(rows))

    gc.disable()
    try:
        measure(work)
    finally:
        gc.enable()
    assert held == [0, 0]


def test_an_exception_can_go_to_another_process(measure: Measure) -> None:
    caught = []

    @trace
    def add() -> None:
        raise ValueError("No row")

    def work() -> None:
        try:
            add()
        except ValueError as error:
            caught.append(pickle.dumps(error))

    measure(work)
    assert b"vittas._core" not in caught[0]
    assert repr(pickle.loads(caught[0])) == "ValueError('No row')"


def test_what_the_app_puts_into_the_context_in_a_step_stays_there(measure: Measure) -> None:
    """A hook starts a span of the app, and another one ends it."""
    seen = []

    @trace
    def start() -> object:
        return context.attach(baggage.set_baggage("tenant", "a"))

    @trace
    def stop(token: Any) -> None:
        context.detach(token)

    @trace
    def between() -> None:
        time.sleep(0.03)

    def work() -> None:
        token = start()
        seen.append(baggage.get_baggage("tenant"))
        between()
        stop(token)
        seen.append(baggage.get_baggage("tenant"))
        between()

    request = measure(work)
    assert seen == ["a", None]
    assert [step.name.rpartition(".")[2] for step in request.children].count("between") == 2


def test_a_key_that_the_caller_chose_is_no_name_of_a_field(measure: Measure) -> None:
    class Tea(BaseModel):
        grams: int

    class Menu(BaseModel):
        prices: dict[str, int]
        teas: dict[str, Tea] = Field(alias="allTeas")
        shelves: dict[str, list[dict[str, int]]]
        best: Tea

    given = {
        "prices": {"ann_0812345678": "x"},
        "allTeas": {"ann": {"grams": "x"}},
        "shelves": {"ann": [{"bob": "x"}]},
        "best": {"grams": "x"},
    }
    request = measure(lambda: Menu.model_validate(given))
    assert request.errors[0]["exception.message"].splitlines()[1:] == [
        "prices.*: int_parsing",
        "allTeas.*.grams: int_parsing",
        "shelves.*.*.*: int_parsing",
        "best.grams: int_parsing",
    ]
