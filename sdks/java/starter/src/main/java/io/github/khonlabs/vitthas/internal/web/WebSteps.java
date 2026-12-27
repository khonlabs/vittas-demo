package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Safely;
import java.util.function.Consumer;
import org.springframework.beans.factory.ListableBeanFactory;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.web.servlet.handler.AbstractHandlerMapping;
import org.springframework.web.servlet.handler.HandlerExceptionResolverComposite;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/**
 * Finds the parts of Spring MVC that a request passes through.
 *
 * <p>It waits until every bean is ready, because an app can change these parts too while it starts,
 * and has to find them the way Spring made them.
 */
final class WebSteps implements SmartInitializingSingleton {

  private final ListableBeanFactory beans;
  private final WebNames names;
  private final Routes routes;
  private final ControllerSteps controllers;
  private final ErrorSteps errors;

  WebSteps(
      ListableBeanFactory beans,
      WebNames names,
      Routes routes,
      ControllerSteps controllers,
      ErrorSteps errors) {
    this.beans = beans;
    this.names = names;
    this.routes = routes;
    this.controllers = controllers;
    this.errors = errors;
  }

  @Override
  public void afterSingletonsInstantiated() {
    InterceptorSteps interceptors = new InterceptorSteps(names, controllers);
    each(AbstractHandlerMapping.class, interceptors::trace);
    each(RequestMappingHandlerMapping.class, routes::add);
    each(RequestMappingHandlerAdapter.class, ArgumentSteps::trace);
    each(RequestMappingHandlerAdapter.class, AnswerSteps::trace);
    each(HandlerExceptionResolverComposite.class, errors::trace);
  }

  private <T> void each(Class<T> type, Consumer<T> work) {
    Safely.run(() ->
        beans.getBeansOfType(type).values().forEach(bean -> Safely.run(() -> work.accept(bean))));
  }
}
