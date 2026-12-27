package io.github.khonlabs.vitthas.internal.core;

import io.opentelemetry.api.trace.Tracer;

/**
 * How steps become spans.
 *
 * @param framework the ID of the framework, such as {@code spring}
 * @param ownsSpans false when the app already set up OpenTelemetry. Then the SDK only adds steps to
 *     what the app measures.
 */
public record Tracing(String framework, Tracer tracer, boolean ownsSpans) {

  private static volatile Tracing running;

  /** Nothing before the SDK has started, and in an app without an API key. */
  public static Tracing running() {
    return running;
  }

  public static void start(Tracing tracing) {
    running = tracing;
  }
}
