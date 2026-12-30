import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.context.ConfigurableApplicationContext;
import shop.ShopApp;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;
import testkit.Span;
import testkit.Trace;

/** What a developer sees of the requests to an app with Spring MVC. */
class WebTest {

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

  private static String outlineOf(Answer answer) {
    return answer.trace().outline();
  }

  @Test
  void showsEveryStepThatARequestPassesThrough() {
    assertThat(outlineOf(shop.get("/orders/7")))
        .isEqualTo(
            """
            request GET /orders/{id}
              middleware versionHeader
              middleware TenantFilter
              middleware AuditInterceptor
              handler OrderController.get
              middleware AuditInterceptor after next()
              middleware TenantFilter after next()\
            """);
  }

  @Test
  void doesNotRepeatAMethodThatTheCallerMadeUp() {
    Span request = shop.send("ADA", "/orders/7", "").trace().entry();
    assertThat(request.name()).startsWith("_OTHER");
    assertThat(request.get("http.request.method")).isEqualTo("_OTHER");
  }

  @Test
  void describesARequestWithTheNamesOfOpenTelemetry() {
    String order = "{\"id\":7,\"amount\":3,\"email\":null}";
    Span request = shop.send("PUT", "/orders/7", order, "X-Version", "3").trace().entry();
    assertThat(request.kind()).isEqualTo("server");
    assertThat(request.attributes())
        .containsAllEntriesOf(
            Map.of(
                "http.request.method", "PUT",
                "http.route", "/orders/{id}",
                "url.path", "/orders/:id",
                "url.scheme", "http",
                "server.address", "localhost",
                "http.request.body.size", "32",
                "http.response.body.size", "0",
                "http.response.status_code", "204",
                "fw.name", "spring",
                "fw.native", "HTTP request"));
  }

  @Test
  void saysWhichPackageAStepComesFrom() {
    Trace trace = shop.get("/orders/7").trace();
    assertThat(trace.find("OrderController.get").attributes())
        .containsEntry("fw.module", "shop")
        .containsEntry("fw.native", "@RestController method");
    assertThat(trace.find("TenantFilter").get("fw.native")).isEqualTo("servlet Filter");
    assertThat(trace.find("AuditInterceptor").get("fw.native")).isEqualTo("HandlerInterceptor");
  }

  @Test
  void leavesTheQueryOut() {
    Trace trace = shop.get("/orders?page=3&token=secret").trace();
    assertThat(trace.toString()).doesNotContain("secret").doesNotContain("page=3");
  }

  @Test
  void endsAStepBeforeTheNextOneStarts() {
    Trace trace = shop.get("/orders/7").trace();
    Span filter = trace.find("versionHeader");
    Span controller = trace.find("OrderController.get");
    assertThat(filter.end()).isLessThanOrEqualTo(trace.find("TenantFilter").start());
    assertThat(filter.milliseconds()).isGreaterThanOrEqualTo(3);
    assertThat(controller.end())
        .isLessThanOrEqualTo(trace.find("AuditInterceptor after next()").start());
  }

  @Test
  void showsWhoAnsweredInPlaceOfTheController() {
    assertThat(outlineOf(shop.get("/orders/7", "X-Closed", "yes")))
        .isEqualTo(
            """
            request GET /orders/{id}
              middleware versionHeader
              middleware TenantFilter\
            """);
    // The page for the error passes through the same filters, which shows when they are slow
    assertThat(outlineOf(shop.get("/orders/7", "X-Blocked", "yes")))
        .doesNotContain("OrderController")
        .startsWith(
            """
            request GET /orders/{id}
              middleware versionHeader
              middleware TenantFilter
              middleware AuditInterceptor
              middleware TenantFilter after next()\
            """);
  }

  @Test
  void namesTheFieldsThatWereNotAcceptedButNeverTheirValues() {
    Trace trace =
        shop.post("/orders", "{\"amount\":0,\"email\":\"nobody\",\"items\":[{\"count\":-5}]}")
            .trace();
    Span body = trace.find("CreateOrder (body)");
    assertThat(body.layer()).isEqualTo("pipe");
    assertThat(body.get("fw.native")).isEqualTo("@Valid @RequestBody");
    assertThat(body.get("fw.invalid").lines())
        .containsExactlyInAnyOrder("amount: Positive", "email: Email", "items.*.count: Positive");
    assertThat(body.hasFailed()).isFalse();
    assertThat(trace.exceptions()).isEmpty();
    assertThat(trace.has("OrderController.create")).isFalse();
    assertThat(trace.toString()).doesNotContain("nobody");
  }

  @ParameterizedTest
  @CsvSource({
    "GET,  /orders?page=300, '',                   validate arguments, page: Max",
    "GET,  /orders?page=x,   '',                   page (query),       page: Expected number",
    "GET,  /orders/x,        '',                   id (path),          id: Expected number",
    "PUT,  /orders/7,        '{}',                 X-Version (header), version: required",
    "POST, /orders,          '{\"amount\":\"x\"}', CreateOrder (body), amount: Expected number",
  })
  void saysWhichPartOfTheInputWasWrong(
      String method, String path, String body, String step, String problem) {
    Answer answer = shop.send(method, path, body);
    assertThat(answer.status()).isEqualTo(400);
    Trace trace = answer.trace();
    assertThat(trace.find(step).get("fw.invalid")).isEqualTo(problem);
    assertThat(trace.entry().hasFailed()).isFalse();
  }

  @Test
  void recordsAnExceptionOnceWhereItHappenedWithItsCause() {
    Trace trace = shop.get("/orders/500").trace();
    Span controller = trace.find("OrderController.get");
    assertThat(trace.exceptions()).containsExactly("OrderController.get: No paper");
    assertThat(controller.hasFailed()).isTrue();
    assertThat(controller.exceptions().get(0).get("exception.type"))
        .isEqualTo("java.lang.RuntimeException");
    assertThat(controller.exceptions().get(0).get("exception.stacktrace"))
        .startsWith("java.lang.RuntimeException: No paper\n\tat shop.OrderController.get(")
        .doesNotContain("vittas.internal")
        .doesNotContain("java.lang.reflect");
    assertThat(trace.entry().hasFailed()).isTrue();
    assertThat(trace.entry().get("http.response.status_code")).isEqualTo("500");
    assertThat(trace.entry().get("http.route")).isEqualTo("/orders/{id}");
  }

  @Test
  void doesNotCallAnExceptionAFailureWhenTheAppAnswersItWell() {
    Trace trace = shop.get("/orders/409").trace();
    assertThat(trace.outline())
        .isEqualTo(
            """
            request GET /orders/{id}
              middleware versionHeader
              middleware TenantFilter
              middleware AuditInterceptor
              handler OrderController.get
              middleware ShopErrors.handle
              middleware AuditInterceptor after next()
              middleware TenantFilter after next()\
            """);
    assertThat(trace.exceptions()).isEmpty();
    assertThat(trace.find("OrderController.get").hasFailed()).isFalse();
    assertThat(trace.find("OrderController.get").get("error.type")).isEqualTo("shop.OutOfStock");
    assertThat(shop.get("/orders/404").trace().exceptions()).isEmpty();
  }

  @ParameterizedTest
  @CsvSource({
    "/orders,      OrderController.list",
    "/callable,    SlowController.callable",
    "/future,      SlowController.future",
    "/events,      SlowController.events",
    "/download,    SlowController.download",
    "/view,        SlowController.view",
    "/status/open, WebConfig",
  })
  void measuresEveryWayToAnswer(String path, String controller) {
    Answer answer = shop.get(path);
    assertThat(answer.status()).isEqualTo(200);
    Trace trace = answer.trace();
    assertThat(trace.find(controller).layer()).isEqualTo("handler");
    assertThat(trace.entry().get("http.response.status_code")).isEqualTo("200");
    assertThat(trace.entry().get("http.response.body.size"))
        .isEqualTo(String.valueOf(answer.size()));
    assertThat(trace.exceptions()).isEmpty();
  }

  @Test
  void waitsForAControllerThatGoesOnOnAnotherThread() {
    Trace trace = shop.get("/events").trace();
    assertThat(trace.find("SlowController.events").milliseconds()).isGreaterThan(6);
    assertThat(trace.entry().end())
        .isGreaterThanOrEqualTo(trace.find("SlowController.events").end());
    assertThat(shop.get("/broken-future").trace().exceptions())
        .containsExactly("SlowController.brokenFuture: The thread is gone");
    assertThat(shop.get("/too-late").trace().entry().get("http.response.status_code"))
        .isEqualTo("503");
  }

  @Test
  void measuresHowLongAViewTakes() {
    Span view = shop.get("/view").trace().find("render view");
    assertThat(view.milliseconds()).isGreaterThan(3);
  }

  @Test
  void countsTheStepsOfARequestAsPartsOfIt() {
    Trace trace = shop.get("/own-span/view").trace();
    assertThat(trace.find("render view").parentId()).isEqualTo(trace.find("own span").id());
    assertThat(trace.spans()).filteredOn(span -> span.kind().equals("server")).hasSize(1);
  }

  @Test
  void showsBothControllersWhenOnePassesTheRequestOn() {
    Trace trace = shop.get("/forward").trace();
    assertThat(trace.has("SlowController.forward")).isTrue();
    assertThat(trace.has("WebConfig")).isTrue();
    assertThat(trace.entry().name()).isEqualTo("GET /forward");
    assertThat(trace.entry().get("http.response.body.size")).isEqualTo("9");
  }

  @Test
  void countsAnAnswerThatBrokeOffAsAFailure() {
    Trace trace = shop.get("/half").trace();
    assertThat(trace.entry().hasFailed()).isTrue();
    assertThat(trace.exceptions()).containsExactly("SlowController.half: The disk is gone");
  }

  @Test
  void hasNoRouteForAPathThatDoesNotExist() {
    Span request = shop.get("/nothing").trace().entry();
    assertThat(request.name()).isEqualTo("GET");
    assertThat(request.attributes()).doesNotContainKey("http.route");
    assertThat(request.get("http.response.status_code")).isEqualTo("404");
    assertThat(shop.send("DELETE", "/orders/7", "").trace().entry().get("http.route"))
        .isEqualTo("/orders/{id}");
  }

  @Test
  void countsNoBytesForAnAnswerWithoutABody() {
    assertThat(shop.send("HEAD", "/orders/7", "").trace().entry().get("http.response.body.size"))
        .isEqualTo("0");
  }
}
