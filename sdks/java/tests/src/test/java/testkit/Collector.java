package testkit;

import com.google.protobuf.ByteString;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.github.khonlabs.vittas.Vittas;
import io.opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest;
import io.opentelemetry.proto.collector.metrics.v1.ExportMetricsServiceRequest;
import io.opentelemetry.proto.collector.trace.v1.ExportTraceServiceRequest;
import io.opentelemetry.proto.common.v1.AnyValue;
import io.opentelemetry.proto.common.v1.KeyValue;
import io.opentelemetry.proto.metrics.v1.Exemplar;
import io.opentelemetry.proto.metrics.v1.NumberDataPoint;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Predicate;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import java.util.zip.GZIPInputStream;

/** Takes the place of the receiver of Vittas, and remembers what it got. */
public final class Collector {

  /** The SDK starts once in a process, so every test shares one. */
  public static final Collector SHARED = new Collector();

  public final List<Span> spans = new CopyOnWriteArrayList<>();
  public final List<Log> logs = new CopyOnWriteArrayList<>();
  public final List<Metric> metrics = new CopyOnWriteArrayList<>();

  /** The headers of the last request of the SDK. */
  public final Map<String, List<String>> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);

  private final HttpServer server;

  public Collector() {
    try {
      server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    } catch (IOException thrown) {
      throw new IllegalStateException(thrown);
    }
    server.createContext("/v1/", this::receive);
    server.start();
  }

  public String address() {
    return "http://localhost:" + server.getAddress().getPort();
  }

  private void receive(HttpExchange exchange) throws IOException {
    headers.putAll(exchange.getRequestHeaders());
    boolean isPacked = "gzip".equals(exchange.getRequestHeaders().getFirst("Content-Encoding"));
    InputStream sent = exchange.getRequestBody();
    // An app with its own OpenTelemetry may not pack what it sends
    try (InputStream body = isPacked ? new GZIPInputStream(sent) : sent) {
      switch (exchange.getRequestURI().getPath()) {
        case "/v1/traces" -> read(ExportTraceServiceRequest.parseFrom(body));
        case "/v1/logs" -> read(ExportLogsServiceRequest.parseFrom(body));
        default -> read(ExportMetricsServiceRequest.parseFrom(body));
      }
    }
    exchange.sendResponseHeaders(200, -1);
    exchange.close();
  }

  /**
   * Adds everything in a message at once. A request can come before its own steps in there, and a
   * test that found the request may look for them right away.
   */
  private void read(ExportTraceServiceRequest request) {
    spans.addAll(
        request.getResourceSpansList().stream()
            .flatMap(app -> {
              Map<String, String> resource = read(app.getResource().getAttributesList());
              return app.getScopeSpansList().stream()
                  .flatMap(scope -> scope.getSpansList().stream())
                  .map(span -> read(span, resource));
            })
            .toList());
  }

  private static Span read(io.opentelemetry.proto.trace.v1.Span span, Map<String, String> app) {
    return new Span(
        hex(span.getTraceId()),
        hex(span.getSpanId()),
        hex(span.getParentSpanId()),
        span.getName(),
        span.getKind().name().replace("SPAN_KIND_", "").toLowerCase(),
        span.getFlags(),
        span.getStartTimeUnixNano(),
        span.getEndTimeUnixNano(),
        read(span.getAttributesList()),
        span.getStatus().getCodeValue() == 2,
        span.getStatus().getMessage(),
        span.getEventsList().stream().map(event -> read(event.getAttributesList())).toList(),
        app);
  }

  private void read(ExportLogsServiceRequest request) {
    request.getResourceLogsList().stream()
        .flatMap(app -> app.getScopeLogsList().stream())
        .flatMap(scope -> scope.getLogRecordsList().stream())
        .map(line ->
            new Log(
                hex(line.getTraceId()),
                hex(line.getSpanId()),
                line.getSeverityText(),
                text(line.getBody()),
                read(line.getAttributesList())))
        .forEach(logs::add);
  }

  private void read(ExportMetricsServiceRequest request) {
    request.getResourceMetricsList().stream()
        .flatMap(app -> app.getScopeMetricsList().stream())
        .flatMap(scope -> scope.getMetricsList().stream())
        .flatMap(Collector::read)
        .forEach(metrics::add);
  }

  private static Stream<Metric> read(io.opentelemetry.proto.metrics.v1.Metric metric) {
    Stream<Metric> numbers =
        Stream.concat(
                metric.getGauge().getDataPointsList().stream(),
                metric.getSum().getDataPointsList().stream())
            .map(point ->
                new Metric(
                    metric.getName(),
                    metric.getUnit(),
                    point.getValueCase() == NumberDataPoint.ValueCase.AS_INT
                        ? point.getAsInt()
                        : point.getAsDouble(),
                    read(point.getAttributesList()),
                    exemplars(point.getExemplarsList())));
    Stream<Metric> histograms =
        metric.getExponentialHistogram().getDataPointsList().stream()
            .map(point ->
                new Metric(
                    metric.getName(),
                    metric.getUnit(),
                    point.getSum(),
                    read(point.getAttributesList()),
                    exemplars(point.getExemplarsList())));
    return Stream.concat(numbers, histograms);
  }

  private static List<Metric.Exemplar> exemplars(List<Exemplar> sent) {
    return sent.stream()
        .map(one ->
            new Metric.Exemplar(
                hex(one.getTraceId()), hex(one.getSpanId()), one.getAsDouble() + one.getAsInt()))
        .toList();
  }

  private static Map<String, String> read(List<KeyValue> attributes) {
    Map<String, String> values = new TreeMap<>();
    attributes.forEach(attribute -> values.put(attribute.getKey(), text(attribute.getValue())));
    return values;
  }

  private static String text(AnyValue value) {
    return switch (value.getValueCase()) {
      case STRING_VALUE -> value.getStringValue();
      case INT_VALUE -> String.valueOf(value.getIntValue());
      case DOUBLE_VALUE -> String.valueOf(value.getDoubleValue());
      case BOOL_VALUE -> String.valueOf(value.getBoolValue());
      default -> value.toString();
    };
  }

  private static String hex(ByteString id) {
    return HexFormat.of().formatHex(id.toByteArray());
  }

  /** The trace of a request or job, once it has ended and so has every request inside it. */
  public Trace trace(String id) {
    List<Span> found =
        await(
            "the trace " + id,
            () -> {
              List<Span> all = matching(spans, span -> span.traceId().equals(id));
              Set<String> known = all.stream().map(Span::id).collect(Collectors.toSet());
              known.addAll(Set.of("", Client.CALLER));
              return known.containsAll(all.stream().map(Span::parentId).toList()) ? all : List.of();
            });
    return new Trace(found);
  }

  /** The trace of a request that left work behind, once that work has ended too. */
  public Trace traceWith(String id, String lastStep) {
    await(
        lastStep, () -> matching(spans, s -> s.traceId().equals(id) && s.name().equals(lastStep)));
    await(
        "the request",
        () -> matching(spans, s -> s.traceId().equals(id) && s.parentId().equals(Client.CALLER)));
    return trace(id);
  }

  /** The trace of the first request or job with this name. */
  public Trace traceOf(String name) {
    return trace(span(name).traceId());
  }

  /** The first span with this name. */
  public Span span(String name) {
    return await(name, () -> matching(spans, span -> span.name().equals(name))).get(0);
  }

  public Log log(Predicate<Log> matches) {
    return await("a line of the log", () -> matching(logs, matches)).get(0);
  }

  public Metric metric(String name) {
    return await(name, () -> matching(metrics, metric -> metric.name().equals(name))).get(0);
  }

  /** A single measurement of a metric, found by its value. */
  public Metric.Exemplar exemplarOf(String name, double value) {
    return await(
            name,
            () ->
                metrics.stream()
                    .filter(metric -> metric.name().equals(name))
                    .flatMap(metric -> metric.exemplars().stream())
                    .filter(exemplar -> exemplar.value() == value)
                    .toList())
        .get(0);
  }

  private static <T> List<T> matching(List<T> all, Predicate<T> matches) {
    return all.stream().filter(matches).toList();
  }

  private static <T> List<T> await(String what, Supplier<List<T>> find) {
    long deadline = System.nanoTime() + 10_000_000_000L;
    while (System.nanoTime() < deadline) {
      Vittas.flush();
      List<T> found = find.get();
      if (!found.isEmpty()) {
        return found;
      }
      try {
        Thread.sleep(5);
      } catch (InterruptedException stopped) {
        throw new IllegalStateException(stopped);
      }
    }
    throw new AssertionError("The SDK never sent " + what);
  }
}
