package testkit;

import java.util.Map;

/** One value of a metric. A histogram has the sum of its values. */
public record Metric(String name, String unit, double value, Map<String, String> attributes) {}
