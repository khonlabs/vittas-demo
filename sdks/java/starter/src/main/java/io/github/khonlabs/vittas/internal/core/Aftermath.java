package io.github.khonlabs.vittas.internal.core;

/**
 * Tomcat writes about an exception to its log after the last filter. This makes that line belong to
 * the request, until the server says that the request has ended.
 *
 * <p>It is no scope of OpenTelemetry. The exception is still on its way through filters that others
 * put around the app, such as the Java agent. They close their own scopes after this, and
 * OpenTelemetry ignores that when another one is open.
 */
public final class Aftermath {

  private static final ThreadLocal<Step> STEP = new ThreadLocal<>();

  private Aftermath() {}

  static void begin(Step step) {
    STEP.set(step);
  }

  /** The request that this thread has just left with an exception, or nothing. */
  static Step step() {
    return STEP.get();
  }

  public static void end() {
    STEP.remove();
  }
}
