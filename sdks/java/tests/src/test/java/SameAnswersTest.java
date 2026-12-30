import static org.assertj.core.api.Assertions.assertThat;

import attic.AtticApp;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.junit.jupiter.api.Test;
import org.springframework.context.ConfigurableApplicationContext;
import press.PressApp;
import shop.ShopApp;
import testkit.Apps;
import testkit.Client;

/** The app must not be able to tell whether it has the SDK, and its callers even less. */
class SameAnswersTest {

  private static final String ORDER = "{\"amount\":1,\"email\":\"ada@example.com\"}";

  /** Every question with its answer. */
  private static Map<String, String> askEverything(ConfigurableApplicationContext app) {
    Client shop = Apps.clientOf(app);
    Map<String, String> answers = new LinkedHashMap<>();
    for (String path :
        List.of(
            "/orders",
            "/orders?page=300",
            "/orders?page=x",
            "/orders/7",
            "/orders/404",
            "/orders/409",
            "/orders/500",
            "/status/open",
            "/nothing",
            "/callable",
            "/future",
            "/broken-future",
            "/too-late",
            "/events",
            "/download",
            "/half",
            "/view",
            "/forward",
            "/purchases/nobody@example.com",
            "/stock/bean/7",
            "/stock/template/7",
            "/stock/reactive/7",
            "/stock/java/7",
            "/stock/closed/7")) {
      ask(answers, shop, "GET", path, "");
      ask(answers, shop, "HEAD", path, "");
      ask(answers, shop, "OPTIONS", path, "");
      ask(answers, shop, "GET", path, "", "X-Closed", "yes");
      ask(answers, shop, "GET", path, "", "X-Blocked", "yes");
    }
    ask(answers, shop, "POST", "/orders", ORDER, "X-User", "ada");
    ask(answers, shop, "POST", "/orders", ORDER, "Content-Type", "text/plain");
    ask(answers, shop, "POST", "/orders", "{");
    ask(answers, shop, "POST", "/orders", "{\"amount\":0}");
    ask(answers, shop, "PUT", "/orders/7", ORDER, "X-Version", "2");
    ask(answers, shop, "PUT", "/orders/7", ORDER);
    ask(answers, shop, "DELETE", "/orders/7", "");
    ask(answers, shop, "POST", "/purchases?email=nobody@example.com&amount=0", "");
    return answers;
  }

  /** What an app sees of itself when it does things that few apps do. */
  private static Map<String, String> lookAround(ConfigurableApplicationContext app) {
    Client attic = Apps.clientOf(app);
    Map<String, String> answers = new LinkedHashMap<>();
    for (String path :
        List.of(
            "/clock",
            "/bell",
            "/lamp",
            "/box",
            "/wardrobe",
            "/clerks/counter",
            "/clerks/orders",
            "/clerks/payments",
            "/clerks/press",
            "/clerks/draft",
            "/clerks/basket",
            "/clerks/opening",
            "/clerks/queue",
            "/clerks/teller",
            "/guests",
            "/guests/none",
            "/guests/left",
            "/guests/changed",
            "/crew",
            "/lift",
            "/unpack",
            "/call/template",
            "/call/client",
            "/call/reactive",
            "/call/signed",
            "/doors",
            "/later",
            "/creak",
            "/slam",
            "/stairs/up",
            "/seen",
            "/leave",
            "/files/a/b",
            "/german",
            "/again",
            "/bytes",
            "/elsewhere",
            "/asleep",
            "/cats",
            "/dogs",
            "/dogs/fed")) {
      ask(answers, attic, "GET", path, "");
    }
    ask(answers, attic, "POST", "/prices", "{\"prices\":{\"Ada Lovelace\":\"x\"}}");
    return answers;
  }

  private static void ask(
      Map<String, String> answers,
      Client shop,
      String method,
      String path,
      String body,
      String... headers) {
    answers.put(
        method + " " + path + " " + body + String.join(": ", headers),
        describe(shop.send(method, path, body, headers)));
  }

  /** Everything but the time, the port and the id of a session. */
  private static String describe(Client.Answer answer) {
    Map<String, List<String>> headers = new TreeMap<>(answer.headers());
    headers.remove("date");
    headers.remove("set-cookie");
    return (answer.status() + " " + headers + " " + answer.body())
        .replaceAll("\"timestamp\":\"[^\"]*\"|(?<=localhost):\\d+", "");
  }

  @Test
  void answersTheSameAsWithoutTheSdk() {
    for (String[] properties :
        new String[][] {
          {},
          {"server.servlet.context-path=/shop", "spring.mvc.problemdetails.enabled=true"},
          {"spring.main.lazy-initialization=true"}
        }) {
      try (ConfigurableApplicationContext plain = Apps.plain(ShopApp.class, properties);
          ConfigurableApplicationContext measured = Apps.measured(ShopApp.class, properties)) {
        assertThat(plain.containsBean("vittasFilters")).isFalse();
        assertThat(measured.containsBean("vittasFilters")).isTrue();
        Map<String, String> expected = askEverything(plain);
        askEverything(measured)
            .forEach((question, answer) ->
                assertThat(answer).as(question).isEqualTo(expected.get(question)));
      }
    }
  }

  @Test
  void anAppFindsEverythingTheWayItPutItThere() {
    Map<String, String> expected;
    try (ConfigurableApplicationContext plain = Apps.plain(AtticApp.class, AtticApp.SETTINGS)) {
      expected = lookAround(plain);
    }
    // Not one of them may be the same only because it does not work at all
    assertThat(expected.get("GET /clock ")).endsWith("true");
    assertThat(expected.get("GET /unpack ")).endsWith("1 of 1true0");
    assertThat(expected.get("GET /clerks/counter ")).endsWith("1stamps22stampshall");
    assertThat(expected.get("GET /clerks/orders ")).endsWith("bought teasold milk");
    assertThat(expected.get("GET /clerks/payments ")).endsWith("by cardin cash");
    assertThat(expected.get("GET /clerks/press ")).endsWith("{start=begin}began");
    assertThat(expected.get("GET /clerks/queue ")).endsWith("a customer");
    assertThat(expected.get("GET /call/signed ")).contains("00-1111");
    try (ConfigurableApplicationContext measured =
        Apps.measured(AtticApp.class, AtticApp.SETTINGS)) {
      lookAround(measured)
          .forEach((question, answer) ->
              assertThat(answer).as(question).isEqualTo(expected.get(question)));
    }
  }

  @Test
  void letsThreadsCompareTheTasksOfTheApp() {
    try (ConfigurableApplicationContext app = Apps.measured(PressApp.class)) {
      assertThat(Apps.clientOf(app).get("/print").body()).isEqualTo("printed");
    }
  }
}
