package io.github.khonlabs.vittas.internal.core;

import io.opentelemetry.api.trace.Span;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.ContextKey;

/**
 * A context whose work belongs to a step.
 *
 * <p>An app that uses OpenTelemetry without setting it up finds the step as the current span. The
 * usual way, {@code context.with(span)}, needs a span for every step. Most steps are too short to
 * be sent, so this one makes the span when someone asks for its ID.
 */
final class StepContext extends LayeredContext {

  private static final ContextKey<Step> STEP = ContextKey.named("vittas-step");

  private final Step step;

  StepContext(Context parent, Step step) {
    super(parent);
    this.step = step;
  }

  @Override
  Object own(ContextKey<?> key) {
    return ownOf(key, step);
  }

  static Object ownOf(ContextKey<?> key, Step step) {
    if (key == STEP) {
      return step;
    }
    return key == SpanKey.KEY && Tracing.running().isOffered() ? step.asSpan : null;
  }

  /** The step that work in a context belongs to, or nothing outside of a request or job. */
  static Step stepIn(Context context) {
    return context.get(STEP);
  }

  /** OpenTelemetry does not export the key of the current span, so ask which one it reads. */
  private static final class SpanKey extends LayeredContext {

    static final ContextKey<?> KEY = find();

    private ContextKey<?> asked;

    private SpanKey() {
      super(Context.root());
    }

    @Override
    Object own(ContextKey<?> key) {
      asked = key;
      return null;
    }

    private static ContextKey<?> find() {
      SpanKey context = new SpanKey();
      Span.fromContextOrNull(context);
      return context.asked;
    }
  }
}
