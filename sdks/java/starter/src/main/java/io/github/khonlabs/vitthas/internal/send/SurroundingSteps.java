package io.github.khonlabs.vitthas.internal.send;

import io.github.khonlabs.vitthas.internal.core.Names;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.opentelemetry.context.Context;
import io.opentelemetry.sdk.trace.ReadWriteSpan;
import io.opentelemetry.sdk.trace.ReadableSpan;
import io.opentelemetry.sdk.trace.SpanProcessor;

/**
 * Makes sure that a step is sent when something from outside the SDK starts inside it, such as a
 * span of the app or a line of its log.
 */
final class SurroundingSteps implements SpanProcessor {

  static void keep(Context context) {
    Step.in(context).keep();
  }

  @Override
  public void onStart(Context parent, ReadWriteSpan span) {
    if (!span.getInstrumentationScopeInfo().getName().equals(Names.SCOPE)) {
      keep(parent);
    }
  }

  @Override
  public boolean isStartRequired() {
    return true;
  }

  @Override
  public void onEnd(ReadableSpan span) {}

  @Override
  public boolean isEndRequired() {
    return false;
  }
}
