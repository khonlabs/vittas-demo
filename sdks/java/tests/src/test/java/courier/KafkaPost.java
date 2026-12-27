package courier;

import java.util.List;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.stereotype.Component;
import org.springframework.stereotype.Service;
import org.springframework.util.backoff.FixedBackOff;

@Configuration
@Profile("kafka")
class KafkaPost {

  /** Tries a message only once. */
  @Bean
  DefaultErrorHandler errors() {
    return new DefaultErrorHandler(new FixedBackOff(0, 0));
  }

  @Service
  @Profile("kafka")
  static class Sender implements Post {

    private final KafkaTemplate<String, String> kafka;

    Sender(KafkaTemplate<String, String> kafka) {
      this.kafka = kafka;
    }

    @Override
    public void send(String kind, String content) throws Exception {
      ProducerRecord<String, String> message = new ProducerRecord<>(kind, content);
      kafka.send(message).get();
      if (content.contains("twice")) {
        kafka.send(message).get();
      }
    }
  }

  @Component
  @Profile("kafka")
  static class Driver {

    @KafkaListener(topics = "parcels", groupId = "drivers")
    void deliver(String parcel) {
      if (parcel.contains("heavy")) {
        throw new IllegalStateException("Nobody can lift " + parcel);
      }
    }

    @KafkaListener(topics = "letters", groupId = "drivers", batch = "true")
    void deliverAll(List<String> letters) {}
  }
}
