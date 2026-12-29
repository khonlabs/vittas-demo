import static org.assertj.core.api.Assertions.assertThat;

import courier.CourierApp;
import java.util.UUID;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.context.ConfigurableApplicationContext;
import testkit.Apps;
import testkit.Client;
import testkit.Servers;
import testkit.Trace;

/** What a developer sees of messages that an app sends and handles with RabbitMQ. */
class RabbitTest {

  /** Tests with another version of Spring Boot can use the same server at the same time. */
  private static final String QUEUE = "parcels-" + UUID.randomUUID();

  private static ConfigurableApplicationContext app;
  private static Client courier;

  @BeforeAll
  static void start() {
    Servers.need(5672);
    app =
        Apps.measured(
            CourierApp.class,
            "spring.profiles.active=rabbitmq",
            "courier.queue=" + QUEUE,
            "spring.rabbitmq.listener.simple.default-requeue-rejected=false");
    courier = Apps.clientOf(app);
  }

  @AfterAll
  static void stop() {
    if (app != null) {
      app.close();
    }
  }

  @Test
  void showsWhoHandlesAMessageInTheTraceOfTheRequestThatSentIt() {
    Trace trace = courier.post("/parcels", "\"a book\"").traceWith("Driver.deliver");
    assertThat(trace.outline())
        .isEqualTo(
            """
            request POST /parcels
              handler ParcelController.send
                provider RabbitSender.send
                  external send %1$s
                    job %1$s
                      handler Driver.deliver\
            """
                .formatted(QUEUE));
    assertThat(trace.find("send " + QUEUE).kind()).isEqualTo("producer");
    assertThat(trace.find(QUEUE).attributes())
        .containsEntry("messaging.system", "rabbitmq")
        .containsEntry("messaging.destination.name", QUEUE)
        .containsEntry("fw.native", "@RabbitListener");
  }

  @Test
  void saysWhyAMessageCouldNotBeHandled() {
    Trace trace = courier.post("/parcels", "\"a heavy piano\"").traceWith("Driver.deliver");
    assertThat(trace.find(QUEUE).hasFailed()).isTrue();
    assertThat(trace.exceptions())
        .containsExactly("Driver.deliver: Nobody can lift \"a heavy piano\"");
    assertThat(trace.find("POST /parcels").hasFailed()).isFalse();
  }
}
