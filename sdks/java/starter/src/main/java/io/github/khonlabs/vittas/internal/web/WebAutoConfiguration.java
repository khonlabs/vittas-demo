package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.spring.AfterStartup;
import io.github.khonlabs.vittas.internal.spring.WhenMeasured;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Role;
import org.springframework.core.env.Environment;
import org.springframework.web.servlet.DispatcherServlet;

/** Measures requests to an app with Spring MVC. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
@ConditionalOnClass(DispatcherServlet.class)
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
class WebAutoConfiguration {

  /** With this role, because Spring warns about other beans that are needed so early. */
  @Bean
  @Role(BeanDefinition.ROLE_INFRASTRUCTURE)
  static WebSteps vittasWebSteps(Environment environment) {
    return new WebSteps(new WebNames(environment::getProperty));
  }

  /** The server asks for it before it starts, and most beans do not exist yet. */
  @Bean(autowireCandidate = false)
  static FilterSteps vittasFilters(WebSteps steps) {
    return steps.filters();
  }

  /** Not something to inject, so an app that asks for a resolver still finds only its own. */
  @Bean(autowireCandidate = false)
  static ErrorSteps vittasErrors(WebSteps steps) {
    return steps.errors();
  }

  @Bean(autowireCandidate = false)
  static AfterStartup vittasWebChanges(WebSteps steps) {
    return steps.changes();
  }
}
