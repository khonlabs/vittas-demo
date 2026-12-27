package testkit;

import java.util.List;
import java.util.Map;

/** One span as the receiver of Vitthas gets it. */
public record Span(
    String traceId,
    String id,
    String parentId,
    String name,
    String kind,
    long start,
    long end,
    Map<String, String> attributes,
    boolean hasFailed,
    String message,
    List<Map<String, String>> exceptions) {

  public String get(String attribute) {
    return attributes.get(attribute);
  }

  public String layer() {
    return attributes.getOrDefault("fw.layer", "");
  }

  boolean isEntry() {
    return layer().equals("request") && parentId.isEmpty() || layer().equals("job");
  }

  public double milliseconds() {
    return (end - start) / 1e6;
  }
}
