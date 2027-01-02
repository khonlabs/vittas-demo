package io.github.khonlabs.vittas.internal.send;

import static io.opentelemetry.api.common.AttributeKey.stringKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.api.logs.Logger;
import io.opentelemetry.api.metrics.Meter;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.context.Context;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.IntUnaryOperator;
import java.util.regex.Pattern;
import java.util.stream.IntStream;
import java.util.zip.GZIPInputStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class PipelineTest {

  private static final int MEGABYTE = 1024 * 1024;

  /** What the receiver got, as far as it is readable. */
  private final List<String> received = new CopyOnWriteArrayList<>();

  /** How many bytes each body had before it was compressed. */
  private final List<Integer> sizes = new CopyOnWriteArrayList<>();

  private HttpServer receiver;

  /** Starts a receiver, and a pipeline to it. */
  private Pipeline sendTo(IntUnaryOperator statusOf) throws IOException {
    return sendTo(statusOf, false);
  }

  private Pipeline sendTo(IntUnaryOperator statusOf, boolean withMetrics) throws IOException {
    receiver = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    receiver.createContext("/", exchange -> answer(exchange, statusOf));
    receiver.start();
    Map<String, String> settings =
        Map.of(
            "vittas.endpoint",
            "http://127.0.0.1:" + receiver.getAddress().getPort(),
            "vittas.api-key",
            "vtk_test",
            "vittas.metrics",
            String.valueOf(withMetrics));
    return new Pipeline("spring", new Settings(settings::get, List.of()));
  }

  private void answer(HttpExchange exchange, IntUnaryOperator statusOf) throws IOException {
    byte[] body = new GZIPInputStream(exchange.getRequestBody()).readAllBytes();
    sizes.add(body.length);
    received.add(new String(body, StandardCharsets.ISO_8859_1));
    exchange.sendResponseHeaders(statusOf.applyAsInt(received.size()), -1);
    exchange.close();
  }

  private static Tracer tracerOf(Pipeline pipeline) {
    return pipeline.build().getTracer("test");
  }

  @AfterEach
  void stop() {
    receiver.stop(0);
  }

  private void waitFor(int requests) throws InterruptedException {
    long deadline = System.nanoTime() + 10_000_000_000L;
    while (received.size() < requests && System.nanoTime() < deadline) {
      Thread.sleep(10);
    }
    assertThat(received).hasSizeGreaterThanOrEqualTo(requests);
  }

  /** Some proxies answer 404 while the receiver behind them restarts. */
  @Test
  void aBatchIsSentAgainWhileTheReceiverRestarts() throws Exception {
    Tracer tracer = tracerOf(sendTo(count -> count == 1 ? 404 : count == 2 ? 503 : 200));

    tracer.spanBuilder("work").startSpan().end();

    waitFor(3);
    assertThat(received.get(1)).isEqualTo(received.get(0));
    assertThat(received.get(2)).isEqualTo(received.get(0)).contains("work");
  }

  @Test
  void aBatchThatTheReceiverCannotTakeDoesNotHoldUpTheNextOne() throws Exception {
    Pipeline pipeline = sendTo(count -> count == 1 ? 500 : 200);
    Tracer tracer = tracerOf(pipeline);

    tracer.spanBuilder("first").startSpan().end();
    waitFor(1);
    tracer.spanBuilder("second").startSpan().end();
    waitFor(2);

    assertThat(received.get(1)).contains("second").doesNotContain("first");
  }

  @Test
  void theEndOfARequestIsKeptWhenItsStepsAreTooMany() throws Exception {
    Pipeline pipeline = sendTo(count -> 200);
    Tracer tracer = tracerOf(pipeline);

    Span request = tracer.spanBuilder("the request").startSpan();
    Context inside = Context.root().with(request);
    for (int step = 0; step < 100_000; step++) {
      tracer.spanBuilder("query").setParent(inside).startSpan().end();
    }
    request.end();
    pipeline.flush();

    assertThat(received).anyMatch(batch -> batch.contains("the request"));
  }

  @Test
  void whatIsLoggedNextToOneMessageHasALimitForAllOfItTogether() throws Exception {
    Pipeline pipeline = sendTo(count -> 200);
    AttributesBuilder values = Attributes.builder().put("exception.message", "the last one");
    for (int value = 10; value < 60; value++) {
      values.put("value" + value, "x".repeat(1_000));
    }
    pipeline
        .build()
        .getLogsBridge()
        .get("test")
        .logRecordBuilder()
        .setBody("an order")
        .setAllAttributes(values.put("a", 1).build())
        .emit();
    pipeline.flush();

    String line = String.join("", received);
    assertThat(line).contains("the last one", "value10").doesNotContain("value59");
    assertThat(line.chars().filter(letter -> letter == 'x').count()).isBetween(15_000L, 16_384L);
  }

  /** A letter of Thai has three bytes, so letters alone do not say how large a body is. */
  @ParameterizedTest
  @ValueSource(strings = {"a", "ก"})
  void aLongLogGoesInSeveralBodiesAndAllOfItArrives(String letter) throws Exception {
    Pipeline pipeline = sendTo(count -> 200);
    Logger logger = pipeline.build().getLogsBridge().get("test");

    String text = letter.repeat(6_700);
    for (int line = 0; line < 2_500; line++) {
      logger.logRecordBuilder().setBody("line " + line + "; " + text).emit();
    }
    pipeline.flush();

    List<Integer> all = IntStream.range(0, 2_500).boxed().toList();
    // So much can take longer than a flush waits
    long deadline = System.nanoTime() + 10_000_000_000L;
    while (!numbersIn("line (\\d+);").equals(all) && System.nanoTime() < deadline) {
      Thread.sleep(100);
    }
    assertThat(numbersIn("line (\\d+);")).isEqualTo(all);
    assertThat(sizes).allMatch(size -> size <= 4 * MEGABYTE);
  }

  private List<Integer> numbersIn(String pattern) {
    return received.stream()
        .flatMap(body -> Pattern.compile(pattern).matcher(body).results())
        .map(found -> Integer.valueOf(found.group(1)))
        .toList();
  }

  @Test
  void longTextsOfStepsGoInSeveralBodiesToo() throws Exception {
    Pipeline pipeline = sendTo(count -> 200);
    Tracer tracer = tracerOf(pipeline);

    String text = "ก".repeat(16_000);
    for (int step = 0; step < 300; step++) {
      tracer.spanBuilder("step " + step + ";").setAttribute("text", text).startSpan().end();
    }
    pipeline.flush();

    assertThat(sizes).allMatch(size -> size <= 4 * MEGABYTE);
    assertThat(IntStream.range(0, 300))
        .allMatch(step -> String.join("", received).contains("step " + step + ";"));
  }

  @Test
  void manyNumbersGoInSeveralBodies() throws Exception {
    Pipeline pipeline = sendTo(count -> 200, true);
    Meter meter = pipeline.build().getMeter("test");

    for (int number = 0; number < 40; number++) {
      var counter = meter.counterBuilder("number." + number + ".").build();
      for (int user = 0; user < 1_000; user++) {
        counter.add(1, Attributes.of(stringKey("user"), "u" + user + "x".repeat(100)));
      }
    }
    pipeline.flush();

    assertThat(sizes).hasSizeGreaterThan(1).allMatch(size -> size <= 4 * MEGABYTE);
    String all = String.join("", received);
    assertThat(IntStream.range(0, 40)).allMatch(number -> all.contains("number." + number + "."));
  }

  @Test
  void oneSpanThatCannotBeReadCostsNoOther() throws Exception {
    Pipeline pipeline = sendTo(count -> 200);
    var sdk = pipeline.build();

    sdk.getTracer("io.opentelemetry.test")
        .spanBuilder("GET")
        .setAttribute("url.full", "http://user:secret@bad address")
        .startSpan()
        .end();
    sdk.getTracer("test").spanBuilder("work").startSpan().end();
    pipeline.flush();

    assertThat(String.join("", received)).contains("work").doesNotContain("secret");
  }

  @Test
  void anAppDoesNotWaitForAReceiverThatIsAway() throws Exception {
    Pipeline pipeline = sendTo(count -> 503);
    tracerOf(pipeline).spanBuilder("work").startSpan().end();
    waitFor(1);
    Thread.sleep(100);

    long before = System.nanoTime();
    pipeline.flush();

    assertThat((System.nanoTime() - before) / 1_000_000).isLessThan(500);
  }

  @Test
  void aKeyThatCannotBeSentIsNoticedAtTheStart() throws Exception {
    sendTo(count -> 200);
    Settings settings = new Settings(Map.of("vittas.api-key", "vtk\ntest")::get, List.of());

    assertThatCode(() -> new Pipeline("spring", settings).build())
        .isInstanceOf(IllegalArgumentException.class);
  }
}
