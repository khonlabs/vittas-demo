import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import desk.DeskApp;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.util.ClassUtils;
import testkit.Apps;
import testkit.Client;
import testkit.Client.Answer;
import testkit.Collector;
import testkit.Log;
import testkit.Metric;
import testkit.Span;
import testkit.Trace;

/** What an app writes to its log and tells Vitthas by itself. */
class DeskTest {

  private static ConfigurableApplicationContext app;
  private static Client desk;

  @BeforeAll
  static void start() {
    app = Apps.measured(DeskApp.class, "vitthas.layers.BadgeFilter=guard");
    desk = Apps.clientOf(app);
  }

  @AfterAll
  static void stop() {
    app.close();
  }

  private static Log logOf(Answer answer) {
    String id = answer.trace().entry().traceId();
    return Collector.SHARED.log(line -> line.traceId().equals(id));
  }

  @Test
  void showsALineOfTheLogOnTheStepThatWroteIt() {
    Answer answer = desk.post("/tickets", "My screen is black");
    Log line = logOf(answer);
    assertThat(line.text()).isEqualTo("Opened a ticket");
    assertThat(line.severity()).isEqualTo("info");
    assertThat(line.spanId()).isEqualTo(answer.trace().find("TicketController.open").id());
  }

  @Test
  void sendsTheValuesNextToTheMessageWithoutSecrets() {
    assertThat(logOf(desk.post("/tickets", "hunter2")).attributes())
        .containsEntry("ticket", "7")
        .containsEntry("desk", "north")
        .containsEntry("password", "[Redacted]");
  }

  @Test
  void hidesSecretsInTheMessageAndCutsWhatIsTooLong() {
    assertThat(logOf(desk.post("/log", "Sent Authorization: Bearer abc.def.ghi to them")).text())
        .doesNotContain("abc.def.ghi")
        .startsWith("Sent Authorization: ");
    assertThat(logOf(desk.post("/log", "x".repeat(20_000))).text()).hasSize(8_192);
  }

  @Test
  void sendsTheExceptionThatALineIsAbout() {
    Answer answer = desk.get("/quiet");
    Log line = logOf(answer);
    assertThat(line.severity()).isEqualTo("error");
    assertThat(line.attributes())
        .containsEntry("exception.type", "java.lang.IllegalStateException")
        .containsEntry("exception.message", "Out of paper");
    assertThat(line.attributes().get("exception.stacktrace"))
        .startsWith("java.lang.IllegalStateException: Out of paper\n\tat desk.TicketController.");
    assertThat(answer.trace().entry().hasFailed()).isFalse();
  }

  @Test
  void showsWhatTomcatSaysAboutAnException() {
    // Jetty only does so after it has said that the request ended
    assumeTrue(ClassUtils.isPresent("org.apache.catalina.startup.Tomcat", null));
    Log line = logOf(desk.get("/loud"));
    assertThat(line.severity()).isIn("error", "warn");
    assertThat(line.attributes()).containsEntry("exception.message", "The desk is on fire");
  }

  @Test
  void countsAnErrorThatTheAppCaughtOnlyWhenTheAnswerFailed() {
    Trace failed = desk.get("/caught?status=503").trace();
    assertThat(failed.exceptions()).containsExactly("TicketController.caught: The drawer is stuck");
    assertThat(failed.entry().hasFailed()).isTrue();
    Trace answered = desk.get("/caught?status=200").trace();
    assertThat(answered.entry().hasFailed()).isFalse();
  }

  @Test
  void measuresAPartOfAMethodThatTheAppNames() {
    assertThat(desk.get("/invoice").trace().outline())
        .isEqualTo(
            """
            request GET /invoice
              guard BadgeFilter
              handler TicketController.invoice
                provider render the invoice
                  provider load the logo\
            """);
  }

  @Test
  void continuesTheTraceInAJobThatGotTheHeaders() {
    Trace trace = desk.get("/hand-over").traceWith("night shift");
    assertThat(trace.find("night shift").layer()).isEqualTo("job");
    assertThat(trace.find("night shift").parentId())
        .isEqualTo(trace.find("TicketController.handOver").id());
  }

  @Test
  void letsAThreadOfTheAppBelongToTheRequest() {
    assertThat(logOf(desk.get("/thread")).text()).isEqualTo("Still the same request");
  }

  @Test
  void showsAStepInTheLayerThatTheAppNames() {
    Trace trace = desk.get("/quiet", "x-badge", "expired").trace();
    assertThat(trace.find("BadgeFilter").layer()).isEqualTo("guard");
  }

  @Test
  void sendsMetricsThatWereMadeBeforeTheSdkStarted() {
    desk.post("/tickets", "Hello");
    Collector vitthas = Collector.SHARED;
    assertThat(vitthas.metric("tickets.opened").attributes()).containsEntry("plan", "free");
    assertThat(vitthas.metric("tickets.length").unit()).isEqualTo("{character}");
    assertThat(vitthas.metric("tickets.waiting").value()).isEqualTo(3);
  }

  @Test
  void aMeasurementSaysWhichStepTookIt() {
    Trace trace = desk.post("/letters", "x".repeat(4_321)).trace();
    // The step is too short to be sent, but its measurement needs it
    Span step = trace.find("count the letters");
    assertThat(Collector.SHARED.exemplarOf("tickets.length", 4_321))
        .isEqualTo(new Metric.Exemplar(step.traceId(), step.id(), 4_321));
  }

  @Test
  void measuresTheProcess() {
    System.gc();
    Collector vitthas = Collector.SHARED;
    assertThat(vitthas.metric("process.memory.usage").value()).isGreaterThan(10e6);
    assertThat(vitthas.metric("jvm.memory.used").value()).isGreaterThan(1e6);
    assertThat(vitthas.metric("process.cpu.utilization").value()).isBetween(0.0, 1.0);
    assertThat(vitthas.metric("jvm.thread.count").value()).isGreaterThan(5);
    assertThat(vitthas.metric("jvm.gc.duration").attributes()).containsKey("jvm.gc.action");
  }

  @Test
  void saysWhichAppAndProcessTheDataIsFrom() {
    assertThat(desk.get("/invoice").trace().entry().app())
        .containsEntry("service.name", "shop")
        .containsEntry("service.version", "1.2.3")
        .containsEntry("fw.name", "spring")
        .containsEntry("process.runtime.name", "java")
        .containsKeys("service.instance.id", "process.creation.time", "host.name");
    assertThat(Collector.SHARED.headers.get("x-vitthas-key")).containsExactly("vtk_test");
  }
}
