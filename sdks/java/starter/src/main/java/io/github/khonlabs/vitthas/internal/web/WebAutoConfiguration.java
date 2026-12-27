package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.spring.WhenMeasured;
import jakarta.servlet.DispatcherType;
import java.util.EnumSet;
import org.springframework.beans.factory.ListableBeanFactory;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.core.Ordered;
import org.springframework.core.env.Environment;
import org.springframework.web.servlet.DispatcherServlet;

/** Measures requests to an app with Spring MVC. */
@AutoConfiguration
@Conditional(WhenMeasured.class)
@ConditionalOnClass(DispatcherServlet.class)
@ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
class WebAutoConfiguration {

  private final Routes routes = new Routes();
  private final ControllerSteps controllers = new ControllerSteps();
  private final ErrorSteps errors = new ErrorSteps(controllers);

  /** The server asks for it before it starts, and most beans do not exist yet. */
  @Bean(autowireCandidate = false)
  FilterSteps vitthasFilters(Environment environment) {
    return new FilterSteps(new WebNames(environment::getProperty), routes);
  }

  /**
   * For an app that uses OpenTelemetry by itself, behind the filter that does so. Spring Boot and
   * the starter of OpenTelemetry both have theirs one after the first.
   */
  @Bean(autowireCandidate = false)
  FilterRegistrationBean<RequestFilter> vitthasLateRequests() {
    FilterRegistrationBean<RequestFilter> filter =
        new FilterRegistrationBean<>(new RequestFilter(routes, true));
    filter.setOrder(Ordered.HIGHEST_PRECEDENCE + 2);
    filter.setDispatcherTypes(EnumSet.allOf(DispatcherType.class));
    return filter;
  }

  /** Not something to inject, so an app that asks for a resolver still finds only its own. */
  @Bean(autowireCandidate = false)
  ErrorSteps vitthasErrors() {
    return errors;
  }

  @Bean(autowireCandidate = false)
  WebSteps vitthasWebSteps(ListableBeanFactory beans, Environment environment) {
    return new WebSteps(beans, new WebNames(environment::getProperty), routes, controllers, errors);
  }
}
