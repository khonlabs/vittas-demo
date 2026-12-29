package io.github.khonlabs.vittas.internal.core;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;

/**
 * Runs code that only measures. The app has to go on as if the SDK were not there, so a mistake
 * here costs one measurement and never reaches the app.
 */
public final class Safely {

  private static final AtomicBoolean HAS_WARNED = new AtomicBoolean();

  private Safely() {}

  public static void run(Runnable work) {
    try {
      work.run();
    } catch (Throwable mistake) {
      report(mistake);
    }
  }

  /**
   * @param otherwise makes up for a mistake
   */
  public static void run(Runnable work, Runnable otherwise) {
    try {
      work.run();
    } catch (Throwable mistake) {
      otherwise.run();
      report(mistake);
    }
  }

  public static <T> T get(Supplier<T> work, T otherwise) {
    try {
      return work.get();
    } catch (Throwable mistake) {
      report(mistake);
      return otherwise;
    }
  }

  private static void report(Throwable mistake) {
    try {
      if (HAS_WARNED.compareAndSet(false, true)) {
        StringWriter stack = new StringWriter();
        mistake.printStackTrace(new PrintWriter(stack));
        warn(
            "Could not measure a step. Your app keeps working as usual. Please report this: "
                + stack);
      }
    } catch (Throwable worse) {
      // Such as no memory left even for the warning. The app may still get by.
    }
  }

  /** Tells the developer about something that they have to act on. */
  public static void warn(String message) {
    // Not the log of the app, because this is about Vittas and can come before the log is ready
    System.err.println("[vittas] " + message);
  }
}
