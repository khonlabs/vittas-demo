package io.github.khonlabs.vitthas.internal.messaging;

import io.github.khonlabs.vitthas.internal.core.Failure;
import io.github.khonlabs.vitthas.internal.core.Library;
import io.github.khonlabs.vitthas.internal.core.Propagation;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.spring.Proxies;
import io.opentelemetry.context.Scope;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Future;
import org.apache.kafka.clients.producer.Callback;
import org.apache.kafka.clients.producer.Producer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.clients.producer.RecordMetadata;
import org.apache.kafka.common.header.Headers;

/** Stands in for a producer, and measures how long each message takes to reach Kafka. */
final class KafkaProducerSteps {

  private KafkaProducerSteps() {}

  @SuppressWarnings("unchecked") // It has every interface of the producer
  static <K, V> Producer<K, V> trace(Producer<K, V> producer) {
    return Safely.get(
        () ->
            (Producer<K, V>)
                Proxies.standIn(
                    producer,
                    (standIn, called, arguments) ->
                        isSending(called)
                            ? send(producer, called, arguments)
                            : Proxies.call(producer, called, arguments)),
        producer);
  }

  private static boolean isSending(Method called) {
    return called.getName().equals("send") && called.getReturnType() == Future.class;
  }

  private static <K, V> Object send(Producer<K, V> producer, Method called, Object[] arguments)
      throws Throwable {
    ProducerRecord<?, ?> message = (ProducerRecord<?, ?>) arguments[0];
    Step step = Library.start(() -> Broker.KAFKA.send(message.topic()));
    if (step == Step.NONE) {
      return Proxies.call(producer, called, arguments);
    }
    Callback callback = arguments.length > 1 ? (Callback) arguments[1] : null;
    try (Scope ignored = step.activate()) {
      Safely.run(() -> address(message.headers()));
      return send(
          producer,
          message,
          (sent, thrown) -> {
            step.end(thrown == null ? null : Failure.elsewhere(thrown));
            if (callback != null) {
              callback.onCompletion(sent, thrown);
            }
          });
    } catch (Throwable thrown) {
      step.end(thrown);
      throw thrown;
    }
  }

  @SuppressWarnings("unchecked") // The producer gets the message that it was given
  private static <K, V> Future<RecordMetadata> send(
      Producer<K, V> producer, ProducerRecord<?, ?> message, Callback callback) {
    return producer.send((ProducerRecord<K, V>) message, callback);
  }

  /** Lets whoever handles the message continue the trace. */
  private static void address(Headers headers) {
    try {
      Propagation.headers()
          .forEach((name, value) ->
              // A message that is passed on still has those of the one before it
              headers.remove(name).add(name, value.getBytes(StandardCharsets.UTF_8)));
    } catch (IllegalStateException sentBefore) {
      // Kafka locks the headers of a message that it has sent, and an app can send it again
    }
  }
}
