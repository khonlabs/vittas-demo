package io.github.khonlabs.vittas.internal.clean;

import java.net.URI;

/**
 * What is left of a URL without its query, its user and the ids in its path.
 *
 * @param url such as {@code https://api.bank.com/charges/:id}
 * @param target the same without the scheme
 */
public record Address(String url, String target) {

  /**
   * Keeps only the shape of the path, because addresses of external services often contain keys.
   */
  public static Address of(URI uri) {
    String authority = uri.getRawAuthority() == null ? "" : uri.getRawAuthority();
    String host = authority.substring(authority.lastIndexOf('@') + 1);
    String path = uri.getRawPath() == null ? "" : uri.getRawPath();
    String target = host + shapeOf(path);
    return new Address(uri.getScheme() + "://" + target, target);
  }

  /** Such as {@code /orders/:id}. */
  public static String shapeOf(String path) {
    String[] segments = path.split("/", -1);
    for (int index = 0; index < segments.length; index++) {
      if (isVariable(segments[index])) {
        segments[index] = ":id";
      }
    }
    return String.join("/", segments);
  }

  /** Parts of a path that are ids, keys or emails, such as {@code /bot<token>/sendMessage}. */
  private static boolean isVariable(String segment) {
    int digits = 0;
    for (int index = 0; index < segment.length(); index++) {
      char letter = segment.charAt(index);
      digits += letter >= '0' && letter <= '9' ? 1 : 0;
    }
    return digits > 0 && (digits == segment.length() || segment.length() >= 8)
        || segment.length() >= 32
        || segment.contains("@");
  }
}
