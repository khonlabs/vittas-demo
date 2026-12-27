package io.github.khonlabs.vitthas.internal.clean;

import java.net.URI;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What is left of a URL without its query, its user and the ids in its path.
 *
 * @param url such as {@code https://api.bank.com/charges/:id}
 * @param target the same without the scheme
 */
public record Address(String url, String target) {

  private static final Pattern URL_IN_TEXT = Pattern.compile("\\bhttps?://[^\\s\"'<>]++");
  private static final Pattern END_OF_SENTENCE = Pattern.compile("[.,:;)]++$");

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

  private static String shapeOf(String path) {
    String[] segments = path.split("/", -1);
    for (int index = 0; index < segments.length; index++) {
      if (isVariable(segments[index])) {
        segments[index] = ":id";
      }
    }
    return String.join("/", segments);
  }

  /** Parts of a path that are ids or keys, such as {@code /bot<token>/sendMessage}. */
  private static boolean isVariable(String segment) {
    long digits = segment.chars().filter(letter -> letter >= '0' && letter <= '9').count();
    return digits > 0 && (digits == segment.length() || segment.length() >= 8)
        || segment.length() >= 32;
  }

  /** Hides secrets in the message of an error, and cleans the addresses in it. */
  public static String cleanMessage(String message) {
    return Secrets.hide(
        URL_IN_TEXT
            .matcher(message)
            .replaceAll(found -> Matcher.quoteReplacement(cleanFound(found.group()))));
  }

  private static String cleanFound(String found) {
    String address = END_OF_SENTENCE.matcher(found).replaceFirst("");
    try {
      return of(URI.create(address)).url() + found.substring(address.length());
    } catch (IllegalArgumentException notAnAddress) {
      return Secrets.HIDDEN;
    }
  }
}
