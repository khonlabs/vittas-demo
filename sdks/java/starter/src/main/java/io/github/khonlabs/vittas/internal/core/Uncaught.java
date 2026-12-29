package io.github.khonlabs.vittas.internal.core;

import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import java.lang.ref.WeakReference;

/** Exceptions that no code caught. */
public final class Uncaught {

  /** An app that cannot start says so, and then ends its thread with the same exception. */
  private static WeakReference<Throwable> last = new WeakReference<>(null);

  private Uncaught() {}

  /**
   * Ends the thread as Java does without the SDK, after the exception was recorded.
   *
   * <p>A handler that the app sets later takes the place of this one.
   */
  public static void watch() {
    Thread.UncaughtExceptionHandler previous = Thread.getDefaultUncaughtExceptionHandler();
    Thread.setDefaultUncaughtExceptionHandler((thread, thrown) -> {
      record("App process", thrown);
      if (previous != null) {
        previous.uncaughtException(thread, thrown);
      } else {
        // What Java prints when there is no handler
        System.err.print("Exception in thread \"" + thread.getName() + "\" ");
        thrown.printStackTrace(System.err);
      }
    });
  }

  /** Goes under the request or job of this thread, if there is one. */
  public static synchronized void record(String name, Throwable thrown) {
    Safely.run(() -> {
      Tracing tracing = Tracing.running();
      if (tracing == null || last.get() == thrown) {
        return;
      }
      last = new WeakReference<>(thrown);
      Step.current().keep();
      Span span =
          tracing
              .tracer()
              .spanBuilder(name)
              .setParent(Step.contextForSdk())
              .setAttribute(Names.FRAMEWORK, tracing.framework())
              .setAttribute(Names.LAYER, Layer.PROVIDER.id())
              .setAttribute(Names.NATIVE, "process")
              .setAttribute(Names.UNCAUGHT, true)
              .setAttribute(Names.ERROR_TYPE, Failure.typeOf(thrown))
              .startSpan();
      span.setStatus(StatusCode.ERROR, Failure.messageOf(thrown, null));
      span.addEvent("exception", Failure.describe(thrown));
      span.end();
    });
  }
}
