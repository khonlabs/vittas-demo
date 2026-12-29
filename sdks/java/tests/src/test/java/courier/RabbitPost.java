package courier;

import org.springframework.amqp.core.Queue;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

@Configuration
@Profile("rabbitmq")
class RabbitPost {

  @Bean
  Queue parcels(@Value("${courier.queue}") String name) {
    return new Queue(name, true, false, true);
  }

  @Component
  @Profile("rabbitmq")
  static class Driver {

    @RabbitListener(queues = "${courier.queue}")
    void deliver(String parcel) {
      if (parcel.contains("heavy")) {
        throw new IllegalStateException("Nobody can lift " + parcel);
      }
    }
  }
}
