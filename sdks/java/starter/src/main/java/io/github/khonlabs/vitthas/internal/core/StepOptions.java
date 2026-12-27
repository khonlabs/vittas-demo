package io.github.khonlabs.vitthas.internal.core;

import io.opentelemetry.api.common.Attributes;

/**
 * Says what a step is.
 *
 * @param nativeName what the framework calls this step
 * @param isLazy lazy steps are only sent when they took a millisecond, failed, or something ran
 *     inside them
 */
public record StepOptions(
    String name, Layer layer, String nativeName, Attributes attributes, boolean isLazy) {

  public static StepOptions of(String name, Layer layer, String nativeName) {
    return new StepOptions(name, layer, nativeName, Attributes.empty(), false);
  }

  public StepOptions lazy() {
    return new StepOptions(name, layer, nativeName, attributes, true);
  }

  public StepOptions named(String newName) {
    return new StepOptions(newName, layer, nativeName, attributes, isLazy);
  }

  public StepOptions with(Attributes more) {
    Attributes all = attributes.toBuilder().putAll(more).build();
    return new StepOptions(name, layer, nativeName, all, isLazy);
  }
}
