"""Where everything that the SDK measures goes to. Loaded when the SDK starts, because an app without a key should not
wait for the libraries that this needs."""

import functools
import os
import re
import sys
import threading
import time
from collections.abc import Sequence
from typing import Any

from opentelemetry import trace
from opentelemetry.context import Context
from opentelemetry.exporter.otlp.proto.common.metrics_encoder import encode_metrics
from opentelemetry.sdk.metrics import Counter, ExemplarFilter, MeterProvider, SimpleFixedSizeExemplarReservoir
from opentelemetry.sdk.metrics.export import MetricReader, MetricsData
from opentelemetry.sdk.metrics.view import View
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.sampling import ALWAYS_ON, Decision, ParentBased, Sampler, SamplingResult
from opentelemetry.sdk.util.instrumentation import InstrumentationScope

from vittas._core.forks import in_each_copy, is_only_copied
from vittas._core.safely import safely
from vittas._version import SDK_VERSION

from . import logs, metrics, pools, process
from .bell import Bell
from .cleaned_span import SCOPE, Cleaner
from .connection import Connection
from .encode import encode_lines, encode_spans
from .outbox import Encode, Outbox, Sender, Weigh
from .own_span import OwnTracer
from .resource import AppResource
from .settings import Settings, Signal
from .weight import weight_of_line, weight_of_metrics, weight_of_span

# Often enough to see a short peak, and rare enough to cost nothing
_METRICS_INTERVAL = 30.0
# How much longer the app may take to exit in order to send the last data
_EXIT_TIMEOUT = 2.0
# The same for a process that the app only copied for one piece of work, while a request waits for it
_COPY_EXIT_TIMEOUT = 0.5
# How much of that a number can take that the app reads from somewhere else
_READ_TIMEOUT = 0.5
# Vittas leads from a counter to the requests behind it, and on its own OpenTelemetry remembers only one of them
_COUNTED = View(
    instrument_type=Counter,
    exemplar_reservoir_factory=lambda _: functools.partial(SimpleFixedSizeExemplarReservoir, size=4),
)


class _InTrace(ExemplarFilter):
    """Leads from a number to every trace, because Vittas also gets those that others do not keep."""

    def should_sample(self, value: float, time_unix_nano: int, attributes: Any, context: Context) -> bool:
        return trace.get_current_span(context).get_span_context().is_valid


class _RecordOnly(Sampler):
    """For a trace that whoever started it does not keep. Vittas gets it, and other services hear what was decided."""

    def should_sample(self, parent_context: Context | None, *_: Any, **__: Any) -> SamplingResult:
        state = trace.get_current_span(parent_context).get_span_context().trace_state
        return SamplingResult(Decision.RECORD_ONLY, trace_state=state)

    def get_description(self) -> str:
        return "RecordOnly"


_KEEPS_DECISION = ParentBased(
    ALWAYS_ON, remote_parent_not_sampled=_RecordOnly(), local_parent_not_sampled=_RecordOnly()
)


class _Reader(MetricReader):
    def __init__(self, outbox: Outbox) -> None:
        super().__init__()
        self._outbox = outbox

    def _receive_metrics(self, metrics_data: MetricsData, *_: Any, **__: Any) -> None:
        self._outbox.add(metrics_data)

    def shutdown(self, *_: Any, **__: Any) -> None:
        pass


def _encode_metrics(collected: Sequence[MetricsData]) -> bytes:
    # Two messages of protobuf after each other are one with the content of both
    return b"".join(encode_metrics(each).SerializeToString() for each in collected)


class _Metrics:
    """Reads all numbers from time to time, in a thread of its own, because an app can give us a number that takes
    long to read. That must not keep the traces waiting."""

    def __init__(self, resource: AppResource, outbox: Outbox) -> None:
        self._resource = resource
        self._outbox = outbox
        self._is_stopped = False
        self.start()
        process.measure_process()
        pools.measure_pools()

    def start(self) -> None:
        """Counts from zero, also in a copy of the process. Otherwise it would add what the original has counted."""
        reader = _Reader(self._outbox)
        provider = MeterProvider(
            [reader], resource=self._resource, exemplar_filter=_InTrace(), shutdown_on_exit=False, views=[_COUNTED]
        )
        metrics.connect(provider.get_meter(SCOPE, SDK_VERSION))
        self._bell = Bell()
        if is_only_copied():
            return
        threading.Thread(target=self._run, args=(self._bell, reader), name="vittas-metrics", daemon=True).start()

    def _run(self, bell: Bell, reader: MetricReader) -> None:
        collect = safely(reader.collect)
        while True:
            bell.wait(_METRICS_INTERVAL)
            if bell is not self._bell:
                bell.sleep()
            if self._is_stopped:
                bell.tell()
                return
            collect()
            bell.tell()

    def stop(self) -> None:
        self._is_stopped = True

    def collect(self) -> None:
        if self._is_stopped:
            return
        self._bell.ask(_READ_TIMEOUT)


# Libraries that measure the requests that the SDK measures already. Vittas would show each of them twice.
_WEB = re.compile(r"^opentelemetry\.instrumentation\.(?:asgi|django|fastapi|flask|starlette|wsgi)(?:\.|$)")


class _Offered(TracerProvider):
    """What other libraries get from the SDK."""

    def get_tracer(self, instrumenting_module_name: str, *args: Any, **options: Any) -> trace.Tracer:
        if _WEB.match(instrumenting_module_name or ""):
            return trace.NoOpTracer()
        return super().get_tracer(instrumenting_module_name, *args, **options)


class Destination:
    def __init__(self, settings: Settings, resource: AppResource) -> None:
        self._resource = resource
        self._connection = Connection(settings.endpoint("traces"), settings.api_key)

        def outbox(signal: Signal, encode: Encode, weigh: Weigh) -> Outbox:
            return Outbox(signal, settings.endpoint(signal), encode, weigh, self._connection)

        spans = outbox("traces", encode_spans, weight_of_span)
        self._lines = outbox("logs", self._encode_lines, weight_of_line)
        numbers = outbox("metrics", _encode_metrics, weight_of_metrics)
        self.tracer = OwnTracer(spans.add, resource, InstrumentationScope(SCOPE, SDK_VERSION))
        # The receiver decides which traces to keep, so the stats count every request
        self._provider = _Offered(sampler=_KEEPS_DECISION, resource=resource, shutdown_on_exit=False)
        self._provider.add_span_processor(Cleaner(spans.add))
        self._sends_logs = settings.sends("logs")
        self._metrics = _Metrics(resource, numbers) if settings.sends("metrics") else None
        self._sender = Sender(self._connection, [spans, self._lines, numbers], look=pools.look)
        self._process = self._original = os.getpid()
        in_each_copy(self._start_again)

    def _encode_lines(self, lines: Sequence[Any]) -> bytes:
        return encode_lines(self._resource, logs.clean_lines(lines))

    def _start_again(self) -> None:
        self._sender.start_again()
        if self._metrics is not None:
            self._metrics.start()
        self._process = os.getpid()

    def capture_logs(self) -> None:
        if self._sends_logs:
            logs.capture(self._lines.add)

    def offer(self) -> bool:
        """Lets libraries that use OpenTelemetry send to Vittas. An app that has set it up for itself keeps it as it
        is, and the SDK runs next to it."""
        if isinstance(trace.get_tracer_provider(), trace.ProxyTracerProvider):
            trace.set_tracer_provider(self._provider)
        return trace.get_tracer_provider() is self._provider

    def stop(self) -> None:
        """Sends no more numbers about this process. What the app has written to its log still arrives."""
        if self._metrics is not None:
            self._metrics.stop()

    def _is_helper(self) -> bool:
        """The workers of most servers are copies as well, but not made with `multiprocessing`."""
        library = sys.modules.get("multiprocessing.process")
        return self._process != self._original and library is not None and library.parent_process() is not None

    def flush(self) -> None:
        if self._process != os.getpid() or is_only_copied():
            # Either a copy that has to stop before it did anything, or what it was copied from
            return
        until = time.monotonic() + (_COPY_EXIT_TIMEOUT if self._is_helper() else _EXIT_TIMEOUT)
        if self._metrics is not None:
            self._metrics.collect()
        if not self._sender.flush(max(until - time.monotonic(), 0)):
            self._connection.give_up()
