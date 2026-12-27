package io.github.khonlabs.vitthas.internal.send;

import io.github.khonlabs.vitthas.internal.core.Causes;
import io.opentelemetry.sdk.common.CompletableResultCode;
import java.lang.reflect.Method;
import java.util.function.Supplier;

/** One kind of data on its way to the receiver. */
record Route(Signal signal, Connection connection) {

  /** The error goes no further, because OpenTelemetry would print each one. */
  CompletableResultCode send(Supplier<CompletableResultCode> work) {
    CompletableResultCode done = new CompletableResultCode();
    CompletableResultCode sent = work.get();
    sent.whenComplete(() -> {
      if (sent.isSuccess()) {
        connection.worked(signal);
      } else {
        connection.failed(signal, statusOf(sent.getFailureThrowable()));
      }
      done.succeed();
    });
    return done;
  }

  /**
   * The exception that has the answer is internal to OpenTelemetry, and a newer version gave its
   * method another name.
   */
  private static int statusOf(Throwable thrown) {
    for (Throwable cause : Causes.of(thrown)) {
      Object response = ask(cause, "getResponse");
      for (String name : new String[] {"getStatusCode", "statusCode"}) {
        if (ask(response, name) instanceof Integer status) {
          return status;
        }
      }
    }
    return 0;
  }

  private static Object ask(Object target, String name) {
    if (target == null) {
      return null;
    }
    try {
      Method method = target.getClass().getMethod(name);
      method.trySetAccessible();
      return method.invoke(target);
    } catch (ReflectiveOperationException unknown) {
      return null;
    }
  }
}
