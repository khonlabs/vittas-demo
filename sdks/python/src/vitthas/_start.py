"""Starts the SDK: sending traces, logs and metrics, and the steps that are the same for every framework."""

import atexit
import functools
import logging
import threading
from collections.abc import Callable
from typing import Unpack
from urllib.parse import urlsplit

from opentelemetry import metrics, propagate, trace
from opentelemetry.exporter.otlp.proto.http import Compression
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.sdk.metrics import Counter, MeterProvider, SimpleFixedSizeExemplarReservoir
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.metrics.view import View
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.trace.sampling import ALWAYS_ON
from opentelemetry.sdk.util.instrumentation import InstrumentationScope
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

from ._core.runtime import Runtime, run, running
from ._core.safely import safely, warn
from ._core.threads import follow_threads
from ._libraries.all import measure_libraries
from ._send import logs, pools, process
from ._send.background import Background
from ._send.cleaned_span import SCOPE, Cleaner
from ._send.connection import EXPORT_TIMEOUT, Connection, Route
from ._send.exporter import OwnExporter
from ._send.own_span import OwnTracer
from ._send.resource import AppResource, describe_app
from ._send.settings import API_KEY_HEADER, Options, Settings, Signal, is_test
from ._send.stop import IS_EMBEDDED, flush_at_the_end
from ._send.uncaught import watch_uncaught
from ._version import SDK_VERSION

# The first trace should show up as soon as the user tries a request
_BATCH_INTERVAL_MS = 1_000
# Above this, new spans and logs are dropped. Better than using memory without end while the receiver does not answer.
_MAX_QUEUE = 8_192
_MAX_BATCH = 2_048
# Often enough to see a short peak, and rare enough to cost nothing
_METRICS_INTERVAL_MS = 30_000
# Vitthas leads from a counter to the requests behind it, and on its own OpenTelemetry remembers only one of them
_COUNTED = View(
    instrument_type=Counter,
    exemplar_reservoir_factory=lambda _: functools.partial(SimpleFixedSizeExemplarReservoir, size=4),
)
# How much longer the app may take to exit in order to send the last data
_EXIT_TIMEOUT = 2.0

# These write to the log of the app for every batch that did not fit. The connection says once what is wrong.
_NOISY = (
    "opentelemetry.sdk._shared_internal",
    "opentelemetry.sdk.trace.export",
    "opentelemetry.sdk._logs._internal.export",
    "opentelemetry.sdk.logs._internal.export",
    "opentelemetry.sdk.metrics._internal.export",
)


class _Destination:
    """Where the data goes, and how."""

    def __init__(self, settings: Settings, resource: AppResource) -> None:
        self.resource = resource
        self._settings = settings
        address = urlsplit(settings.endpoint("traces"))
        self._connection = Connection(f"{address.scheme}://{address.netloc.rpartition('@')[2]}")
        self._flushes: list[tuple[Route, Callable[[int], object]]] = []

    def _route(self, signal: Signal, flush: Callable[[int], object]) -> Route:
        route = Route(signal, self._connection)
        self._flushes.append((route, flush))
        return route

    def send_traces(self) -> tuple[TracerProvider, OwnTracer]:
        """Gives the way for spans that others make, and the shorter one for our own."""
        # The receiver decides which traces to keep, so the stats count every request
        provider = TracerProvider(sampler=ALWAYS_ON, resource=self.resource, shutdown_on_exit=False)
        route = self._route("traces", provider.force_flush)
        batches = BatchSpanProcessor(
            OwnExporter(self._settings.endpoint("traces"), self._settings.api_key, route),
            max_queue_size=_MAX_QUEUE,
            schedule_delay_millis=_BATCH_INTERVAL_MS,
            max_export_batch_size=_MAX_BATCH,
            export_timeout_millis=EXPORT_TIMEOUT * 1000,
        )
        provider.add_span_processor(Cleaner(batches))
        return provider, OwnTracer(batches.on_end, self.resource, InstrumentationScope(SCOPE, SDK_VERSION))

    def send_logs(self) -> None:
        provider = logs.LoggerProvider(resource=self.resource, shutdown_on_exit=False)
        exporter = logs.OTLPLogExporter(
            endpoint=self._settings.endpoint("logs"),
            headers={API_KEY_HEADER: self._settings.api_key},
            timeout=EXPORT_TIMEOUT,
            compression=Compression.Gzip,
            session=self._route("logs", provider.force_flush),
        )
        provider.add_log_record_processor(
            logs.BatchLogRecordProcessor(
                exporter,
                max_queue_size=_MAX_QUEUE,
                schedule_delay_millis=_BATCH_INTERVAL_MS,
                max_export_batch_size=_MAX_BATCH,
                export_timeout_millis=EXPORT_TIMEOUT * 1000,
            )
        )
        logs.capture(provider)

    def send_metrics(self) -> None:
        def flush(timeout: int) -> None:
            provider.force_flush(timeout)

        exporter = OTLPMetricExporter(
            endpoint=self._settings.endpoint("metrics"),
            headers={API_KEY_HEADER: self._settings.api_key},
            timeout=EXPORT_TIMEOUT,
            compression=Compression.Gzip,
            session=self._route("metrics", flush),
        )
        reader = PeriodicExportingMetricReader(
            exporter, export_interval_millis=_METRICS_INTERVAL_MS, export_timeout_millis=EXPORT_TIMEOUT * 1000
        )
        provider = MeterProvider([reader], resource=self.resource, shutdown_on_exit=False, views=[_COUNTED])
        metrics.set_meter_provider(provider)
        process.measure_process()
        pools.measure_pools()

    def flush(self) -> None:
        for route, flush in self._flushes:
            # A receiver that is not answering will not do so now
            if not route.is_failing():
                flush(int(EXPORT_TIMEOUT * 1000))

    def give_up(self) -> None:
        """The app may end now, and then nobody would hear why its data is missing."""
        self._connection.report("traces", None)


def _has_own_provider() -> bool:
    """OpenTelemetry has a stand-in until an app sets a provider."""
    return not isinstance(trace.get_tracer_provider(), trace.ProxyTracerProvider)


def _join_own_setup(framework: str, settings: Settings) -> None:
    warn("This app already sets up OpenTelemetry, so only framework steps are added and sent the way you configured")
    provider = trace.get_tracer_provider()

    def flush() -> None:
        if isinstance(provider, TracerProvider):
            provider.force_flush(int(_EXIT_TIMEOUT * 1000))

    run(
        Runtime(
            framework,
            provider.get_tracer(SCOPE, SDK_VERSION),
            owns_provider=False,
            layers=settings.options.get("layers", {}),
            flush=flush,
        )
    )


def _start(framework: str, settings: Settings, name: str) -> None:
    if _has_own_provider():
        _join_own_setup(framework, settings)
        return
    destination = _Destination(settings, describe_app(framework, settings, name))
    provider, tracer = destination.send_traces()
    if settings.sends("logs"):
        destination.send_logs()
    if settings.sends("metrics"):
        destination.send_metrics()
    for noisy in _NOISY:
        logging.getLogger(noisy).disabled = True
    trace.set_tracer_provider(provider)
    propagate.set_global_textmap(TraceContextTextMapPropagator())
    background = Background(look=pools.look, send=destination.flush)

    def flush() -> None:
        if not background.send(_EXIT_TIMEOUT):
            destination.give_up()

    run(
        Runtime(
            framework,
            tracer,
            owns_provider=True,
            layers=settings.options.get("layers", {}),
            flush=flush,
        )
    )
    atexit.register(flush)
    flush_at_the_end(flush)
    if not IS_EMBEDDED:
        watch_uncaught()


_starting = threading.Lock()
_has_warned = False


def start_for(framework: str, options: Options, name: str = "") -> bool:
    """Says whether the app is measured. Calling it again does nothing.

    Measuring must never stop an app from starting, so wrong settings only cause a warning and the app runs unmeasured.

    `name` is what the framework calls the app, in case nothing else names it."""
    global _has_warned
    with _starting:
        if (runtime := running()) is not None:
            # Code that is shared with a worker may have started it first
            runtime.framework = runtime.framework or framework
            return True
        if is_test():
            return False
        settings = Settings(options)
        if settings.is_disabled:
            return False
        if not settings.api_key:
            if not _has_warned:
                _has_warned = True
                warn(
                    "No API key is set, so nothing is sent. "
                    "Set the variables from the Connect page, or put them into .env"
                )
            return False
        try:
            _start(framework, settings, name)
            measure_libraries()
            follow_threads()
        except Exception as error:
            warn(f"Could not start. Your app keeps running without sending anything: {error}")
        return running() is not None


def start(**options: Unpack[Options]) -> None:
    """For a process that has no FastAPI or Django, such as the worker of a queue. Calling it again does nothing."""
    start_for("", options)


@safely
def flush() -> None:
    """Sends everything that is waiting, which takes at most two seconds."""
    runtime = running()
    if runtime is not None:
        runtime.flush()
