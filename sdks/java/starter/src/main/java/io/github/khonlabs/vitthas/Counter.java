package io.github.khonlabs.vitthas;

import java.util.Map;

/** Counts something that happens in the app. */
@FunctionalInterface
public interface Counter {

  /**
   * @param attributes what to tell apart, such as {@code Map.of("plan", "pro")}
   */
  void add(double value, Map<String, ?> attributes);

  default void add(double value) {
    add(value, Map.of());
  }
}
