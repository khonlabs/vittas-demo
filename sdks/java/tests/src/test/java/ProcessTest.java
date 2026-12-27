import static org.assertj.core.api.Assertions.assertThat;

import java.util.regex.Pattern;
import kiosk.KioskApp;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.parallel.Execution;
import org.junit.jupiter.api.parallel.ExecutionMode;
import testkit.Client.Answer;
import testkit.Collector;
import testkit.Program;
import testkit.Span;

/** What happens while an app starts and ends, and with settings that count for all of it. */
@Execution(ExecutionMode.CONCURRENT)
class ProcessTest {

  private static final String KEY = "--OTEL_EXPORTER_OTLP_HEADERS=x-vitthas-key=vtk_test";

  private static String to(String address) {
    return "--OTEL_EXPORTER_OTLP_ENDPOINT=" + address;
  }

  private static String here() {
    return to(Collector.SHARED.address());
  }

  @Test
  void saysWhyAnAppCouldNotStart() {
    try (Program kiosk =
        new Program(KioskApp.class, KEY, here(), "--spring.profiles.active=broken")) {
      assertThat(kiosk.exitCode()).isEqualTo(1);
      Span startup = Collector.SHARED.span("Spring Boot startup");
      assertThat(startup.attributes()).containsEntry("fw.uncaught", "true");
      assertThat(startup.message()).isEqualTo("There is no drawer");
      assertThat(startup.exceptions()).hasSize(1);
      assertThat(kiosk.output()).contains("Application run failed").doesNotContain("[vitthas]");
      Collector.SHARED.log(line -> line.text().equals("Application run failed"));
    }
  }

  @Test
  void tellsAboutAThreadThatAnExceptionEnded() {
    try (Program kiosk = new Program(KioskApp.class, KEY, here())) {
      kiosk.client().get("/till");
      Span ended = Collector.SHARED.span("App process");
      assertThat(ended.message()).isEqualTo("The till is empty");
      assertThat(ended.attributes()).containsEntry("fw.uncaught", "true");
      kiosk.waitFor(
          Pattern.compile(
              "Exception in thread \"till\" java.lang.IllegalStateException: The till is empty\n"
                  + "\tat kiosk.KioskApp"));
    }
  }

  @Test
  void sendsWhatIsLeftWhenTheAppIsStopped() {
    try (Program kiosk = new Program(KioskApp.class, KEY, here())) {
      Answer answer = kiosk.client().get("/");
      assertThat(kiosk.stop()).isEqualTo(143);
      assertThat(answer.trace().outline())
          .isEqualTo("request GET /\n  handler KioskController.hello");
      assertThat(Collector.SHARED.log(line -> line.traceId().equals(answer.traceId())).text())
          .isEqualTo("Somebody came by");
    }
  }

  @Test
  void measuresAnAppThatHasOnlyTheWebStarter() {
    try (Program kiosk = Program.withBasicsOnly(KioskApp.class, KEY, here())) {
      Answer answer = kiosk.client().get("/");
      assertThat(answer.trace().outline())
          .isEqualTo("request GET /\n  handler KioskController.hello");
      assertThat(kiosk.output()).doesNotContain("[vitthas]");
    }
  }

  @Test
  void hasTheVersionOfTheBuildOnTheMachineOfADeveloper() {
    try (Program kiosk =
        new Program(
            KioskApp.class,
            KEY,
            here(),
            "--spring.profiles.active=local",
            "--spring.application.version=2.4.0")) {
      assertThat(kiosk.client().get("/").trace().entry().app())
          .containsEntry("service.version", "2.4.0")
          .containsEntry("deployment.environment.name", "local");
    }
  }

  @Test
  void letsAnAppEndThatHasNothingLeftToDo() {
    try (Program kiosk =
        new Program(KioskApp.class, KEY, here(), "--spring.main.web-application-type=none")) {
      assertThat(kiosk.exitCode()).isZero();
      assertThat(Collector.SHARED.span("opening").layer()).isEqualTo("job");
    }
  }

  @Test
  void runsUnmeasuredWithoutAKeyAndSaysSoOnce() {
    try (Program kiosk = new Program(KioskApp.class, here())) {
      assertThat(kiosk.client().get("/").body()).isEqualTo("hello");
      assertThat(kiosk.count("[vitthas] No API key is set, so nothing is sent.")).isEqualTo(1);
    }
  }

  @Test
  void runsUnmeasuredWithAnAddressThatIsNone() {
    try (Program kiosk = new Program(KioskApp.class, KEY, to("nowhere"))) {
      assertThat(kiosk.client().get("/").body()).isEqualTo("hello");
      assertThat(kiosk.output()).contains("\"nowhere/v1/traces\" is not an address");
    }
  }

  @Test
  void saysOnceThatTheReceiverDoesNotAnswer() {
    try (Program kiosk = new Program(KioskApp.class, KEY, to("http://localhost:1"))) {
      assertThat(kiosk.client().get("/").body()).isEqualTo("hello");
      kiosk.waitFor(Pattern.compile("Cannot send data to http://localhost:1"));
      kiosk.client().get("/");
      assertThat(kiosk.stop()).isEqualTo(143);
      assertThat(kiosk.count("[vitthas]")).isEqualTo(1);
      assertThat(kiosk.output()).doesNotContain("Failed to export");
    }
  }

  @Test
  void addsItsStepsToTheOpenTelemetryOfTheApp() {
    try (Program kiosk =
        new Program(
            KioskApp.class,
            KEY,
            to("http://localhost:1"),
            "--spring.profiles.active=own-telemetry",
            "--own.receiver=" + Collector.SHARED.address())) {
      kiosk.client().get("/");
      Span own = Collector.SHARED.span("own request");
      assertThat(own.attributes())
          .containsEntry("http.request.method", "GET")
          .containsEntry("http.route", "/")
          .containsEntry("http.response.status_code", "200");
      assertThat(Collector.SHARED.spans)
          .filteredOn(span -> span.parentId().equals(own.id()))
          .extracting(Span::name)
          .contains("KioskController.hello");
      assertThat(own.app()).containsEntry("service.name", "set-by-the-app");
      assertThat(kiosk.count("This app already sets up OpenTelemetry")).isEqualTo(1);
    }
  }
}
