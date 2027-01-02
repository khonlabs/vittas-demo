package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.core.Threads;
import io.opentelemetry.api.trace.propagation.W3CTraceContextPropagator;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.propagation.ContextPropagators;
import io.opentelemetry.sdk.OpenTelemetrySdk;
import io.opentelemetry.sdk.OpenTelemetrySdkBuilder;
import io.opentelemetry.sdk.common.CompletableResultCode;
import io.opentelemetry.sdk.logs.LogLimits;
import io.opentelemetry.sdk.logs.SdkLoggerProvider;
import io.opentelemetry.sdk.logs.data.LogRecordData;
import io.opentelemetry.sdk.metrics.Aggregation;
import io.opentelemetry.sdk.metrics.InstrumentSelector;
import io.opentelemetry.sdk.metrics.InstrumentType;
import io.opentelemetry.sdk.metrics.SdkMeterProvider;
import io.opentelemetry.sdk.metrics.View;
import io.opentelemetry.sdk.metrics.data.AggregationTemporality;
import io.opentelemetry.sdk.metrics.data.MetricData;
import io.opentelemetry.sdk.metrics.export.MetricExporter;
import io.opentelemetry.sdk.metrics.export.PeriodicMetricReader;
import io.opentelemetry.sdk.resources.Resource;
import io.opentelemetry.sdk.trace.ReadWriteSpan;
import io.opentelemetry.sdk.trace.ReadableSpan;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.SpanLimits;
import io.opentelemetry.sdk.trace.SpanProcessor;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.samplers.Sampler;
import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/** Sends everything that the SDK measures. The app never waits for it. */
final class Pipeline {

  /** Often enough to see a short peak, and rare enough to cost nothing. */
  private static final Duration METRICS_INTERVAL = Duration.ofSeconds(30);

  /** How much longer the app may take to exit in order to send the last data. */
  private static final Duration EXIT_TIMEOUT = Duration.ofSeconds(2);

  /** Longer text is a payload that slipped in, not a description of the problem. */
  static final int MAX_VALUE_LENGTH = 16_384;

  static final ExecutorService THREADS =
      Executors.newCachedThreadPool(Threads.named("vittas-send"));

  private static final View NOTHING = View.builder().setAggregation(Aggregation.drop()).build();

  private final Settings settings;
  private final Resource app;
  private final Connection connection;
  private final HttpClient client;

  private final List<Outbox> outboxes = new ArrayList<>();

  /** Hands over what is waiting of each kind of data. */
  private final List<Runnable> collectors = new ArrayList<>();

  Pipeline(String framework, Settings settings) {
    URI endpoint = settings.endpointOf(Signal.TRACES);
    this.settings = settings;
    this.connection =
        new Connection(endpoint.getScheme() + "://" + endpoint.getRawAuthority(), Safely::warn);
    this.app = AppResource.describe(framework, settings);
    this.client =
        HttpClient.newBuilder()
            // Vittas speaks nothing newer, and asking for it can confuse a proxy
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Outbox.TIMEOUT)
            .executor(THREADS)
            .build();
  }

  OpenTelemetrySdk build() {
    OpenTelemetrySdkBuilder sdk =
        OpenTelemetrySdk.builder()
            .setPropagators(ContextPropagators.create(W3CTraceContextPropagator.getInstance()))
            .setTracerProvider(traces());
    if (settings.sendsLogs()) {
      sdk.setLoggerProvider(logs());
    }
    if (settings.sendsMetrics()) {
      sdk.setMeterProvider(metrics());
    }
    return sdk.build();
  }

  /** Sends everything that is waiting, unless the receiver is not answering anyway. */
  void flush() {
    long deadline = System.nanoTime() + EXIT_TIMEOUT.toNanos();
    collectors.forEach(Safely::run);
    try {
      for (Outbox outbox : outboxes) {
        outbox.await(deadline);
      }
    } catch (InterruptedException stopped) {
      Thread.currentThread().interrupt();
    }
  }

  private Outbox outboxOf(Signal signal) {
    Outbox outbox = new Outbox(signal, settings, client, connection);
    outboxes.add(outbox);
    return outbox;
  }

  private SdkTracerProvider traces() {
    Batches<SpanData> spans =
        new Batches<>(
            Signal.TRACES,
            Weight::of,
            batch ->
                Otlp.pack(app, batch, SpanData::getInstrumentationScopeInfo, PackedSpan::write),
            outboxOf(Signal.TRACES),
            connection);
    collectors.add(spans::packAll);
    return SdkTracerProvider.builder()
        // The receiver decides which traces to keep, so the stats count every request
        .setSampler(Sampler.alwaysOn())
        .setResource(app)
        .setSpanLimits(SpanLimits.builder().setMaxAttributeValueLength(MAX_VALUE_LENGTH).build())
        .addSpanProcessor(new EndedSpans(spans))
        .build();
  }

  private SdkLoggerProvider logs() {
    Batches<LogRecordData> lines =
        new Batches<>(
            Signal.LOGS,
            Weight::of,
            batch ->
                Otlp.pack(
                    app, batch, LogRecordData::getInstrumentationScopeInfo, PackedLine::write),
            outboxOf(Signal.LOGS),
            connection);
    collectors.add(lines::packAll);
    return SdkLoggerProvider.builder()
        .setResource(app)
        // They get shorter after the search for secrets
        .setLogLimits(
            () -> LogLimits.builder().setMaxAttributeValueLength(2 * MAX_VALUE_LENGTH).build())
        .addLogRecordProcessor((context, line) -> {
          EndedSpans.keepStepAround(context);
          lines.add(line.toLogRecordData(), false);
        })
        .build();
  }

  private SdkMeterProvider metrics() {
    PeriodicMetricReader reader =
        PeriodicMetricReader.builder(new Metrics(app, outboxOf(Signal.METRICS)))
            .setInterval(METRICS_INTERVAL)
            .build();
    // Reading them takes no time, because sending is left to the outbox
    collectors.add(() -> reader.forceFlush().join(1, TimeUnit.SECONDS));
    return SdkMeterProvider.builder()
        .setResource(app)
        // What OpenTelemetry says about its own work
        .registerView(InstrumentSelector.builder().setName("otel.sdk.*").build(), NOTHING)
        .registerMetricReader(reader)
        .build();
  }

  /** Takes every span once it has ended. */
  private record EndedSpans(Batches<SpanData> spans) implements SpanProcessor {

    /**
     * Makes sure that a step is sent when something from outside the SDK starts inside it, such as
     * a span of the app or a line of its log.
     */
    static void keepStepAround(Context context) {
      Step.in(context).keep();
    }

    @Override
    public void onStart(Context parent, ReadWriteSpan span) {
      keepStepAround(parent);
    }

    /** The SDK keeps its own steps, so this is about the spans of others. */
    @Override
    public boolean isStartRequired() {
      return true;
    }

    @Override
    public void onEnd(ReadableSpan span) {
      boolean isEntry =
          !span.getParentSpanContext().isValid() || span.getParentSpanContext().isRemote();
      spans.add(span.toSpanData(), isEntry);
    }

    @Override
    public boolean isEndRequired() {
      return true;
    }
  }

  /** OpenTelemetry reads the metrics by itself, and this packs what it read. */
  private record Metrics(Resource app, Outbox outbox) implements MetricExporter {

    @Override
    public CompletableResultCode export(Collection<MetricData> metrics) {
      if (!metrics.isEmpty()) {
        outbox.post(
            List.copyOf(metrics),
            some ->
                Otlp.pack(app, some, MetricData::getInstrumentationScopeInfo, PackedMetric::write));
      }
      return CompletableResultCode.ofSuccess();
    }

    /** Fits values of every size, so nobody has to choose buckets. */
    @Override
    public Aggregation getDefaultAggregation(InstrumentType type) {
      return type == InstrumentType.HISTOGRAM
          ? Aggregation.base2ExponentialBucketHistogram()
          : Aggregation.defaultAggregation();
    }

    @Override
    public AggregationTemporality getAggregationTemporality(InstrumentType type) {
      return AggregationTemporality.CUMULATIVE;
    }

    @Override
    public CompletableResultCode flush() {
      return CompletableResultCode.ofSuccess();
    }

    @Override
    public CompletableResultCode shutdown() {
      return CompletableResultCode.ofSuccess();
    }
  }
}
