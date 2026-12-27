package io.github.khonlabs.vitthas.internal.spring;

import io.github.khonlabs.vitthas.internal.metrics.ProcessMetrics;
import io.github.khonlabs.vitthas.internal.send.Sdk;
import io.opentelemetry.api.OpenTelemetry;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.util.ClassUtils;

/** Starts the SDK once every bean is ready, which is before the app gets its first request. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
class StartAutoConfiguration {

  @Bean(autowireCandidate = false)
  static SmartInitializingSingleton vitthasStart(ConfigurableListableBeanFactory beans) {
    return () -> {
      if (Sdk.start(ownTelemetryOf(beans))) {
        ProcessMetrics.start();
      }
    };
  }

  /** What the app measures itself with, or nothing. */
  private static OpenTelemetry ownTelemetryOf(ConfigurableListableBeanFactory beans) {
    for (String name : beans.getBeanNamesForType(OpenTelemetry.class)) {
      if (isMeant(beans, name)) {
        return beans.getBean(name, OpenTelemetry.class);
      }
    }
    return null;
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
