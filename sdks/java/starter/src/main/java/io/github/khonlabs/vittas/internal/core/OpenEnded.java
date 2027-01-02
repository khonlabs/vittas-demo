package io.github.khonlabs.vittas.internal.core;

import java.util.Locale;
import java.util.Set;

/**
 * Answers that are read while they are written, so their end says nothing about how long the caller
 * waited. The SDK of every language follows these rules, and proves it with the examples in {@code
 * sdks/open-ended.json}.
 */
final class OpenEnded {

  static final int SWITCHING_PROTOCOLS = 101;

  private static final Set<String> TYPES =
      Set.of(
          "text/event-stream",
          "application/x-ndjson",
          "application/ndjson",
          "application/jsonl",
          "application/jsonlines",
          "application/x-jsonlines",
          "application/json-seq",
          "application/stream+json",
          "multipart/x-mixed-replace");

  private OpenEnded() {}

  /**
   * When each thing left the app, in milliseconds since the request started, or null if it never
   * did.
   */
  record Sent(Double headers, Double firstPart) {}

  /**
   * Whether an answer goes on until someone ends it. One that is only sent in parts, such as a page
   * or a file, does not.
   */
  static boolean has(int status, String contentType) {
    if (status == SWITCHING_PROTOCOLS) {
      return true;
    }
    if (contentType == null) {
      return false;
    }
    int parameters = contentType.indexOf(';');
    String type = parameters < 0 ? contentType : contentType.substring(0, parameters);
    return TYPES.contains(type.trim().toLowerCase(Locale.ROOT));
  }

  /**
   * When an open-ended answer began, or null for any other answer.
   *
   * <p>A GET is a subscription, and nothing may happen for hours after the app has accepted it.
   * Every other method asks for something, such as a tool of an MCP server, and some apps send the
   * headers before they start to work on it.
   */
  static Double answeredMs(String method, int status, String contentType, Sent sent, double end) {
    if (!has(status, contentType)) {
      return null;
    }
    boolean isAccepted =
        status == SWITCHING_PROTOCOLS || method.equals("GET") || method.equals("HEAD");
    Double began = isAccepted ? sent.headers() : sent.firstPart();
    return began == null ? end : Math.min(began, end);
  }
}
