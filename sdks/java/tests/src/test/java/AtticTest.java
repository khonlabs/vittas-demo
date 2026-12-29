import static org.assertj.core.api.Assertions.assertThat;

import attic.AtticApp;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.context.ConfigurableApplicationContext;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;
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

  @Test
  void letsATaskOfAPoolBelongToItsRequest() {
    assertThat(attic.get("/crew").body()).isEqualTo("moved");
    assertThat(attic.get("/lift").body()).isEqualTo("a piano");
  }
}
