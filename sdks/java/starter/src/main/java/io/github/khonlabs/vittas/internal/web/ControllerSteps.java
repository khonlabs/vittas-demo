package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.core.Layer;
import io.github.khonlabs.vittas.internal.core.Names;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.github.khonlabs.vittas.internal.spring.Classes;
import io.opentelemetry.context.Scope;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.http.HttpServletRequest;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import java.util.stream.Stream;
import org.springframework.core.MethodClassKey;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.context.request.async.CallableProcessingInterceptor;
import org.springframework.web.context.request.async.WebAsyncManager;
import org.springframework.web.context.request.async.WebAsyncUtils;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.method.annotation.HandlerMethodValidationException;
import org.springframework.web.servlet.ModelAndView;
import org.springframework.web.servlet.function.HandlerFunction;
import org.springframework.web.servlet.resource.ResourceHttpRequestHandler;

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
  void found(HttpServletRequest request, Object handler) {
    with(
        request,
        exchange -> {
          // The page for an error has a route as well
          if (!exchange.hasRoute() && request.getDispatcherType() != DispatcherType.ERROR) {
            exchange.route(Routes.of(request), handler instanceof ResourceHttpRequestHandler);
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
            if (!isServedBySpring(handler)) {
              exchange.beginHandler(describe(handler));
            }
          } else if (!(async.getConcurrentResult() instanceof Throwable)) {
            // The controller has worked on another thread since, and is done now
            exchange.endHandler(null);
          }
        });
  }

  /** What Spring itself makes of functions, such as the one that serves GraphQL. */
  private static boolean isServedBySpring(Object handler) {
    return handler instanceof HandlerFunction
        && Classes.isFramework(handler.getClass())
        && !isInFilter(handler);
  }

  /** With {@code filter} or {@code onError}, a route has a function of Spring around its own. */
  private static boolean isInFilter(Object handler) {
    return handler.getClass().getPackageName().equals(HandlerFunction.class.getPackageName());
  }

  /**
   * @param handler the controller, or nothing when Spring found none
   */
  void ends(HttpServletRequest request, Object handler, Throwable thrown) {
    with(request, exchange -> end(exchange, handler, thrown));
  }

  private static void end(Exchange exchange, Object handler, Throwable thrown) {
    if (thrown != null) {
      exchange.threw(thrown);
    }
    if (!exchange.hasHandler()) {
      return;
    }
    // Spring checks the arguments after it has read all of them, and never called the controller
    if (isAboutArguments(thrown, handler) && exchange.pauseHandler()) {
      Step step = exchange.begin(VALIDATE);
      step.describe(Names.INVALID, InvalidFields.in(thrown, ""));
      exchange.end(step, thrown);
      return;
    }
    exchange.endHandler(thrown);
  }

  /** A service can check its own arguments too, and the controller has called it then. */
  private static boolean isAboutArguments(Throwable thrown, Object handler) {
    return thrown instanceof HandlerMethodValidationException
        || handler instanceof HandlerMethod method
            && InvalidFields.isAbout(method.getBeanType(), thrown);
  }

  void renders(HttpServletRequest request, ModelAndView view) {
    if (view != null && view.hasView()) {
      with(
          request,
          exchange ->
              request.setAttribute(
                  RENDERING, exchange.begin(RENDER.named("render " + nameOf(view)))));
    }
  }

  private static String nameOf(ModelAndView view) {
    String name = view.getViewName();
    if (name == null) {
      return "view";
    }
    // The address behind it can have the ID of a user in it
    return Stream.of("redirect", "forward")
        .filter(where -> name.startsWith(where + ":"))
        .findFirst()
        .orElse("view " + name);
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
    // Several controllers can have a method from the same base class
    Object key =
        handler instanceof HandlerMethod method
            ? new MethodClassKey(method.getMethod(), method.getBeanType())
            : handler.getClass();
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
      name = isInFilter(handler) ? nativeName : name;
    }
    StepOptions options = StepOptions.of(name, Layer.HANDLER, nativeName);
    // Files, and the page for an error
    return Classes.isFramework(type) ? options.lazy() : Classes.inPackage(options, type);
  }

  /** A controller can give back work for another thread. */
  private static final class ThreadOfCallable implements CallableProcessingInterceptor {

    private final Exchange exchange;

    /** Spring opens and closes it on the same thread, and does one such work at a time. */
    private Scope scope = Scope.noop();

    ThreadOfCallable(Exchange exchange) {
      this.exchange = exchange;
    }

    @Override
    public <T> void preProcess(NativeWebRequest request, Callable<T> task) {
      Safely.run(() -> scope = exchange.activateHandler());
    }

    @Override
    public <T> void postProcess(NativeWebRequest request, Callable<T> task, Object result) {
      Safely.run(scope::close);
    }
  }
}
