package io.github.khonlabs.vittas.internal.messaging;

import io.github.khonlabs.vittas.internal.core.Job;
import io.github.khonlabs.vittas.internal.core.Library;
import io.github.khonlabs.vittas.internal.core.Propagation;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.spring.Fields;
import io.opentelemetry.context.Scope;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Consumer;
import org.aopalliance.aop.Advice;
import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.springframework.amqp.core.Correlation;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessagePostProcessor;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.config.BaseRabbitListenerContainerFactory;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.amqp.rabbit.listener.AbstractMessageListenerContainer;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.util.ObjectUtils;
import org.springframework.util.StringUtils;

/** Finds what sends and receives messages of RabbitMQ. */
final class RabbitSteps implements BeanPostProcessor {

  @Override
  public Object postProcessBeforeInitialization(Object bean, String name) {
    Safely.run(() -> {
      if (bean instanceof RabbitTemplate template) {
        template.addBeforePublishPostProcessors(new Sent());
      } else if (bean instanceof BaseRabbitListenerContainerFactory<?> listeners) {
        listen(listeners, listeners::setAdviceChain);
      } else if (bean instanceof AbstractMessageListenerContainer listener) {
        listen(listener, listener::setAdviceChain);
      }
    });
    return bean;
  }

  /** Goes around what the app added itself, because one of them may try a message again. */
  private static void listen(Object target, Consumer<Advice[]> set) {
    Advice[] own = Fields.read(target, "adviceChain", Advice[].class);
    // A container that comes from a factory already has it
    if (ObjectUtils.isEmpty(own)) {
      set.accept(new Advice[] {new Handled()});
    } else if (!(own[0] instanceof Handled)) {
      set.accept(ObjectUtils.addObjectToArray(own, new Handled(), 0));
    }
  }

  /** Makes a job of each message that a listener gets, or of each batch. */
  private static final class Handled implements MethodInterceptor {

    @Override
    public Object invoke(MethodInvocation call) throws Throwable {
      List<Message> messages = messagesOf(call.getArguments()[1]);
      if (messages.isEmpty()) {
        return call.proceed();
      }
      MessageProperties first = messages.get(0).getMessageProperties();
      // Messages of a batch come from many traces, and a job can continue only one
      Map<String, Object> headers = messages.size() == 1 ? first.getHeaders() : Map.of();
      return Job.run(
          Broker.RABBITMQ.handle(first.getConsumerQueue()),
          name -> Objects.toString(headers.get(name), null),
          call::proceed);
    }

    private static List<Message> messagesOf(Object given) {
      Collection<?> all = given instanceof Collection<?> batch ? batch : Arrays.asList(given);
      return all.stream().filter(Message.class::isInstance).map(Message.class::cast).toList();
    }
  }

  /**
   * Runs right before a message leaves. RabbitMQ does not say when it arrived, so the step only
   * tells that it was sent, and lets whoever handles it continue the trace.
   */
  private static final class Sent implements MessagePostProcessor {

    @Override
    public Message postProcessMessage(Message message) {
      return message;
    }

    @Override
    public Message postProcessMessage(
        Message message, Correlation correlation, String exchange, String routingKey) {
      // Without an exchange, the message goes to the queue with this name
      Step step =
          Library.start(
              () -> Broker.RABBITMQ.send(StringUtils.hasLength(exchange) ? exchange : routingKey));
      if (step != Step.NONE) {
        try (Scope ignored = step.activate()) {
          MessageProperties properties = message.getMessageProperties();
          Safely.run(() ->
              Propagation.sendQueued(
                  name -> Objects.toString(properties.getHeaders().get(name), null),
                  properties::setHeader));
        }
        step.end();
      }
      return message;
    }
  }
}
