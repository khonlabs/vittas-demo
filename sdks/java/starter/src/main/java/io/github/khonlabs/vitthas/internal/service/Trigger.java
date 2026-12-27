package io.github.khonlabs.vitthas.internal.service;

import java.lang.reflect.Method;
import org.springframework.aop.support.AopUtils;
import org.springframework.core.annotation.MergedAnnotations;
import org.springframework.core.annotation.MergedAnnotations.SearchStrategy;

/** Annotations that make Spring call a method by itself. Most apps have few of the libraries. */
enum Trigger {
  SCHEDULED("org.springframework.scheduling.annotation.Scheduled", false),
  KAFKA("org.springframework.kafka.annotation.KafkaListener", true),
  RABBIT("org.springframework.amqp.rabbit.annotation.RabbitListener", true),
  JMS("org.springframework.jms.annotation.JmsListener", true),
  PULSAR("org.springframework.pulsar.annotation.PulsarListener", true),
  SQS("io.awspring.cloud.sqs.annotation.SqsListener", true);

  private final String type;
  private final boolean isMessage;

  Trigger(String type, boolean isMessage) {
    this.type = type;
    this.isMessage = isMessage;
  }

  /** Gives nothing for a method that only other methods call. */
  static Trigger of(Method method, Class<?> type) {
    MergedAnnotations annotations =
        MergedAnnotations.from(
            AopUtils.getMostSpecificMethod(method, type), SearchStrategy.TYPE_HIERARCHY);
    for (Trigger trigger : values()) {
      if (annotations.isPresent(trigger.type)) {
        return trigger;
      }
    }
    return null;
  }

  /** It handles a message, and is not only work of its own. */
  boolean isMessage() {
    return isMessage;
  }

  String annotation() {
    return "@" + type.substring(type.lastIndexOf('.') + 1);
  }
}
