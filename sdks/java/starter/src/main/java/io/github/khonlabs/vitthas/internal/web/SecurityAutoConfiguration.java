package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.spring.WhenMeasured;
import org.springframework.beans.factory.ListableBeanFactory;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.core.env.Environment;
import org.springframework.security.web.FilterChainProxy;

/** Measures who may do what, in an app with Spring Security. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
@ConditionalOnClass(FilterChainProxy.class)
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
class SecurityAutoConfiguration {

  @Bean(autowireCandidate = false)
  static SecuritySteps vitthasSecurity(ListableBeanFactory beans, Environment environment) {
    return new SecuritySteps(beans, new WebNames(environment::getProperty));
  }
}
