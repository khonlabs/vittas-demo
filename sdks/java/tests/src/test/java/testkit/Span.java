package testkit;

import java.util.List;
import java.util.Map;

/**
 * One span as the receiver of Vittas gets it.
 *
 * @param app what the SDK says about the app that sent it
 */
public record Span(
    String traceId,
    String id,
    String parentId,
    String name,
    String kind,
    int flags,
    long start,
    long end,
    Map<String, String> attributes,
    boolean hasFailed,
    String message,
    List<Map<String, String>> exceptions,
    Map<String, String> app) {

  public String get(String attribute) {
    return attributes.get(attribute);
  }

  /** Whether what it goes under is from another process. */
  public boolean isAskedFromOutside() {
    return (flags & 0x300) == 0x300;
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
