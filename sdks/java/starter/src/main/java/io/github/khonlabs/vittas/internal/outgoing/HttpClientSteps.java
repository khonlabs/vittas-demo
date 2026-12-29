package io.github.khonlabs.vittas.internal.outgoing;

import io.github.khonlabs.vittas.internal.spring.BeanReplacer;
import java.net.http.HttpClient;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;

/** Measures the client that comes with Java, when it is a bean. */
final class HttpClientSteps extends BeanReplacer<HttpClient> {

  HttpClientSteps(ConfigurableListableBeanFactory beans) {
    super(HttpClient.class, beans);
  }

  @Override
  protected Object replace(HttpClient client, String name) {
    return TracedHttpClient.of(client);
  }
}
