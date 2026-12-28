package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Threads;
import io.opentelemetry.api.metrics.MeterProvider;
import io.opentelemetry.api.trace.propagation.W3CTraceContextPropagator;
import io.opentelemetry.context.propagation.ContextPropagators;
import io.opentelemetry.exporter.otlp.http.logs.OtlpHttpLogRecordExporter;
import io.opentelemetry.exporter.otlp.http.metrics.OtlpHttpMetricExporter;
import io.opentelemetry.exporter.otlp.http.trace.OtlpHttpSpanExporter;
import io.opentelemetry.sdk.OpenTelemetrySdk;
import io.opentelemetry.sdk.OpenTelemetrySdkBuilder;
import io.opentelemetry.sdk.common.CompletableResultCode;
import io.opentelemetry.sdk.common.export.RetryPolicy;
import io.opentelemetry.sdk.logs.LogLimits;
import io.opentelemetry.sdk.logs.SdkLoggerProvider;
import io.opentelemetry.sdk.logs.data.LogRecordData;
import io.opentelemetry.sdk.logs.export.BatchLogRecordProcessor;
import io.opentelemetry.sdk.logs.export.LogRecordExporter;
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
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.SpanLimits;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.export.BatchSpanProcessor;
import io.opentelemetry.sdk.trace.export.SpanExporter;
import io.opentelemetry.sdk.trace.samplers.Sampler;
import java.net.URI;
import java.time.Duration;
import java.util.Collection;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/** Sends everything that the SDK measures. The app never waits for it. */
final class Pipeline {

  /** The first trace should show up as soon as the user tries a request. */
  private static final Duration BATCH_INTERVAL = Duration.ofSeconds(1);

  /**
   * Above this, new spans and logs are dropped. Better than using memory without end while the
   * receiver does not answer.
   */
  private static final int MAX_QUEUE = 8_192;

  private static final int MAX_BATCH = 512;

  /** Often enough to see a short peak, and rare enough to cost nothing. */
  private static final Duration METRICS_INTERVAL = Duration.ofSeconds(30);

  private static final Duration EXPORT_TIMEOUT = Duration.ofSeconds(5);

  /** How much longer the app may take to exit in order to send the last data. */
  private static final Duration EXIT_TIMEOUT = Duration.ofSeconds(2);

  /** Longer text is a payload that slipped in, not a description of the problem. */
  static final int MAX_VALUE_LENGTH = 16_384;

  private static final RetryPolicy RETRIES =
      RetryPolicy.builder()
          .setMaxAttempts(4)
          .setInitialBackoff(Duration.ofMillis(500))
          .setMaxBackoff(Duration.ofSeconds(2))
          .build();

  /** Older versions of OpenTelemetry have threads that keep an app from ending. */
  static final ExecutorService THREADS =
      Executors.newCachedThreadPool(Threads.named("vittas-send"));

  private static final View NOTHING = View.builder().setAggregation(Aggregation.drop()).build();

  private final Settings settings;
  private final Resource resource;
  private final Connection connection;

  /** How to send what is waiting of each kind of data. */
  private final Map<Signal, Supplier<CompletableResultCode>> outlets = new EnumMap<>(Signal.class);

  Pipeline(String framework, Settings settings) {
    URI endpoint = settings.endpointOf(Signal.TRACES);
    this.settings = settings;
    this.connection = new Connection(endpoint.getScheme() + "://" + endpoint.getRawAuthority());
    this.resource = AppResource.describe(framework, settings);
  }

  OpenTelemetrySdk build() {
    OpenTelemetrySdkBuilder sdk =
        OpenTelemetrySdk.builder()
            .setPropagators(ContextPropagators.create(W3CTraceContextPropagator.getInstance()));
    SdkTracerProvider traces = traces();
    outlets.put(Signal.TRACES, traces::forceFlush);
    sdk.setTracerProvider(traces);
    if (settings.sendsLogs()) {
      SdkLoggerProvider logs = logs();
      outlets.put(Signal.LOGS, logs::forceFlush);
      sdk.setLoggerProvider(logs);
    }
    if (settings.sendsMetrics()) {
      SdkMeterProvider metrics = metrics();
      outlets.put(Signal.METRICS, metrics::forceFlush);
      sdk.setMeterProvider(metrics);
    }
    return sdk.build();
  }

  /** Sends everything that is waiting, unless the receiver is not answering anyway. */
  void flush() {
    List<CompletableResultCode> sending =
        outlets.entrySet().stream()
            .filter(outlet -> !connection.isFailing(outlet.getKey()))
            .map(outlet -> outlet.getValue().get())
            .toList();
    CompletableResultCode.ofAll(sending).join(EXIT_TIMEOUT.toMillis(), TimeUnit.MILLISECONDS);
  }

  private String endpointOf(Signal signal) {
    return settings.endpointOf(signal).toString();
  }

  private SdkTracerProvider traces() {
    Route route = new Route(Signal.TRACES, connection);
    OtlpHttpSpanExporter exporter =
        OtlpHttpSpanExporter.builder()
            .setEndpoint(endpointOf(Signal.TRACES))
            .addHeader(Settings.API_KEY_HEADER, settings.apiKey())
            .setCompression("gzip")
            .setTimeout(EXPORT_TIMEOUT)
            .setExecutorService(THREADS)
            .setRetryPolicy(RETRIES)
            // The metrics are about the app, not about the SDK
            .setMeterProvider(MeterProvider.noop())
            .build();
    BatchSpanProcessor batches =
        BatchSpanProcessor.builder(new RoutedSpans(exporter, route))
            .setScheduleDelay(BATCH_INTERVAL)
            .setMaxQueueSize(MAX_QUEUE)
            .setMaxExportBatchSize(MAX_BATCH)
            .setExporterTimeout(EXPORT_TIMEOUT)
            .build();
    return SdkTracerProvider.builder()
        // The receiver decides which traces to keep, so the stats count every request
        .setSampler(Sampler.alwaysOn())
        .setResource(resource)
        .setSpanLimits(SpanLimits.builder().setMaxAttributeValueLength(MAX_VALUE_LENGTH).build())
        .addSpanProcessor(new SurroundingSteps())
        .addSpanProcessor(batches)
        .build();
  }

  private SdkLoggerProvider logs() {
    Route route = new Route(Signal.LOGS, connection);
    OtlpHttpLogRecordExporter exporter =
        OtlpHttpLogRecordExporter.builder()
            .setEndpoint(endpointOf(Signal.LOGS))
            .addHeader(Settings.API_KEY_HEADER, settings.apiKey())
            .setCompression("gzip")
            .setTimeout(EXPORT_TIMEOUT)
            .setExecutorService(THREADS)
            .setRetryPolicy(RETRIES)
            .setMeterProvider(MeterProvider.noop())
            .build();
    BatchLogRecordProcessor batches =
        BatchLogRecordProcessor.builder(new RoutedLogs(exporter, route))
            .setScheduleDelay(BATCH_INTERVAL)
            .setMaxQueueSize(MAX_QUEUE)
            .setMaxExportBatchSize(MAX_BATCH)
            .setExporterTimeout(EXPORT_TIMEOUT)
            .build();
    return SdkLoggerProvider.builder()
        .setResource(resource)
        // They get shorter after the search for secrets
        .setLogLimits(
            () -> LogLimits.builder().setMaxAttributeValueLength(2 * MAX_VALUE_LENGTH).build())
        .addLogRecordProcessor((context, line) -> SurroundingSteps.keep(context))
        .addLogRecordProcessor(batches)
        .build();
  }

  private SdkMeterProvider metrics() {
    Route route = new Route(Signal.METRICS, connection);
    OtlpHttpMetricExporter exporter =
        OtlpHttpMetricExporter.builder()
            .setEndpoint(endpointOf(Signal.METRICS))
            .addHeader(Settings.API_KEY_HEADER, settings.apiKey())
            .setCompression("gzip")
            .setTimeout(EXPORT_TIMEOUT)
            .setExecutorService(THREADS)
            .setRetryPolicy(RETRIES)
            .build();
    return SdkMeterProvider.builder()
        .setResource(resource)
        // What OpenTelemetry says about its own work
        .registerView(InstrumentSelector.builder().setName("otel.sdk.*").build(), NOTHING)
        .registerView(InstrumentSelector.builder().setName("otlp.exporter.*").build(), NOTHING)
        .registerMetricReader(
            PeriodicMetricReader.builder(new RoutedMetrics(exporter, route))
                .setInterval(METRICS_INTERVAL)
                .build())
        .build();
  }

  private record RoutedSpans(SpanExporter exporter, Route route) implements SpanExporter {

    @Override
    public CompletableResultCode export(Collection<SpanData> spans) {
      List<SpanData> cleaned = CleanedSpan.cleanAll(spans);
      return route.send(() -> exporter.export(cleaned));
    }

    @Override
    public CompletableResultCode flush() {
      return exporter.flush();
    }

    @Override
    public CompletableResultCode shutdown() {
      return exporter.shutdown();
    }
  }

  private record RoutedLogs(LogRecordExporter exporter, Route route) implements LogRecordExporter {

    @Override
    public CompletableResultCode export(Collection<LogRecordData> lines) {
      List<LogRecordData> cleaned = lines.stream().map(CleanedLog::clean).toList();
      return route.send(() -> exporter.export(cleaned));
    }

    @Override
    public CompletableResultCode flush() {
      return exporter.flush();
    }

    @Override
    public CompletableResultCode shutdown() {
      return exporter.shutdown();
    }
  }

  private record RoutedMetrics(MetricExporter exporter, Route route) implements MetricExporter {

    @Override
    public CompletableResultCode export(Collection<MetricData> metrics) {
      return route.send(() -> exporter.export(metrics));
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
      return exporter.getAggregationTemporality(type);
    }

    @Override
    public CompletableResultCode flush() {
      return exporter.flush();
    }

    @Override
    public CompletableResultCode shutdown() {
      return exporter.shutdown();
    }
  }
}
