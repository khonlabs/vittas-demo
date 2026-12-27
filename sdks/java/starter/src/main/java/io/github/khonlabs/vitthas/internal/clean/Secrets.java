package io.github.khonlabs.vitthas.internal.clean;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Hides what is named like a secret. It cannot know about a secret that has another name. */
public final class Secrets {

  /** Stands in place of a value that nobody else may read. */
  public static final String HIDDEN = "[Redacted]";

  /** Whatever comes before or after, such as DB_PASSWORD or x-api-key. */
  private static final String NAME =
      "(?:pass(?:word|wd|phrase)|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credential)";

  private static final Pattern SECRET_NAME = Pattern.compile(NAME, Pattern.CASE_INSENSITIVE);

  /**
   * {@code password: 'x'}, {@code "apiKey":"x"}, {@code token=x} and {@code Authorization: Bearer
   * x}.
   */
  private static final Pattern SECRET_IN_TEXT =
      Pattern.compile(
          "("
              + NAME
              + "[\\w-]*+[\"']?\\s*+[:=]\\s*+)(?:\"[^\"]*+\"|'[^']*+'|(?:Bearer|Basic)\\s++\\S++|[^\\s,;&)}\\]]++)",
          Pattern.CASE_INSENSITIVE);

  /** {@code tokens: 512} counts something. */
  private static final Pattern COUNT =
      Pattern.compile("tokens[\"']?\\s*+[:=]\\s*+\\d++", Pattern.CASE_INSENSITIVE);

  /** The password in an address, such as {@code postgres://user:password@db}. */
  private static final Pattern PASSWORD_IN_URL = Pattern.compile("(://[^\\s:/@]*+:)[^\\s/@]++@");

  private Secrets() {}

  /** Cleans text that people wrote for themselves, such as a line of a log. */
  public static String hide(String text) {
    String withoutPasswords = PASSWORD_IN_URL.matcher(text).replaceAll("$1" + HIDDEN + "@");
    return SECRET_IN_TEXT
        .matcher(withoutPasswords)
        .replaceAll(found ->
            Matcher.quoteReplacement(
                COUNT.matcher(found.group()).matches() ? found.group() : found.group(1) + HIDDEN));
  }

  /** Whether a value with this name must not be sent. */
  public static boolean isSecret(String name) {
    return SECRET_NAME.matcher(name).find();
  }
}
