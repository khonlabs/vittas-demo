import static org.assertj.core.api.Assertions.assertThat;

import io.github.khonlabs.vittas.Vittas;
import java.util.stream.IntStream;
import java.util.stream.LongStream;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.web.client.RestClient;
import shop.ShopApp;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;
import testkit.Collector;
import testkit.Span;
import testkit.Trace;

/** Requests of the app to other services. Here it is the shop itself that answers them. */
class OutgoingTest {

  private static final String[] FAST = {
    "versionHeader", "TenantFilter", "TenantFilter after next()"
  };

  private static ConfigurableApplicationContext app;
  private static Client shop;

  @BeforeAll
  static void start() {
    app = Apps.measured(ShopApp.class);
    shop = Apps.clientOf(app);
  }

  @AfterAll
  static void stop() {
    app.close();
  }

  @ParameterizedTest
  @CsvSource({
    "made,RestClient",
    "bean,RestClient",
    "template,RestTemplate",
    "reactive,WebClient",
    "java,HttpClient",
    "async,HttpClient",
    "own,HttpClient"
  })
  void letsTheOtherServiceContinueTheTrace(String client, String nativeName) {
    Answer answer = shop.get("/stock/" + client + "/7781");
    assertThat(answer.body()).isEqualTo("7781");
    Trace trace = answer.trace().without(FAST);
    String port = app.getEnvironment().getProperty("local.server.port");
    Span asked = trace.spans().stream().filter(s -> s.layer().equals("external")).findFirst().get();
    assertThat(trace.outline())
        .isEqualTo(
            """
            request GET /stock/{client}/{part}
              handler StockController.stock
                provider Warehouse.ask
                  external GET localhost:%s/status/:id
                    request GET /status/{part}
                      handler WebConfig\
            """
                .formatted(port));
    assertThat(asked.kind()).isEqualTo("client");
    assertThat(asked.attributes())
        .containsEntry("fw.native", nativeName)
        .containsEntry("http.request.method", "GET")
        .containsEntry("http.response.status_code", "200")
        .containsEntry("server.address", "localhost")
        .containsEntry("server.port", port)
        .containsEntry("url.full", "http://localhost:" + port + "/status/:id");
  }

  @Test
  void aLongJobKeepsNothingOfItsFinishedRequests() {
    RestClient client = app.getBean(RestClient.class);
    // Answers at once, while the shop takes its time
    String address = Collector.SHARED.address() + "/v1/metrics";
    Runnable ask = () -> client.get().uri(address).retrieve().toBodilessEntity();
    int count = 2_000;
    Vittas.job(
        "sync the stock",
        () -> {
          IntStream.range(0, count / 10).forEach(warmUp -> ask.run());
          // Other tests run at the same time, but what the job keeps would grow in every round
          LongStream kept =
              IntStream.range(0, 4)
                  .mapToLong(round -> {
                    long before = usedMemory();
                    IntStream.range(0, count).forEach(index -> ask.run());
                    return (usedMemory() - before) / count;
                  });
          assertThat(kept.anyMatch(bytes -> bytes < 500)).isTrue();
        });
  }

  private static long usedMemory() {
    Vittas.flush();
    // What arrived there does not count
    Collector.SHARED.spans.clear();
    System.gc();
    System.gc();
    Runtime runtime = Runtime.getRuntime();
    return runtime.totalMemory() - runtime.freeMemory();
  }

  @Test
  void recordsThatAServiceCouldNotBeReached() {
    Trace trace = shop.get("/stock/closed/1").trace();
    assertThat(trace.entry().hasFailed()).isTrue();
    Span asked = trace.find("GET localhost:1/closed");
    assertThat(asked.hasFailed()).isTrue();
    assertThat(asked.exceptions()).hasSize(1);
    assertThat(asked.get("error.type")).isEqualTo("java.net.ConnectException");
    assertThat(asked.message()).isEqualTo("Connection refused: localhost:1");
  }
}
