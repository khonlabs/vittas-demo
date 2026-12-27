package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import java.util.Set;
import org.springframework.core.MethodParameter;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.context.request.async.WebAsyncUtils;
import org.springframework.web.method.support.AsyncHandlerMethodReturnValueHandler;
import org.springframework.web.method.support.HandlerMethodReturnValueHandler;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;

/**
 * Measures how what a controller returns becomes the answer, such as an object that becomes JSON.
 */
final class AnswerSteps {

  private static final StepOptions WRITE =
      StepOptions.of("write response", Layer.REQUEST, "HttpMessageConverter").lazy();

  /** They let the controller go on working on another thread. */
  private static final Set<String> ASYNC =
      Set.of(
          "AsyncTaskMethodReturnValueHandler",
          "CallableMethodReturnValueHandler",
          "DeferredResultMethodReturnValueHandler",
          "ResponseBodyEmitterReturnValueHandler",
          "StreamingResponseBodyReturnValueHandler");

  private AnswerSteps() {}

  static void trace(RequestMappingHandlerAdapter adapter) {
    List<HandlerMethodReturnValueHandler> handlers = adapter.getReturnValueHandlers();
    if (handlers != null) {
      adapter.setReturnValueHandlers(handlers.stream().map(AnswerSteps::trace).toList());
    }
  }

  private static HandlerMethodReturnValueHandler trace(HandlerMethodReturnValueHandler handler) {
    if (handler instanceof Traced) {
      return handler;
    }
    return handler instanceof AsyncHandlerMethodReturnValueHandler async
        ? new TracedAsync(async)
        : new Traced(handler);
  }

  private static class Traced implements HandlerMethodReturnValueHandler {

    private final HandlerMethodReturnValueHandler handler;
    private final boolean isAsync;

    Traced(HandlerMethodReturnValueHandler handler) {
      this.handler = handler;
      this.isAsync = ASYNC.contains(handler.getClass().getSimpleName());
    }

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
      Exchange exchange = Exchange.of(request);
      if (exchange == null) {
        handler.handleReturnValue(value, type, container, request);
        return;
      }
      if (isAsync) {
        handler.handleReturnValue(value, type, container, request);
        if (!goesOn(request)) {
          exchange.endHandler(null);
        }
        return;
      }
      exchange.endHandler(null);
      Step step = exchange.begin(WRITE);
      try {
        handler.handleReturnValue(value, type, container, request);
        exchange.end(step, null);
      } catch (Throwable thrown) {
        exchange.end(step, thrown);
        throw thrown;
      }
    }

    private static boolean goesOn(NativeWebRequest request) {
      HttpServletRequest known = request.getNativeRequest(HttpServletRequest.class);
      return WebAsyncUtils.getAsyncManager(known).isConcurrentHandlingStarted();
    }
  }

  private static final class TracedAsync extends Traced
      implements AsyncHandlerMethodReturnValueHandler {

    private final AsyncHandlerMethodReturnValueHandler handler;

    TracedAsync(AsyncHandlerMethodReturnValueHandler handler) {
      super(handler);
      this.handler = handler;
    }

    @Override
    public boolean isAsyncReturnValue(Object value, MethodParameter type) {
      return handler.isAsyncReturnValue(value, type);
    }
  }
}
