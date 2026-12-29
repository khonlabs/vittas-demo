package io.github.khonlabs.vittas.internal.core;

import io.opentelemetry.api.trace.Tracer;

/**
 * How steps become spans.
 *
 * @param framework the ID of the framework, such as {@code spring}
 * @param isOffered whether everything in the process that uses OpenTelemetry sends to Vittas as
 *     well. In an app that sends to somewhere else, neither may see the spans of the other.
 */
public record Tracing(String framework, Tracer tracer, boolean isOffered) {

  private static volatile Tracing running;

  /** Nothing before the SDK has started, and in an app without an API key. */
  public static Tracing running() {
    return running;
  }

  public static void start(Tracing tracing) {
    running = tracing;
  }
}
