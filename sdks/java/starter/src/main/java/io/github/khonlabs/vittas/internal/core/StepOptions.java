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

  /** Nobody waits for the work that this step asks for, such as with a message in a queue. */
  public StepOptions forLater() {
    return new StepOptions(name, layer, nativeName, SpanKind.PRODUCER, attributes, isLazy);
  }

  /**
   * Other steps are in this layer too, such as writing the answer, and only the request arrived.
   */
  static StepOptions request(String method, Attributes about) {
    return new StepOptions(method, Layer.REQUEST, "HTTP request", SpanKind.SERVER, about, false);
  }

  public StepOptions named(String newName) {
    return new StepOptions(newName, layer, nativeName, kind, attributes, isLazy);
  }

  public StepOptions with(Attributes more) {
    Attributes all = attributes.isEmpty() ? more : attributes.toBuilder().putAll(more).build();
    return new StepOptions(name, layer, nativeName, kind, all, isLazy);
  }
}
