package io.github.khonlabs.vittas.internal.send;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.exporter.otlp.http.trace.OtlpHttpSpanExporter;
import io.opentelemetry.sdk.trace.ReadableSpan;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.data.SpanData;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class RouteTest {

  /** Some proxies answer 404 while the receiver behind them restarts. */
  @Test
  void dataIsSentAgainAfterA404() throws IOException {
    AtomicInteger requests = new AtomicInteger();
    HttpServer receiver =
        HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    receiver.createContext(
        "/",
        exchange -> {
          exchange.getRequestBody().readAllBytes();
          exchange.sendResponseHeaders(requests.incrementAndGet() == 1 ? 404 : 200, -1);
          exchange.close();
        });
    receiver.start();
    String address = "http://127.0.0.1:" + receiver.getAddress().getPort();
    Connection connection = new Connection(address);
    Span work = SdkTracerProvider.builder().build().get("test").spanBuilder("work").startSpan();
    work.end();
    List<SpanData> spans = List.of(((ReadableSpan) work).toSpanData());

    try (OtlpHttpSpanExporter exporter =
        OtlpHttpSpanExporter.builder().setEndpoint(address + "/v1/traces").build()) {
      new Route(Signal.TRACES, connection)
          .send(() -> exporter.export(spans))
          .join(10, TimeUnit.SECONDS);
    } finally {
      receiver.stop(0);
    }

    assertThat(requests).hasValue(2);
    assertThat(connection.isFailing(Signal.TRACES)).isFalse();
  }
}
