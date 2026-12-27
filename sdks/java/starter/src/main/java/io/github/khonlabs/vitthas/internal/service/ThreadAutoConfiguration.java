package io.github.khonlabs.vitthas.internal.service;

import io.github.khonlabs.vitthas.internal.spring.WhenMeasured;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;

/** Lets work on other threads continue the request or job that started it. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
class ThreadAutoConfiguration {

  @Bean(autowireCandidate = false)
  static ThreadSteps vitthasThreads(ConfigurableListableBeanFactory beans) {
    return new ThreadSteps(beans);
  }
}
