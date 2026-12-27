package testkit;

import java.util.List;
import java.util.Map;

/** One value of a metric. A histogram has the sum of its values. */
public record Metric(
    String name,
    String unit,
    double value,
    Map<String, String> attributes,
    List<Exemplar> exemplars) {

  /** A single measurement that the metric was made of, and the step that took it. */
  public record Exemplar(String traceId, String spanId, double value) {}
}
