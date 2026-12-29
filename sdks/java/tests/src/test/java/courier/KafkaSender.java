package courier;

import org.apache.kafka.clients.producer.ProducerRecord;
import org.springframework.context.annotation.Profile;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Service;

/** Hands parcels and letters to the queue. */
@Service
@Profile("kafka")
class KafkaSender implements Post {

  private final KafkaTemplate<String, String> kafka;

  KafkaSender(KafkaTemplate<String, String> kafka) {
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
