package io.github.khonlabs.vitthas.internal.messaging;

import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.spring.Fields;
import java.util.function.Consumer;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.kafka.config.AbstractKafkaListenerContainerFactory;
import org.springframework.kafka.core.ProducerFactory;
import org.springframework.kafka.listener.AbstractMessageListenerContainer;
import org.springframework.kafka.listener.BatchInterceptor;
import org.springframework.kafka.listener.CompositeBatchInterceptor;
import org.springframework.kafka.listener.CompositeRecordInterceptor;
import org.springframework.kafka.listener.RecordInterceptor;

/** Finds what sends and receives messages of Kafka, before it opens its first connection. */
final class KafkaSteps implements BeanPostProcessor {

  private final KafkaListenerJobs jobs = new KafkaListenerJobs();

  @Override
  @SuppressWarnings("unchecked") // Interceptors do not look at what is in a message
  public Object postProcessBeforeInitialization(Object bean, String name) {
    Safely.run(() -> {
      if (bean instanceof ProducerFactory<?, ?> producers) {
        producers.addPostProcessor(KafkaProducerSteps::trace);
      } else if (bean instanceof AbstractKafkaListenerContainerFactory<?, ?, ?> listeners) {
        var any = (AbstractKafkaListenerContainerFactory<?, Object, Object>) listeners;
        listen(any, any::setRecordInterceptor, any::setBatchInterceptor);
      } else if (bean instanceof AbstractMessageListenerContainer<?, ?> listener) {
        var any = (AbstractMessageListenerContainer<Object, Object>) listener;
        listen(any, any::setRecordInterceptor, any::setBatchInterceptor);
      }
    });
    return bean;
  }

  /** The interceptor of the app goes first, because it can leave out a message. */
  @SuppressWarnings("unchecked")
  private void listen(
      Object target,
      Consumer<RecordInterceptor<Object, Object>> setRecords,
      Consumer<BatchInterceptor<Object, Object>> setBatches) {
    var records = Fields.read(target, "recordInterceptor", RecordInterceptor.class);
    // A container that comes from a factory already has it
    if (!(records instanceof Records)) {
      setRecords.accept(new Records(records, jobs.new Records()));
    }
    var batches = Fields.read(target, "batchInterceptor", BatchInterceptor.class);
    if (!(batches instanceof Batches)) {
      setBatches.accept(new Batches(batches, jobs.new Batches()));
    }
  }

  /** Tells ours from the interceptors of the app, which may have none. */
  private static final class Records extends CompositeRecordInterceptor<Object, Object> {
    Records(RecordInterceptor<Object, Object> own, RecordInterceptor<Object, Object> ours) {
      super(own == null ? (message, consumer) -> message : own, ours);
    }
  }

  private static final class Batches extends CompositeBatchInterceptor<Object, Object> {
    Batches(BatchInterceptor<Object, Object> own, BatchInterceptor<Object, Object> ours) {
      super(own == null ? (messages, consumer) -> messages : own, ours);
    }
  }
}
