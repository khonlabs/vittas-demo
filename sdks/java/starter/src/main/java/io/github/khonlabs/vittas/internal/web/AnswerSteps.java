package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.core.Layer;
import io.github.khonlabs.vittas.internal.core.Step;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.github.khonlabs.vittas.internal.spring.Fields;
import jakarta.servlet.http.HttpServletRequest;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletionStage;
import org.springframework.core.MethodParameter;
import org.springframework.core.ReactiveAdapterRegistry;
import org.springframework.http.ResponseEntity;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.context.request.async.DeferredResult;
import org.springframework.web.context.request.async.WebAsyncTask;
import org.springframework.web.context.request.async.WebAsyncUtils;
import org.springframework.web.method.support.HandlerMethodReturnValueHandlerComposite;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;
import org.springframework.web.servlet.mvc.method.annotation.ResponseBodyEmitter;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

/**
 * Measures how what a controller returns becomes the answer, such as an object that becomes JSON.
 * It takes the place of the object that Spring keeps its handlers in, and the app still finds every
 * handler as it was.
 */
final class AnswerSteps extends HandlerMethodReturnValueHandlerComposite {

  private static final StepOptions WRITE =
      StepOptions.of("write response", Layer.REQUEST, "HttpMessageConverter").lazy();

  private static final String FIELD = "returnValueHandlers";

  private AnswerSteps(HandlerMethodReturnValueHandlerComposite present) {
    addHandlers(present.getHandlers());
  }

  static void trace(RequestMappingHandlerAdapter adapter) {
    var present = Fields.read(adapter, FIELD, HandlerMethodReturnValueHandlerComposite.class);
    if (present != null) {
      Fields.write(adapter, FIELD, new AnswerSteps(present));
    }
  }

  @Override
  public void handleReturnValue(
      Object value, MethodParameter type, ModelAndViewContainer container, NativeWebRequest request)
      throws Exception {
    Exchange exchange = Exchange.of(request);
    if (exchange == null) {
      super.handleReturnValue(value, type, container, request);
      return;
    }
    if (isAsync(value)) {
      super.handleReturnValue(value, type, container, request);
      if (!goesOn(request)) {
        exchange.endHandler(null);
      }
      return;
    }
    exchange.endHandler(null);
    Step step = exchange.begin(WRITE);
    try {
      super.handleReturnValue(value, type, container, request);
      exchange.end(step, null);
    } catch (Throwable thrown) {
      exchange.end(step, thrown);
      throw thrown;
    }
  }

  /** Whether the controller can go on working on another thread. */
  private static boolean isAsync(Object value) {
    if (value instanceof ResponseEntity<?> answer) {
      return isAsync(answer.getBody());
    }
    return value instanceof Callable
        || value instanceof WebAsyncTask
        || value instanceof DeferredResult
        || value instanceof CompletionStage
        || value instanceof StreamingResponseBody
        || value instanceof ResponseBodyEmitter
        || value != null
            && ReactiveAdapterRegistry.getSharedInstance().getAdapter(value.getClass()) != null;
  }

  private static boolean goesOn(NativeWebRequest request) {
    HttpServletRequest known = request.getNativeRequest(HttpServletRequest.class);
    return WebAsyncUtils.getAsyncManager(known).isConcurrentHandlingStarted();
  }
}
