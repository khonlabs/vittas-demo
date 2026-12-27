package io.github.khonlabs.vitthas.internal.outgoing;

import java.net.http.HttpClient;
import org.springframework.beans.factory.config.BeanPostProcessor;

/** Measures the client that comes with Java, when it is a bean. */
final class HttpClientSteps implements BeanPostProcessor {

  @Override
  public Object postProcessAfterInitialization(Object bean, String name) {
    return bean instanceof HttpClient client ? TracedHttpClient.of(client) : bean;
  }
}
