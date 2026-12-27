package io.github.khonlabs.vitthas.internal.service;

import java.lang.reflect.Method;
import org.springframework.aop.support.AopUtils;
import org.springframework.core.annotation.MergedAnnotation;
import org.springframework.core.annotation.MergedAnnotations;
import org.springframework.core.annotation.MergedAnnotations.SearchStrategy;
import org.springframework.util.AntPathMatcher;
import org.springframework.util.ReflectionUtils;

/** Annotations that make Spring call a method by itself. Most apps have few of the libraries. */
enum Trigger {
  SCHEDULED("org.springframework.scheduling.annotation.Scheduled", Kind.WORK),
  EVENT("org.springframework.context.event.EventListener", Kind.WORK),
  KAFKA("org.springframework.kafka.annotation.KafkaListener", Kind.MESSAGE),
  RABBIT("org.springframework.amqp.rabbit.annotation.RabbitListener", Kind.MESSAGE),
  JMS("org.springframework.jms.annotation.JmsListener", Kind.MESSAGE),
  PULSAR("org.springframework.pulsar.annotation.PulsarListener", Kind.MESSAGE),
  SQS("io.awspring.cloud.sqs.annotation.SqsListener", Kind.MESSAGE),
  SOCKET("org.springframework.messaging.handler.annotation.MessageMapping", Kind.SOCKET),
  SUBSCRIPTION("org.springframework.messaging.simp.annotation.SubscribeMapping", Kind.SOCKET);

  /** What a method is called for. */
  private enum Kind {
    WORK,
    MESSAGE,
    SOCKET
  }

  private final String type;
  private final Kind kind;

  Trigger(String type, Kind kind) {
    this.type = type;
    this.kind = kind;
  }

  /** Gives nothing for a method that only other methods call. */
  static Trigger of(Method method, Class<?> type) {
    MergedAnnotations annotations = annotationsOf(method, type);
    for (Trigger trigger : values()) {
      if (annotations.isPresent(trigger.type)) {
        return trigger;
      }
    }
    return null;
  }

  static boolean isIn(Class<?> type) {
    for (Method method : ReflectionUtils.getUniqueDeclaredMethods(type)) {
      if (of(method, type) != null) {
        return true;
      }
    }
    return false;
  }

  private static MergedAnnotations annotationsOf(Method method, Class<?> type) {
    return MergedAnnotations.from(
        AopUtils.getMostSpecificMethod(method, type), SearchStrategy.TYPE_HIERARCHY);
  }

  /** It handles a message, and is not only work of its own. */
  boolean isMessage() {
    return kind != Kind.WORK;
  }

  String annotation() {
    return "@" + type.substring(type.lastIndexOf('.') + 1);
  }

  /**
   * Gives the job that a call from Spring is. Clients of a WebSocket know a method by its path, as
   * in {@code WS /orders/{id}}.
   *
   * @param name of the method
   */
  String jobName(String name, Method method, Class<?> type) {
    if (kind != Kind.SOCKET) {
      return name;
    }
    String path = pathIn(annotationsOf(method, type).get(this.type));
    String base =
        pathIn(MergedAnnotations.from(type, SearchStrategy.TYPE_HIERARCHY).get(SOCKET.type));
    return "WS " + new AntPathMatcher().combine(base, path);
  }

  private static String pathIn(MergedAnnotation<?> mapping) {
    return mapping.isPresent() ? String.join(", ", mapping.getStringArray("value")) : "";
  }
}
