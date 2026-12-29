package io.github.khonlabs.vittas.internal.messaging;

import io.github.khonlabs.vittas.internal.core.Job;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import java.nio.charset.StandardCharsets;
import java.util.function.UnaryOperator;
import java.util.stream.Collectors;
import org.apache.kafka.clients.consumer.Consumer;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.ConsumerRecords;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.header.Header;
import org.apache.kafka.common.header.Headers;
import org.springframework.kafka.listener.BatchInterceptor;
import org.springframework.kafka.listener.RecordInterceptor;

/** Makes a job of each message that a listener gets, or of each batch. */
final class KafkaListenerJobs {

  /** Spring tells about the start and the end of a message on the same thread. */
  private final ThreadLocal<Job> running = new ThreadLocal<>();

  final class Records implements RecordInterceptor<Object, Object> {

    @Override
    public ConsumerRecord<Object, Object> intercept(
        ConsumerRecord<Object, Object> message, Consumer<Object, Object> consumer) {
      begin(Broker.KAFKA.handle(message.topic()), headersOf(message));
      return message;
    }

    @Override
    public void success(ConsumerRecord<Object, Object> message, Consumer<Object, Object> consumer) {
      end(null);
    }

    @Override
    public void failure(
        ConsumerRecord<Object, Object> message,
        Exception thrown,
        Consumer<Object, Object> consumer) {
      end(thrown);
    }

    @Override
    public void clearThreadState(Consumer<?, ?> consumer) {
      end(null);
    }
  }

  final class Batches implements BatchInterceptor<Object, Object> {

    @Override
    public ConsumerRecords<Object, Object> intercept(
        ConsumerRecords<Object, Object> messages, Consumer<Object, Object> consumer) {
      String topics =
          messages.partitions().stream()
              .map(TopicPartition::topic)
              .distinct()
              .sorted()
              .collect(Collectors.joining(", "));
      // Messages of a batch come from many traces, and a job can continue only one
      UnaryOperator<String> headers =
          messages.count() == 1 ? headersOf(messages.iterator().next()) : name -> null;
      begin(Broker.KAFKA.handle(topics), headers);
      return messages;
    }

    @Override
    public void success(
        ConsumerRecords<Object, Object> messages, Consumer<Object, Object> consumer) {
      end(null);
    }

    @Override
    public void failure(
        ConsumerRecords<Object, Object> messages,
        Exception thrown,
        Consumer<Object, Object> consumer) {
      end(thrown);
    }

    @Override
    public void clearThreadState(Consumer<?, ?> consumer) {
      end(null);
    }
  }

  private void begin(StepOptions options, UnaryOperator<String> headers) {
    end(null);
    running.set(Job.begin(options, headers));
  }

  private void end(Throwable thrown) {
    Job job = running.get();
    if (job != null) {
      running.remove();
      job.end(thrown);
    }
  }

  private static UnaryOperator<String> headersOf(ConsumerRecord<?, ?> message) {
    return name -> valueOf(message.headers(), name);
  }

  static String valueOf(Headers headers, String name) {
    Header header = headers.lastHeader(name);
    return header == null || header.value() == null
        ? null
        : new String(header.value(), StandardCharsets.UTF_8);
  }
}
