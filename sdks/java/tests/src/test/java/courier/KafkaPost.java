package courier;

import java.util.List;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.stereotype.Component;
import org.springframework.util.backoff.FixedBackOff;

@Configuration
@Profile("kafka")
class KafkaPost {

  /** Tries a message only once. */
  @Bean
  DefaultErrorHandler errors() {
    return new DefaultErrorHandler(new FixedBackOff(0, 0));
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
