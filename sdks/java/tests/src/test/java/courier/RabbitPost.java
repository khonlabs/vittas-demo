package courier;

import org.springframework.amqp.core.Queue;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.stereotype.Service;

@Configuration
@Profile("rabbitmq")
class RabbitPost {

  @Bean
  Queue parcels(@Value("${courier.queue}") String name) {
    return new Queue(name, true, false, true);
  }

  @Service
  @Profile("rabbitmq")
  static class Sender implements Post {

    private final RabbitTemplate rabbit;
    private final Queue parcels;

    Sender(RabbitTemplate rabbit, Queue parcels) {
      this.rabbit = rabbit;
      this.parcels = parcels;
    }

    @Override
    public void send(String kind, String content) {
      rabbit.convertAndSend(kind.equals("parcels") ? parcels.getName() : kind, content);
    }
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
