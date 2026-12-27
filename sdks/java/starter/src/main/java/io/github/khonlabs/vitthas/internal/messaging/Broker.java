package io.github.khonlabs.vitthas.internal.messaging;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Names;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.opentelemetry.api.common.Attributes;

/**
 * A system that keeps messages until a service handles them.
 *
 * @param system its name in OpenTelemetry
 * @param sender the class that apps send messages with
 * @param listener the annotation of methods that handle them
 */
record Broker(String system, String sender, String listener) {

  static final Broker KAFKA = new Broker("kafka", "KafkaTemplate", "@KafkaListener");
  static final Broker RABBITMQ = new Broker("rabbitmq", "RabbitTemplate", "@RabbitListener");

  /**
   * @param destination such as a topic or a queue
   */
  StepOptions send(String destination) {
    return StepOptions.of("send " + destination, Layer.EXTERNAL, sender)
        .forLater()
        .with(describe(destination));
  }

  /**
   * @param source where the message comes from, such as a topic or a queue
   */
  StepOptions handle(String source) {
    return StepOptions.of(source, Layer.JOB, listener).with(describe(source));
  }

  private Attributes describe(String destination) {
    return Attributes.of(Names.MESSAGING_SYSTEM, system, Names.DESTINATION, destination);
  }
}
