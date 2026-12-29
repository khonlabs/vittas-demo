package io.github.khonlabs.vittas.internal.core;

import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.SpanKind;

/**
 * Says what a step is.
 *
 * @param nativeName what the framework calls this step
 * @param kind what OpenTelemetry calls it
 * @param isLazy lazy steps are only sent when they took a millisecond, failed, or something ran
 *     inside them
 */
public record StepOptions(
    String name,
    Layer layer,
    String nativeName,
    SpanKind kind,
    Attributes attributes,
    boolean isLazy) {

  public static StepOptions of(String name, Layer layer, String nativeName) {
    return new StepOptions(name, layer, nativeName, layer.kind, Attributes.empty(), false);
  }

  public StepOptions lazy() {
    return new StepOptions(name, layer, nativeName, kind, attributes, true);
  }

  /** What a function does after those behind it. Most do nothing then. */
  public StepOptions afterwards() {
    return named(name + " after next()").lazy();
  }

  /** The request itself, and not a step of it. */
  StepOptions received() {
    return new StepOptions(name, layer, nativeName, SpanKind.SERVER, attributes, isLazy);
  }

  /** Nobody waits for the work that this step asks for, such as with a message in a queue. */
  public StepOptions forLater() {
    return new StepOptions(name, layer, nativeName, SpanKind.PRODUCER, attributes, isLazy);
  }

  public StepOptions named(String newName) {
    return new StepOptions(newName, layer, nativeName, kind, attributes, isLazy);
  }

  public StepOptions with(Attributes more) {
    Attributes all = attributes.isEmpty() ? more : attributes.toBuilder().putAll(more).build();
    return new StepOptions(name, layer, nativeName, kind, all, isLazy);
  }
}
