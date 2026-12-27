package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.github.khonlabs.vitthas.internal.spring.Fields;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import org.springframework.web.context.request.WebRequestInterceptor;
import org.springframework.web.servlet.AsyncHandlerInterceptor;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.ModelAndView;
import org.springframework.web.servlet.handler.AbstractHandlerMapping;
import org.springframework.web.servlet.handler.MappedInterceptor;
import org.springframework.web.servlet.handler.WebRequestHandlerInterceptorAdapter;

/** Measures the interceptors of the app, and puts two of our own around them. */
final class InterceptorSteps {

  private final WebNames names;
  private final ControllerSteps controllers;

  InterceptorSteps(WebNames names, ControllerSteps controllers) {
    this.names = names;
    this.controllers = controllers;
  }

  void trace(AbstractHandlerMapping mapping) {
    @SuppressWarnings("unchecked") // The type of the field
    List<HandlerInterceptor> interceptors = Fields.read(mapping, "adaptedInterceptors", List.class);
    if (interceptors == null || interceptors.stream().anyMatch(Outermost.class::isInstance)) {
      return;
    }
    interceptors.replaceAll(this::trace);
    interceptors.add(0, new Outermost());
    interceptors.add(new Innermost());
  }

  private HandlerInterceptor trace(HandlerInterceptor interceptor) {
    HandlerInterceptor own =
        interceptor instanceof MappedInterceptor mapped ? mapped.getInterceptor() : interceptor;
    StepOptions options =
        names.describe(typeOf(own), "interceptor", Layer.MIDDLEWARE, "HandlerInterceptor");
    return new Traced(own, interceptor, options);
  }

  /** Spring puts an adapter around interceptors of its older kind, such as those of JPA. */
  private static Class<?> typeOf(HandlerInterceptor interceptor) {
    WebRequestInterceptor adapted =
        interceptor instanceof WebRequestHandlerInterceptorAdapter
            ? Fields.read(interceptor, "requestInterceptor", WebRequestInterceptor.class)
            : null;
    return adapted == null ? interceptor.getClass() : adapted.getClass();
  }

  /**
   * @param mapped the same interceptor, or one that says which paths it is for
   */
  private record Traced(HandlerInterceptor own, HandlerInterceptor mapped, StepOptions options)
      implements AsyncHandlerInterceptor {

    private boolean isFor(HttpServletRequest request) {
      return !(mapped instanceof MappedInterceptor paths) || paths.matches(request);
    }

    private StepOptions afterwards() {
      return options.named(options.name() + " after next()").lazy();
    }

    @Override
    public boolean preHandle(
        HttpServletRequest request, HttpServletResponse response, Object handler) throws Exception {
      if (!isFor(request)) {
        return true;
      }
      Exchange exchange = Exchange.of(request);
      if (exchange == null) {
        return own.preHandle(request, response, handler);
      }
      Step step = exchange.begin(options);
      try {
        boolean goesOn = own.preHandle(request, response, handler);
        if (!goesOn) {
          // Who answered the request is worth knowing, however fast it was
          step.keep();
        }
        exchange.end(step, null);
        return goesOn;
      } catch (Throwable thrown) {
        exchange.end(step, thrown);
        throw thrown;
      }
    }

    @Override
    public void postHandle(
        HttpServletRequest request, HttpServletResponse response, Object handler, ModelAndView view)
        throws Exception {
      if (isFor(request)) {
        measure(request, () -> own.postHandle(request, response, handler, view));
      }
    }

    @Override
    public void afterCompletion(
        HttpServletRequest request, HttpServletResponse response, Object handler, Exception thrown)
        throws Exception {
      if (isFor(request)) {
        measure(request, () -> own.afterCompletion(request, response, handler, thrown));
      }
    }

    @Override
    public void afterConcurrentHandlingStarted(
        HttpServletRequest request, HttpServletResponse response, Object handler) throws Exception {
      if (own instanceof AsyncHandlerInterceptor async && isFor(request)) {
        async.afterConcurrentHandlingStarted(request, response, handler);
      }
    }

    private void measure(HttpServletRequest request, Callback work) throws Exception {
      Exchange exchange = Exchange.of(request);
      if (exchange == null) {
        work.run();
        return;
      }
      Step step = exchange.begin(afterwards());
      try {
        work.run();
        exchange.end(step, null);
      } catch (Throwable thrown) {
        exchange.end(step, thrown);
        throw thrown;
      }
    }
  }

  @FunctionalInterface
  private interface Callback {
    void run() throws Exception;
  }

  /** Runs before the interceptors of the app, and after them on the way back. */
  private final class Outermost implements HandlerInterceptor {

    @Override
    public boolean preHandle(
        HttpServletRequest request, HttpServletResponse response, Object handler) {
      controllers.found(request);
      return true;
    }

    @Override
    public void postHandle(
        HttpServletRequest request,
        HttpServletResponse response,
        Object handler,
        ModelAndView view) {
      controllers.renders(request, view);
    }
  }

  /** Runs right before the controller, and right after it on the way back. */
  private final class Innermost implements HandlerInterceptor {

    @Override
    public boolean preHandle(
        HttpServletRequest request, HttpServletResponse response, Object handler) {
      controllers.begins(request, handler);
      return true;
    }

    @Override
    public void postHandle(
        HttpServletRequest request,
        HttpServletResponse response,
        Object handler,
        ModelAndView view) {
      controllers.ends(request, null);
    }

    @Override
    public void afterCompletion(
        HttpServletRequest request,
        HttpServletResponse response,
        Object handler,
        Exception thrown) {
      controllers.completes(request, thrown);
    }
  }
}
