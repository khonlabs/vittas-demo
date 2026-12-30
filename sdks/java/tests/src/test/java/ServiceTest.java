import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.boot.jdbc.metadata.DataSourcePoolMetadata;
import org.springframework.boot.jdbc.metadata.DataSourcePoolMetadataProvider;
import org.springframework.context.ConfigurableApplicationContext;
import shop.ShopApp;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;
import testkit.Collector;
import testkit.Log;
import testkit.Metric;
import testkit.Span;
import testkit.Trace;

/** What the app does behind its controllers: services, databases and background work. */
class ServiceTest {

  /** They do almost nothing, but the first time takes a while. */
  private static final String[] FAST = {
    "versionHeader",
    "TenantFilter",
    "TenantFilter after next()",
    "PriceList.priceOf",
    "PurchaseRepository.save"
  };

  private static ConfigurableApplicationContext app;
  private static Client shop;

  @BeforeAll
  static void start() {
    app = Apps.measured(ShopApp.class, "shop.receipts.first=100ms");
    shop = Apps.clientOf(app);
  }

  @AfterAll
  static void stop() {
    app.close();
  }

  private static String newEmail() {
    return UUID.randomUUID() + "@example.com";
  }

  private static Answer place(String email, int amount) {
    return shop.post("/purchases?email=" + email + "&amount=" + amount, "");
  }

  private static String outlineOf(Answer answer) {
    return answer.trace().without(FAST).outline();
  }

  @Test
  void showsWhatEachServiceAndRepositoryCalls() {
    String email = newEmail();
    Trace placed = place(email, 2).traceWith("Receipts.send");
    assertThat(placed.without(FAST).outline())
        .isEqualTo(
            """
            request POST /purchases
              handler CheckoutController.place
                provider CheckoutService.place
                  provider Receipts.send
                    db SELECT purchase
                  db INSERT purchase
                  db COMMIT\
            """);
    assertThat(outlineOf(shop.get("/purchases/" + email)))
        .isEqualTo(
            """
            request GET /purchases/{email}
              handler CheckoutController.find
                provider CheckoutService.find
                  provider PurchaseRepository.findByEmail
                    db SELECT purchase\
            """);
  }

  @Test
  void saysWhichPackageAServiceComesFrom() {
    Trace trace = shop.get("/purchases/" + newEmail()).trace();
    assertThat(trace.find("CheckoutService.find").attributes())
        .containsEntry("fw.native", "@Service bean")
        .containsEntry("fw.module", "shop");
    assertThat(trace.find("PurchaseRepository.findByEmail").attributes())
        .containsEntry("fw.native", "Spring Data repository")
        .containsEntry("fw.module", "shop");
  }

  @Test
  void measuresWorkOnAnotherThreadUntilItsResultIsThere() {
    String email = newEmail();
    Trace trace = place(email, 2).traceWith("Receipts.send");
    Span send = trace.find("Receipts.send");
    assertThat(send.end()).isGreaterThanOrEqualTo(trace.find("SELECT purchase").end());
    Log line = Collector.SHARED.log(log -> log.text().equals("Printing a receipt for " + email));
    assertThat(line.spanId()).isEqualTo(send.id());
  }

  @Test
  void describesAQueryWithoutItsValues() {
    Span query = shop.get("/purchases/total").trace().find("SELECT purchase");
    assertThat(query.kind()).isEqualTo("client");
    assertThat(query.attributes())
        .containsEntry("fw.native", "JDBC")
        .containsEntry("db.system.name", "h2database")
        .containsEntry(
            "db.query.text", "select coalesce(sum(amount), ?) from purchase where email <> ?");
    assertThat(query.get("db.namespace")).isNotEmpty();
  }

  @Test
  void showsQueriesThatAreSentTogetherAsOne() {
    Answer answer = shop.post("/purchases/import", "");
    assertThat(answer.body()).isEqualTo("3");
    assertThat(outlineOf(answer))
        .isEqualTo(
            """
            request POST /purchases/import
              handler CheckoutController.importMany
                provider Reports.importMany
                  db INSERT import_line\
            """);
  }

  @Test
  void recordsAnExceptionOnceWhereItHappened() {
    Trace trace = place(newEmail(), 101).trace();
    assertThat(trace.entry().hasFailed()).isTrue();
    assertThat(trace.exceptions()).containsExactly("CheckoutService.place: The warehouse is empty");
  }

  @Test
  void recordsWhatTheDatabaseSaidAboutABrokenQuery() {
    Trace trace = shop.get("/purchases/broken").trace();
    Span query = trace.find("SELECT purchase");
    assertThat(query.hasFailed()).isTrue();
    assertThat(query.exceptions()).hasSize(1);
    assertThat(query.exceptions().get(0).get("exception.type")).isEqualTo("42S22");
    assertThat(query.exceptions().get(0).get("exception.message")).contains("not found");
    // The frame of the app has to be there, below those of the driver
    assertThat(query.exceptions().get(0).get("exception.stacktrace"))
        .contains("at shop.Reports.broken(Reports.java")
        .doesNotContain("io.github.khonlabs.vittas")
        .doesNotContain("SpringCGLIB");
  }

  @Test
  void doesNotCountAnExpectedAnswerAsAFailure() {
    Answer missing = shop.get("/purchases/" + newEmail());
    assertThat(missing.status()).isEqualTo(404);
    assertThat(missing.trace().exceptions()).isEmpty();
    String email = newEmail();
    place(email, 1);
    Answer taken = place(email, 1);
    assertThat(taken.status()).isEqualTo(409);
    assertThat(taken.trace().exceptions()).isEmpty();
    assertThat(taken.trace().entry().hasFailed()).isFalse();
  }

  @Test
  void measuresEveryRunOfAScheduleAsAJob() {
    Trace job = Collector.SHARED.traceOf("Receipts.cleanUp");
    assertThat(job.without(FAST).outline())
        .isEqualTo(
            """
            job Receipts.cleanUp
              db DELETE purchase\
            """);
    assertThat(job.entry().get("fw.native")).isEqualTo("@Scheduled");
    assertThat(job.entry().hasFailed()).isFalse();
    Trace failed = Collector.SHARED.traceOf("Receipts.archive");
    assertThat(failed.entry().hasFailed()).isTrue();
    assertThat(failed.exceptions()).containsExactly("Receipts.archive: The archive is full");
  }

  @Test
  void watchesThePoolOfConnections() {
    Metric used = Collector.SHARED.metric("db.client.connection.count");
    assertThat(used.attributes())
        .containsEntry("db.client.connection.state", "used")
        .containsKey("db.client.connection.pool.name");
  }

  /** A line about a failure often has the text of the exception in it. */
  @Test
  void hidesTheValuesOfADatabaseInLinesAboutFailures() {
    String id = newEmail();
    String text = "Failed query: insert into users values ($1)\nparams: " + id;
    MDC.put("reason", text);
    LoggerFactory.getLogger("shop.Import").atError().addKeyValue("cause", text).log(text);
    MDC.clear();
    LoggerFactory.getLogger("shop.Import").error("Not imported " + id);
    LoggerFactory.getLogger("shop.Import").info("Imported " + id);
    Log failed = Collector.SHARED.log(line -> line.text().startsWith("Failed query"));
    assertThat(failed.text()).isEqualTo("Failed query: insert into users values ($1)");
    assertThat(failed.toString()).doesNotContain(id);
    assertThat(failed.attributes().values())
        .contains("Failed query: insert into users values ($1)");
    Collector.SHARED.log(line -> line.text().equals("Not imported ?"));
    // Other lines are the words of the app
    Collector.SHARED.log(line -> line.text().equals("Imported " + id));
  }

  @Test
  void hidesWhatTheCallerSentInTheWarningsOfSpring() {
    Answer answer = shop.get("/orders?page=ada@example.com");
    assertThat(answer.status()).isEqualTo(400);
    Log line = Collector.SHARED.log(log -> log.traceId().equals(answer.traceId()));
    assertThat(line.text()).startsWith("Resolved [").endsWith("For input string: \"?\"]");
  }

  /** Spring Boot reads them from a private field of the pool. */
  @Test
  void keepsTheMetricsOfTheConnectionPool() {
    shop.get("/orders");
    DataSource pool = app.getBean(DataSource.class);
    DataSourcePoolMetadata metadata =
        app.getBean(DataSourcePoolMetadataProvider.class).getDataSourcePoolMetadata(pool);
    assertThat(metadata.getIdle()).isPositive();
    assertThat(metadata.getActive()).isNotNull();
  }
}
