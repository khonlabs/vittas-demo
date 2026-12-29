package io.github.khonlabs.vittas.internal.outgoing;

import io.github.khonlabs.vittas.internal.spring.WhenMeasured;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.util.ClassUtils;
import org.springframework.web.client.RestClient;
import org.springframework.web.reactive.function.client.WebClient;

/** Measures requests to other services. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
class OutgoingAutoConfiguration {

  @Bean(autowireCandidate = false)
  static HttpClientSteps vittasHttpClients(ConfigurableListableBeanFactory beans) {
    return new HttpClientSteps(beans);
  }

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(RestClient.class)
  static class Blocking {

    private static final String INTERFACES =
        "org.springframework.web.client.support.RestClientHttpServiceGroupConfigurer";

    @Bean(autowireCandidate = false)
    static ClientSteps vittasClients(ConfigurableListableBeanFactory beans) {
      return new ClientSteps(beans);
    }

    @Bean
    @ConditionalOnClass(name = INTERFACES)
    static HttpInterfaceSteps<RestClient.Builder> vittasInterfaces() {
      return new HttpInterfaceSteps<>(
          ClassUtils.resolveClassName(INTERFACES, null),
          RestClient.Builder.class,
          ClientSteps::traceNow);
    }
  }

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(WebClient.class)
  static class Reactive {

    private static final String INTERFACES =
        "org.springframework.web.reactive.function.client.support"
            + ".WebClientHttpServiceGroupConfigurer";

    @Bean(autowireCandidate = false)
    static WebClientSteps vittasWebClients(ConfigurableListableBeanFactory beans) {
      return new WebClientSteps(beans);
    }

    @Bean
    @ConditionalOnClass(name = INTERFACES)
    static HttpInterfaceSteps<WebClient.Builder> vittasReactiveInterfaces() {
      return new HttpInterfaceSteps<>(
          ClassUtils.resolveClassName(INTERFACES, null),
          WebClient.Builder.class,
          WebClientSteps::trace);
    }
  }
}
