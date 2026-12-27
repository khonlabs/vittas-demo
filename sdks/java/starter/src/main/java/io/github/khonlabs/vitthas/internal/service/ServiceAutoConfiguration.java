package io.github.khonlabs.vitthas.internal.service;

import io.github.khonlabs.vitthas.internal.spring.WhenMeasured;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Role;

/**
 * Measures the app's own beans. Not in an app that wants to replace beans by their interfaces only,
 * because it could no longer inject them by their class.
 */
@AutoConfiguration
@Conditional(WhenMeasured.class)
@ConditionalOnProperty(
    name = {"spring.aop.proxy-target-class", "vitthas.services.enabled"},
    havingValue = "true",
    matchIfMissing = true)
class ServiceAutoConfiguration {

  /** Spring only looks for advisors with this role in an app without aspects. */
  @Bean(autowireCandidate = false)
  @Role(BeanDefinition.ROLE_INFRASTRUCTURE)
  static ServiceSteps vitthasServices(BeanFactory beans) {
    return new ServiceSteps(new AppBeans(beans));
  }
}
