package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.spring.AfterStartup;
import io.github.khonlabs.vittas.internal.spring.WhenMeasured;
import jakarta.servlet.Filter;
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
  static AfterStartup vittasSecurity(Environment environment) {
    SecuritySteps steps = new SecuritySteps(new WebNames(environment::getProperty));
    return new AfterStartup().change(Filter.class, steps::trace);
  }
}
