package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Names;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.github.khonlabs.vitthas.internal.spring.Classes;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import java.util.Objects;
import org.springframework.core.MethodParameter;
import org.springframework.core.Ordered;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.HandlerMethodReturnValueHandler;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.servlet.HandlerExceptionResolver;
import org.springframework.web.servlet.ModelAndView;
import org.springframework.web.servlet.handler.HandlerExceptionResolverComposite;
import org.springframework.web.servlet.mvc.method.annotation.ExceptionHandlerExceptionResolver;

/**
 * Hears about every exception of a controller before the app makes an answer of it, and measures
 * who does that. It never answers by itself.
 */
final class ErrorSteps implements HandlerExceptionResolver, Ordered {

  /** Which method of the app made the answer. Spring only tells when that method returns. */
  private static final String ANSWERED_BY = ErrorSteps.class.getName() + ".answeredBy";

  private final ControllerSteps controllers;

  ErrorSteps(ControllerSteps controllers) {
    this.controllers = controllers;
  }

  @Override
  public int getOrder() {
    return HIGHEST_PRECEDENCE;
  }

  @Override
  public ModelAndView resolveException(
      HttpServletRequest request, HttpServletResponse response, Object handler, Exception thrown) {
    controllers.ends(request, thrown);
    return null;
  }

  void trace(HandlerExceptionResolverComposite resolvers) {
    List<HandlerExceptionResolver> known = resolvers.getExceptionResolvers();
    known.forEach(resolver -> {
      if (resolver instanceof ExceptionHandlerExceptionResolver methods
          && methods.getReturnValueHandlers() != null) {
        methods.setReturnValueHandlers(
            methods.getReturnValueHandlers().getHandlers().stream()
                .<HandlerMethodReturnValueHandler>map(Attentive::new)
                .toList());
      }
    });
    resolvers.setExceptionResolvers(
        known.stream().<HandlerExceptionResolver>map(Traced::new).toList());
  }

  private record Traced(HandlerExceptionResolver resolver, StepOptions options)
      implements HandlerExceptionResolver {

    Traced(HandlerExceptionResolver resolver) {
      this(
          resolver,
          StepOptions.of(
                  Classes.nameOf(resolver.getClass()), Layer.MIDDLEWARE, "@ExceptionHandler method")
              .lazy());
    }

    @Override
    public ModelAndView resolveException(
        HttpServletRequest request,
        HttpServletResponse response,
        Object handler,
        Exception thrown) {
      Exchange exchange = Exchange.of(request);
      if (exchange == null) {
        return resolver.resolveException(request, response, handler, thrown);
      }
      Step step = exchange.begin(options);
      ModelAndView answer = resolver.resolveException(request, response, handler, thrown);
      Safely.run(() -> {
        if (answer != null) {
          describe(step, request);
        }
        exchange.end(step, null);
      });
      return answer;
    }

    private void describe(Step step, HttpServletRequest request) {
      Class<?> type = resolver.getClass();
      if (request.getAttribute(ANSWERED_BY) instanceof MethodParameter answer) {
        request.removeAttribute(ANSWERED_BY);
        type = answer.getContainingClass();
        step.rename(Classes.nameOf(type, Objects.requireNonNull(answer.getMethod())));
      }
      // What Spring itself answers is the same for every app
      if (!Classes.isFramework(type)) {
        step.describe(Names.MODULE, type.getPackageName());
        step.keep();
      }
    }
  }

  /** Learns the name of the method that made the answer. */
  private record Attentive(HandlerMethodReturnValueHandler handler)
      implements HandlerMethodReturnValueHandler {

    @Override
    public boolean supportsReturnType(MethodParameter type) {
      return handler.supportsReturnType(type);
    }

    @Override
    public void handleReturnValue(
        Object value,
        MethodParameter type,
        ModelAndViewContainer container,
        NativeWebRequest request)
        throws Exception {
      HttpServletRequest known = request.getNativeRequest(HttpServletRequest.class);
      if (known != null) {
        known.setAttribute(ANSWERED_BY, type);
      }
      handler.handleReturnValue(value, type, container, request);
    }
  }
}
