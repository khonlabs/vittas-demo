package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.core.Failure;
import io.github.khonlabs.vittas.internal.spring.AfterStartup;
import org.springframework.web.servlet.handler.AbstractHandlerMapping;
import org.springframework.web.servlet.handler.HandlerExceptionResolverComposite;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;

/** What measures the parts of Spring MVC that a request passes through. */
final class WebSteps {

  private final WebNames names;
  private final Routes routes = new Routes();
  private final ControllerSteps controllers = new ControllerSteps();
  private final ErrorSteps errors = new ErrorSteps(controllers);

  WebSteps(WebNames names) {
    this.names = names;
    Failure.describeInput(InvalidFields::messageOf);
  }

  FilterSteps filters() {
    return new FilterSteps(names, routes);
  }

  ErrorSteps errors() {
    return errors;
  }

  AfterStartup changes() {
    InterceptorSteps interceptors = new InterceptorSteps(names, controllers);
    return new AfterStartup()
        .change(AbstractHandlerMapping.class, interceptors::trace)
        .change(RequestMappingHandlerMapping.class, routes::add)
        .change(RequestMappingHandlerAdapter.class, ArgumentSteps::trace)
        .change(RequestMappingHandlerAdapter.class, AnswerSteps::trace)
        .change(HandlerExceptionResolverComposite.class, errors::trace);
  }
}
