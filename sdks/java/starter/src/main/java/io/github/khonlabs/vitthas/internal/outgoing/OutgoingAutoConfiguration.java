package io.github.khonlabs.vitthas.internal.outgoing;

import io.github.khonlabs.vitthas.internal.spring.WhenMeasured;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.client.RestClient;
import org.springframework.web.reactive.function.client.WebClient;

/** Measures requests to other services. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
class OutgoingAutoConfiguration {

  @Bean(autowireCandidate = false)
  static HttpClientSteps vitthasHttpClients() {
    return new HttpClientSteps();
  }

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(RestClient.class)
  static class Blocking {

    @Bean(autowireCandidate = false)
    static ClientSteps vitthasClients() {
      return new ClientSteps();
    }
  }

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(WebClient.class)
  static class Reactive {

    @Bean(autowireCandidate = false)
    static WebClientSteps vitthasWebClients() {
      return new WebClientSteps();
    }
  }
}
