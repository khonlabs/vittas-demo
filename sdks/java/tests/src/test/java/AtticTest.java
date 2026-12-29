import static org.assertj.core.api.Assertions.assertThat;

import attic.AtticApp;
import io.github.khonlabs.vittas.Vittas;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.context.ConfigurableApplicationContext;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;
import testkit.Collector;
import testkit.Span;
import testkit.Trace;

/** What a developer sees of an app that does things that few apps do. */
class AtticTest {

  private static ConfigurableApplicationContext app;
  private static Client attic;

  @BeforeAll
  static void start() {
    app = Apps.measured(AtticApp.class, AtticApp.SETTINGS);
    attic = Apps.clientOf(app);
  }

  @AfterAll
  static void stop() {
    app.close();
  }

  private static List<String> queriesOf(Answer answer) {
    return answer.trace().spans().stream()
        .filter(span -> span.layer().equals("db"))
        // Only there when it took a while, which it can for the first one
        .filter(span -> !span.name().equals("wait for a connection"))
        .map(Span::name)
        .toList();
  }

  @Test
  void onlyShowsATransactionThatDidSomething() {
    assertThat(queriesOf(attic.get("/guests/none"))).isEmpty();
    assertThat(queriesOf(attic.get("/guests/left"))).containsExactly("INSERT guest", "ROLLBACK");
  }

  @Test
  void namesABatchAfterWhatWasReallySent() {
    assertThat(queriesOf(attic.get("/guests/changed"))).containsExactly("INSERT guest");
  }

  @Test
  void neverSendsNamesThatTheCallerMadeUp() {
    Trace prices = attic.post("/prices", "{\"prices\":{\"Ada Lovelace\":\"x\"}}").trace();
    assertThat(prices.find("Prices (body)").get("fw.invalid"))
        .isEqualTo("prices.*: Expected number");
    assertThat(prices.toString()).doesNotContain("Ada");
    assertThat(attic.get("/leave").trace().toString()).doesNotContain("Ada", "s3cret");
  }

  @ParameterizedTest
  @CsvSource({"/cats, Cats.list", "/dogs, Dogs.list"})
  void namesTheControllerThatTheRequestWentTo(String path, String controller) {
    assertThat(attic.get(path).trace().has(controller)).isTrue();
  }

  @Test
  void callsItAFailureWhenAServiceRefusesWhatTheAppGaveIt() {
    Trace trace = attic.get("/dogs/fed").trace();
    assertThat(trace.entry().hasFailed()).isTrue();
    assertThat(trace.exceptions()).hasSize(1);
  }

  @Test
  void keepsTheRouteOfAControllerThatFoundNothing() {
    Span request = attic.get("/files/a/b").trace().entry();
    assertThat(request.get("http.route")).isEqualTo("/files/**");
    assertThat(request.get("http.response.status_code")).isEqualTo("404");
  }

  @Test
  void recordsAnExceptionThatTheAppAnswersBeforeSpringDoes() {
    Trace trace = attic.get("/slam").trace();
    assertThat(trace.entry().hasFailed()).isTrue();
    assertThat(trace.exceptions()).hasSize(1);
  }

  @ParameterizedTest
  @CsvSource({"/again", "/bytes", "/german", "/elsewhere"})
  void countsTheBytesThatTheCallerGot(String path) {
    Answer answer = attic.get(path);
    assertThat(answer.trace().entry().get("http.response.body.size"))
        .isEqualTo(String.valueOf(answer.size()));
  }

  /** The next service would record, and pay for, traces that its caller did not want. */
  @ParameterizedTest
  @CsvSource({"/call/without", "/call/queue"})
  void passesOnWhetherTheCallerRecordsTheTrace(String path) {
    assertThat(attic.get(path).body()).endsWith("-01");
    Answer unrecorded = attic.getUnrecorded(path);
    assertThat(unrecorded.body()).startsWith("00-" + unrecorded.traceId()).endsWith("-00");
    assertThat(unrecorded.trace().has("PhoneController.call")).isTrue();
  }

  @Test
  void staysOneTraceAcrossServicesWhenTheCallerRecordsNothing() {
    Trace trace =
        attic
            .getUnrecorded("/call/without")
            .trace()
            .without("Draft", "phone (path)", "traceparent (header)");
    assertThat(trace.outline())
        .isEqualTo(
            """
            request GET /call/{phone}
              handler PhoneController.call
                external GET localhost:%s/caller
                  request GET /caller
                    handler PhoneController.caller\
            """
                .formatted(app.getEnvironment().getProperty("local.server.port")));
  }

  @Test
  void saysWhichRequestsAndJobsWereAskedForFromOutside() {
    Trace trace = attic.get("/call/without").trace();
    assertThat(trace.spans().stream().filter(Span::isAskedFromOutside).map(Span::name))
        .containsExactlyInAnyOrder("GET /call/{phone}", "GET /caller");
    Map<String, String> asked = new TreeMap<>();
    Vittas.job("sort the mail", () -> asked.putAll(Vittas.headers()));
    Vittas.job("carry the mail", asked, () -> {});
    assertThat(Collector.SHARED.span("sort the mail").isAskedFromOutside()).isFalse();
    assertThat(Collector.SHARED.span("carry the mail").isAskedFromOutside()).isTrue();
  }

  @Test
  void measuresTheServiceOfAControllerThatIsARecord() {
    assertThat(attic.get("/latch").trace().without("Draft").outline())
        .isEqualTo("request GET /latch\n  handler LatchController.open\n    provider Latch.lift");
  }

  /** Spring puts the filter around the function, so nobody can see whose it is. */
  @Test
  void measuresAFunctionThatHasAFilter() {
    assertThat(attic.get("/hatch/7").trace().without("Draft").outline())
        .isEqualTo("request GET /hatch/{id}\n  handler HandlerFunction");
  }

  @Test
  void letsATaskOfAPoolBelongToItsRequest() {
    assertThat(attic.get("/crew").body()).isEqualTo("moved");
    assertThat(attic.get("/lift").body()).isEqualTo("a piano");
  }
}
