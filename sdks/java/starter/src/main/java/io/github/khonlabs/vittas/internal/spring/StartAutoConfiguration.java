package io.github.khonlabs.vittas.internal.spring;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.metrics.ProcessMetrics;
import io.github.khonlabs.vittas.internal.send.Sdk;
import io.opentelemetry.api.OpenTelemetry;
import java.util.stream.Stream;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.core.Ordered;
import org.springframework.util.ClassUtils;

/** Starts the SDK once every bean is ready, which is before the app gets its first request. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
class StartAutoConfiguration {

  @Bean(autowireCandidate = false)
  static SmartInitializingSingleton vittasStart() {
    return () -> {
      if (Sdk.start()) {
        ProcessMetrics.start();
      }
    };
  }

  /** After everything of the app that could set up OpenTelemetry. */
  @Bean(autowireCandidate = false)
  static ApplicationListener<ApplicationReadyEvent> vittasOffer(
      ConfigurableListableBeanFactory beans) {
    return new Offer(beans);
  }

  private record Offer(ConfigurableListableBeanFactory beans)
      implements ApplicationListener<ApplicationReadyEvent>, Ordered {

    @Override
    public int getOrder() {
      return LOWEST_PRECEDENCE;
    }

    @Override
    public void onApplicationEvent(ApplicationReadyEvent ready) {
      Safely.run(() -> {
        if (!hasOwnTelemetry(beans)) {
          Sdk.offer();
        }
      });
    }
  }

  private static boolean hasOwnTelemetry(ConfigurableListableBeanFactory beans) {
    return Stream.of(beans.getBeanNamesForType(OpenTelemetry.class, true, false))
        .anyMatch(name -> isMeant(beans, name));
  }

  /**
   * Spring Boot 3 makes one that does nothing as soon as it finds the library, which this SDK
   * brings along. It only sends traces together with another library.
   */
  private static boolean isMeant(ConfigurableListableBeanFactory beans, String name) {
    String madeBy =
        beans.containsBeanDefinition(name)
            ? beans.getBeanDefinition(name).getFactoryBeanName()
            : null;
    return madeBy == null
        || !madeBy.startsWith("org.springframework.boot.")
        || ClassUtils.isPresent("io.micrometer.tracing.otel.bridge.OtelTracer", null);
  }
}
