package io.github.khonlabs.vitthas.internal.web;

import jakarta.servlet.ServletContext;
import org.springframework.boot.web.servlet.ServletContextInitializer;
import org.springframework.core.Ordered;

/** Puts the filter for an app that uses OpenTelemetry by itself behind the ones that do so. */
record LateRequests(Routes routes) implements ServletContextInitializer, Ordered {

  /** Spring Boot has its filter one after the first, and the agent and starter are the first. */
  @Override
  public int getOrder() {
    return HIGHEST_PRECEDENCE + 2;
  }

  @Override
  public void onStartup(ServletContext context) {
    FilterSteps.add(context, "vitthas-late", new RequestFilter(routes, true));
  }
}
