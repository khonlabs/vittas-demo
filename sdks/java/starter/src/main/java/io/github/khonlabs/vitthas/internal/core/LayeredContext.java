package io.github.khonlabs.vitthas.internal.core;

import io.opentelemetry.context.Context;
import io.opentelemetry.context.ContextKey;

/** A context that knows some values itself and asks the one below it for the others. */
abstract class LayeredContext implements Context {

  private final Context parent;

  LayeredContext(Context parent) {
    this.parent = parent;
  }

  /** Gives nothing for a key that this context does not know. */
  abstract Object own(ContextKey<?> key);

  @Override
  @SuppressWarnings("unchecked") // The key says what type its value has
  public <V> V get(ContextKey<V> key) {
    Object own = own(key);
    return own == null ? parent.get(key) : (V) own;
  }

  @Override
  public <V> Context with(ContextKey<V> key, V value) {
    return new LayeredContext(this) {
      @Override
      Object own(ContextKey<?> asked) {
        return asked == key ? value : null;
      }
    };
  }
}
