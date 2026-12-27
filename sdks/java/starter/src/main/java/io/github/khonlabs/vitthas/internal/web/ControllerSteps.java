package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Names;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.github.khonlabs.vitthas.internal.spring.Classes;
import io.opentelemetry.context.Scope;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.context.request.async.CallableProcessingInterceptor;
import org.springframework.web.context.request.async.WebAsyncManager;
import org.springframework.web.context.request.async.WebAsyncUtils;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.method.annotation.HandlerMethodValidationException;
import org.springframework.web.servlet.ModelAndView;
import org.springframework.web.servlet.function.HandlerFunction;

/**
 * Measures the controller. Spring has no single place around it, but it says when each thing before
 * and after it happens.
 */
final class ControllerSteps {

  private static final StepOptions RENDER =
      StepOptions.of("render view", Layer.REQUEST, "ViewResolver").lazy();
  private static final StepOptions VALIDATE =
      StepOptions.of("validate arguments", Layer.PIPE, "@Valid").lazy();

  private static final String RENDERING = ControllerSteps.class.getName() + ".rendering";

  private final Map<Object, StepOptions> descriptions = new ConcurrentHashMap<>();

  private static void with(HttpServletRequest request, Consumer<Exchange> work) {
    Exchange exchange = Exchange.of(request);
    if (exchange != null) {
      Safely.run(() -> work.accept(exchange));
    }
  }

  /** Spring found out who answers the request. */
  void found(HttpServletRequest request) {
    with(
        request,
        exchange -> {
          // The page for an error has a route as well
          if (!exchange.hasRoute() && request.getDispatcherType() != DispatcherType.ERROR) {
            exchange.route(Routes.of(request));
          }
          WebAsyncUtils.getAsyncManager(request)
              .registerCallableInterceptor(this, new ThreadOfCallable(exchange));
        });
  }

  void begins(HttpServletRequest request, Object handler) {
    with(
        request,
        exchange -> {
          WebAsyncManager async = WebAsyncUtils.getAsyncManager(request);
          if (!async.hasConcurrentResult()) {
            // What Spring Boot itself makes of functions, such as the one that serves GraphQL
            if (!(handler instanceof HandlerFunction && Classes.isFramework(handler.getClass()))) {
              exchange.beginHandler(describe(handler));
            }
          } else if (!(async.getConcurrentResult() instanceof Throwable)) {
            // The controller has worked on another thread since, and is done now
            exchange.endHandler(null);
          }
        });
  }

  void ends(HttpServletRequest request, Throwable thrown) {
    with(request, exchange -> end(exchange, request, thrown));
  }

  private void end(Exchange exchange, HttpServletRequest request, Throwable thrown) {
    if (thrown != null) {
      exchange.threw(thrown);
    }
    if (!exchange.hasHandler()) {
      return;
    }
    // Spring checks the arguments after it has read all of them, and never called the controller
    if (isAboutArguments(thrown) && exchange.pauseHandler()) {
      Step step = exchange.begin(VALIDATE);
      step.describe(Names.INVALID, InvalidFields.in(thrown, ""));
      exchange.end(step, thrown);
      return;
    }
    exchange.endHandler(thrown);
  }

  private static boolean isAboutArguments(Throwable thrown) {
    return thrown instanceof HandlerMethodValidationException
        || thrown != null && thrown.getClass().getName().equals(InvalidFields.CONSTRAINT_VIOLATION);
  }

  void renders(HttpServletRequest request, ModelAndView view) {
    if (view != null && view.hasView()) {
      with(
          request,
          exchange -> {
            String name = view.getViewName() == null ? "view" : "view " + view.getViewName();
            request.setAttribute(RENDERING, exchange.begin(RENDER.named("render " + name)));
          });
    }
  }

  void completes(HttpServletRequest request, Throwable thrown) {
    with(
        request,
        exchange -> {
          if (request.getAttribute(RENDERING) instanceof Step rendering) {
            request.removeAttribute(RENDERING);
            exchange.end(rendering, thrown);
          }
          exchange.endHandler(null);
        });
  }

  private StepOptions describe(Object handler) {
    Object key = handler instanceof HandlerMethod method ? method.getMethod() : handler.getClass();
    return descriptions.computeIfAbsent(key, unknown -> make(handler));
  }

  private static StepOptions make(Object handler) {
    Class<?> type = handler.getClass();
    String name = Classes.nameOf(type);
    String nativeName = "HttpRequestHandler";
    if (handler instanceof HandlerMethod method) {
      type = method.getBeanType();
      name = Classes.nameOf(type, method.getMethod());
      nativeName = "@RestController method";
    } else if (handler instanceof HandlerFunction) {
      nativeName = "HandlerFunction";
    }
    StepOptions options = StepOptions.of(name, Layer.HANDLER, nativeName);
    // Files, and the page for an error
    return Classes.isFramework(type) ? options.lazy() : Classes.inPackage(options, type);
  }

  /** A controller can give back work for another thread. */
  private record ThreadOfCallable(Exchange exchange, ThreadLocal<Scope> scope)
      implements CallableProcessingInterceptor {

    ThreadOfCallable(Exchange exchange) {
      this(exchange, new ThreadLocal<>());
    }

    @Override
    public <T> void preProcess(NativeWebRequest request, Callable<T> task) {
      scope.set(exchange.activateHandler());
    }

    @Override
    public <T> void postProcess(NativeWebRequest request, Callable<T> task, Object result) {
      scope.get().close();
      scope.remove();
    }
  }
}
