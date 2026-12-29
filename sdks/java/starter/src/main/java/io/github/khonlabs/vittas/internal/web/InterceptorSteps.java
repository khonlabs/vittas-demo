package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.core.Layer;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.github.khonlabs.vittas.internal.spring.Fields;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;
import org.springframework.web.context.request.WebRequestInterceptor;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.servlet.AsyncHandlerInterceptor;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.ModelAndView;
import org.springframework.web.servlet.handler.AbstractHandlerMapping;
import org.springframework.web.servlet.handler.MappedInterceptor;
import org.springframework.web.servlet.handler.WebRequestHandlerInterceptorAdapter;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;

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
    // Spring also asks it who may call the app from another website
    if (interceptor instanceof CorsConfigurationSource) {
      return interceptor;
    }
    return interceptor instanceof MappedInterceptor mapped
        ? forSamePaths(mapped, measured(mapped.getInterceptor()))
        : measured(interceptor);
  }

  private HandlerInterceptor measured(HandlerInterceptor own) {
    return new Traced(
        own, names.describe(typeOf(own), "interceptor", Layer.MIDDLEWARE, "HandlerInterceptor"));
  }

  /** Spring decides once for each request whether the path fits, also when the app forwards it. */
  private static MappedInterceptor forSamePaths(
      MappedInterceptor mapped, HandlerInterceptor interceptor) {
    MappedInterceptor copy =
        new MappedInterceptor(
            mapped.getIncludePathPatterns(),
            mapped.getExcludePathPatterns(),
            interceptor,
            parserOf(mapped));
    copy.setPathMatcher(mapped.getPathMatcher());
    return copy;
  }

  /** It knows whether upper and lower case are the same. Nothing for the usual one. */
  private static PathPatternParser parserOf(MappedInterceptor mapped) {
    return Stream.of("includePatterns", "excludePatterns")
        .map(name -> Fields.read(mapped, name, Object[].class))
        .filter(Objects::nonNull)
        .flatMap(Stream::of)
        .map(pattern -> Fields.read(pattern, "pathPattern", PathPattern.class))
        .filter(Objects::nonNull)
        .map(pattern -> Fields.read(pattern, "parser", PathPatternParser.class))
        .findFirst()
        .orElse(null);
  }

  /** Spring puts an adapter around interceptors of its older kind, such as those of JPA. */
  private static Class<?> typeOf(HandlerInterceptor interceptor) {
    WebRequestInterceptor adapted =
        interceptor instanceof WebRequestHandlerInterceptorAdapter
            ? Fields.read(interceptor, "requestInterceptor", WebRequestInterceptor.class)
            : null;
    return adapted == null ? interceptor.getClass() : adapted.getClass();
  }

  private record Traced(HandlerInterceptor own, StepOptions options, StepOptions afterwards)
      implements AsyncHandlerInterceptor {

    Traced(HandlerInterceptor own, StepOptions options) {
      this(own, options, options.afterwards());
    }

    @Override
    public boolean preHandle(
        HttpServletRequest request, HttpServletResponse response, Object handler) throws Exception {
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
      measure(request, () -> own.postHandle(request, response, handler, view));
    }

    @Override
    public void afterCompletion(
        HttpServletRequest request, HttpServletResponse response, Object handler, Exception thrown)
        throws Exception {
      measure(request, () -> own.afterCompletion(request, response, handler, thrown));
    }

    @Override
    public void afterConcurrentHandlingStarted(
        HttpServletRequest request, HttpServletResponse response, Object handler) throws Exception {
      if (own instanceof AsyncHandlerInterceptor async) {
        async.afterConcurrentHandlingStarted(request, response, handler);
      }
    }

    private void measure(HttpServletRequest request, Callback work) throws Exception {
      Exchange exchange = Exchange.of(request);
      if (exchange == null) {
        work.run();
        return;
      }
      Step step = exchange.begin(afterwards);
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
      controllers.found(request, handler);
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
      controllers.ends(request, handler, null);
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
