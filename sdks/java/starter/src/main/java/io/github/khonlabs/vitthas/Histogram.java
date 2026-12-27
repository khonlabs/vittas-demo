package io.github.khonlabs.vitthas;

import java.util.Map;

/** Measures something whose size matters. Vitthas shows its percentiles. */
@FunctionalInterface
public interface Histogram {

  /**
   * @param attributes what to tell apart, such as {@code Map.of("template", "receipt")}
   */
  void record(double value, Map<String, ?> attributes);

  default void record(double value) {
    record(value, Map.of());
  }
}
