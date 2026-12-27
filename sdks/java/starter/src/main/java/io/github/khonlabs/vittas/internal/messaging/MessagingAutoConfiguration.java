package io.github.khonlabs.vittas.internal.messaging;

import io.github.khonlabs.vittas.internal.spring.WhenMeasured;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.core.KafkaTemplate;

/** Measures messages that the app sends to queues, and those that it handles. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
class MessagingAutoConfiguration {

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(KafkaTemplate.class)
  static class Kafka {

    @Bean(autowireCandidate = false)
    static KafkaSteps vittasKafka() {
      return new KafkaSteps();
    }
  }

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(RabbitTemplate.class)
  static class Rabbit {

    @Bean(autowireCandidate = false)
    static RabbitSteps vittasRabbit() {
      return new RabbitSteps();
    }
  }
}
