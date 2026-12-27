package testkit;

import java.util.Map;

/** One line of the log of the app. */
public record Log(
    String traceId, String spanId, String severity, String text, Map<String, String> attributes) {}
