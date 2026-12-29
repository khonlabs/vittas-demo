package courier;

import org.springframework.amqp.core.Queue;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

/** Hands parcels and letters to the queue. */
@Service
@Profile("rabbitmq")
class RabbitSender implements Post {

  private final RabbitTemplate rabbit;
  private final Queue parcels;

  RabbitSender(RabbitTemplate rabbit, Queue parcels) {
    this.rabbit = rabbit;
    this.parcels = parcels;
  }

  @Override
  public void send(String kind, String content) {
    rabbit.convertAndSend(kind.equals("parcels") ? parcels.getName() : kind, content);
  }
}
