import static org.assertj.core.api.Assertions.assertThat;

import courier.CourierApp;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.kafka.test.EmbeddedKafkaBroker;
import org.springframework.kafka.test.EmbeddedKafkaKraftBroker;
import testkit.Apps;
import testkit.Client;
import testkit.Collector;
import testkit.Span;
import testkit.Trace;

/** What a developer sees of messages that an app sends and handles with Kafka. */
class KafkaTest {

  private static EmbeddedKafkaBroker kafka;
  private static ConfigurableApplicationContext app;
  private static Client courier;

  @BeforeAll
  static void start() {
    kafka = new EmbeddedKafkaKraftBroker(1, 1, "parcels", "letters");
    kafka.afterPropertiesSet();
    app =
        Apps.measured(
            CourierApp.class,
            "spring.profiles.active=kafka",
            "spring.kafka.bootstrap-servers=" + kafka.getBrokersAsString(),
            "spring.kafka.consumer.auto-offset-reset=earliest");
    courier = Apps.clientOf(app);
  }

  @AfterAll
  static void stop() {
    app.close();
    kafka.destroy();
  }

  @Test
  void showsWhoHandlesAMessageInTheTraceOfTheRequestThatSentIt() {
    Trace trace = courier.post("/parcels", "\"a book\"").traceWith("Driver.deliver");
    assertThat(trace.outline())
        .isEqualTo(
            """
            request POST /parcels
              handler ParcelController.send
                provider KafkaSender.send
                  external send parcels
                    job parcels
                      handler Driver.deliver\
            """);
    Span sent = trace.find("send parcels");
    assertThat(sent.kind()).isEqualTo("producer");
    assertThat(sent.attributes())
        .containsEntry("messaging.system", "kafka")
        .containsEntry("messaging.destination.name", "parcels")
        .containsEntry("fw.native", "KafkaTemplate");
    Span handled = trace.find("parcels");
    assertThat(handled.kind()).isEqualTo("consumer");
    assertThat(handled.attributes())
        .containsEntry("messaging.system", "kafka")
        .containsEntry("messaging.destination.name", "parcels")
        .containsEntry("fw.native", "@KafkaListener");
  }

  @Test
  void saysWhyAMessageCouldNotBeHandled() {
    Trace trace = courier.post("/parcels", "\"a heavy piano\"").traceWith("Driver.deliver");
    assertThat(trace.find("parcels").hasFailed()).isTrue();
    assertThat(trace.exceptions())
        .containsExactly("Driver.deliver: Nobody can lift \"a heavy piano\"");
    // Whoever sent it got an answer long before
    assertThat(trace.find("POST /parcels").hasFailed()).isFalse();
  }

  @Test
  void letsAnAppSendTheSameMessageAgain() {
    assertThat(courier.post("/parcels", "\"twice\"").status()).isEqualTo(200);
  }

  @Test
  void makesOneJobOfABatchOfMessages() {
    courier.post("/letters", "[\"one\", \"two\"]");
    assertThat(Collector.SHARED.traceOf("Driver.deliverAll").has("letters")).isTrue();
  }

  @Test
  void showsAMessageThatNeverArrived() {
    Trace trace = courier.post("/lost/no+such+topic", "\"a book\"").trace();
    assertThat(trace.find("send no+such+topic").hasFailed()).isTrue();
    assertThat(trace.entry().hasFailed()).isTrue();
  }
}
