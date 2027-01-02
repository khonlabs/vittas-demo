import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.assertj.core.data.Offset;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.context.ConfigurableApplicationContext;
import radio.RadioApp;
import testkit.Apps;
import testkit.Collector;
import testkit.Span;

/** When an answer that stays open began, compared with what its caller saw. */
class OpenAnswersTest {

  /**
   * The app and its caller start their clocks at different moments, and the machine can be busy. It
   * is less than the time between two parts.
   */
  private static final Offset<Double> ABOUT = within(RadioApp.PART_MS / 2.0);

  private static final HttpClient CALLER =
      HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build();

  private static ConfigurableApplicationContext app;

  @BeforeAll
  static void start() throws Exception {
    app = Apps.measured(RadioApp.class);
    // The first request of an app loads its classes, which takes longer than what is measured here
    call("GET", "/servlet");
    call("GET", "/emitter");
  }

  @AfterAll
  static void stop() {
    app.close();
  }

  /** When each thing arrived at the caller, in milliseconds, and what the SDK says about it. */
  private record Call(double headers, double firstPart, double end, String traceId, Span request) {

    double answered() {
      assertThat(request.get("fw.answered_ms")).isNotNull();
      return Double.parseDouble(request.get("fw.answered_ms"));
    }
  }

  private static String newTraceId() {
    return UUID.randomUUID().toString().replace("-", "");
  }

  private static String traceparent(String traceId) {
    return "00-" + traceId + "-00f067aa0ba902b7-01";
  }

  private static Call call(String method, String path) throws IOException, InterruptedException {
    String traceId = newTraceId();
    HttpRequest request =
        HttpRequest.newBuilder(URI.create(Apps.clientOf(app).address() + path))
            .method(method, HttpRequest.BodyPublishers.noBody())
            .header("traceparent", traceparent(traceId))
            .build();
    long startedAt = System.nanoTime();
    HttpResponse<InputStream> answer =
        CALLER.send(request, HttpResponse.BodyHandlers.ofInputStream());
    double headers = since(startedAt);
    double firstPart = answer.body().read() < 0 ? Double.NaN : since(startedAt);
    answer.body().readAllBytes();
    double end = since(startedAt);
    return new Call(headers, firstPart, end, traceId, Collector.SHARED.trace(traceId).entry());
  }

  private static double since(long time) {
    return (System.nanoTime() - time) / 1e6;
  }

  @ParameterizedTest
  @ValueSource(strings = {"/emitter", "/body", "/servlet", "/full"})
  void aSubscriptionBeganWhenItsHeadersWentOutAndLastsUntilItsEnd(String path) throws Exception {
    Call call = call("GET", path);
    assertThat(call.answered()).isCloseTo(call.headers(), ABOUT);
    assertThat(call.request().milliseconds()).isCloseTo(call.end(), ABOUT);
  }

  @Test
  void theHeadersOfASubscriptionCanGoOutLongBeforeItsFirstPart() throws Exception {
    assertThat(call("GET", "/servlet").answered()).isLessThan(RadioApp.PART_MS / 2.0);
  }

  @ParameterizedTest
  @ValueSource(strings = {"/emitter", "/body", "/servlet", "/full"})
  void anAnswerToAPostBeganWithItsFirstPart(String path) throws Exception {
    Call call = call("POST", path);
    assertThat(call.answered()).isCloseTo(call.firstPart(), ABOUT);
    assertThat(call.request().milliseconds()).isCloseTo(call.end(), ABOUT);
  }

  @Test
  void whatTheAppDoesForALaterPartBelongsToTheRequest() throws Exception {
    Call call = call("POST", "/emitter");
    assertThat(
            Collector.SHARED
                .log(line ->
                    line.traceId().equals(call.traceId())
                        && line.text().equals(RadioApp.LATER_WORK))
                .text())
        .isEqualTo(RadioApp.LATER_WORK);
  }

  @ParameterizedTest
  @ValueSource(strings = {"/order", "/export"})
  void anOrdinaryAnswerDoesNotSayWhenItBegan(String path) throws Exception {
    assertThat(call("GET", path).request().attributes())
        .containsEntry("http.response.status_code", "200")
        .doesNotContainKey("fw.answered_ms");
  }

  @ParameterizedTest
  @ValueSource(strings = {"/talk", "/stomp"})
  void aWebSocketBeganWhenItWasAcceptedAndLastsUntilItIsClosed(String path) throws Exception {
    String traceId = newTraceId();
    WebSocket socket =
        CALLER
            .newWebSocketBuilder()
            .header("traceparent", traceparent(traceId))
            .buildAsync(
                URI.create(Apps.clientOf(app).address().replace("http", "ws") + path),
                new WebSocket.Listener() {})
            .get(5, TimeUnit.SECONDS);
    Thread.sleep(RadioApp.PART_MS);
    socket.sendClose(WebSocket.NORMAL_CLOSURE, "").get(5, TimeUnit.SECONDS);
    Span request = Collector.SHARED.trace(traceId).entry();
    assertThat(request.get("http.response.status_code")).isEqualTo("101");
    assertThat(request.hasFailed()).isFalse();
    double answered = Double.parseDouble(request.get("fw.answered_ms"));
    assertThat(request.milliseconds() - answered).isGreaterThanOrEqualTo(RadioApp.PART_MS * 0.9);
  }
}
