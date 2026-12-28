package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Causes;
import io.opentelemetry.sdk.common.CompletableResultCode;
import java.lang.reflect.Method;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/** One kind of data on its way to the receiver. */
record Route(Signal signal, Connection connection) {

  /** Some proxies, such as Traefik, answer this while the service behind them restarts. */
  private static final int NOT_FOUND = 404;

  private static final int MAX_ATTEMPTS = 4;

  /** The error goes no further, because OpenTelemetry would print each one. */
  CompletableResultCode send(Supplier<CompletableResultCode> work) {
    CompletableResultCode done = new CompletableResultCode();
    attempt(1, work, done);
    return done;
  }

  private void attempt(
      int number, Supplier<CompletableResultCode> work, CompletableResultCode done) {
    CompletableResultCode sent = work.get();
    sent.whenComplete(() -> {
      if (sent.isSuccess()) {
        connection.worked(signal);
        done.succeed();
        return;
      }
      int status = statusOf(sent.getFailureThrowable());
      // OpenTelemetry tries again by itself after other answers that pass, such as 503
      if (status == NOT_FOUND && number < MAX_ATTEMPTS) {
        CompletableFuture.delayedExecutor(1, TimeUnit.SECONDS, Pipeline.THREADS)
            .execute(() -> attempt(number + 1, work, done));
        return;
      }
      connection.failed(signal, status);
      done.succeed();
    });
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
