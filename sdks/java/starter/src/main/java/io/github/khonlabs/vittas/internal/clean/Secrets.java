package io.github.khonlabs.vittas.internal.clean;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Hides what is named like a secret. It cannot know about a secret that has another name. */
public final class Secrets {

  /** Stands in place of a value that nobody else may read. */
  public static final String HIDDEN = "[Redacted]";

  /** What the names of secrets have in them, such as DB_PASSWORD or x-api-key. */
  private static final Pattern WORD =
      Pattern.compile(
          "pass(?:word|wd|phrase)|pwd|secret|token|authorization|cookie|credential"
              + "|(?:api|private|access|account)[-_]?key",
          Pattern.CASE_INSENSITIVE);

  /**
   * Any name, and what is between it and its value: {@code "id":}, {@code \"id\":}, {@code 'id' =>}
   * and {@code [id] =>}. In YAML, a name with nothing behind it has other names in the lines below.
   */
  private static final Pattern NAME_IN_TEXT =
      Pattern.compile(
          "(?<![\\w-])([\\w-]++)\\\\*+[\"']?+\\]?+\\s*+(=>|[:=])"
              + "(?:\\s*+(?=[\\[{\"'\\\\])|[^\\S\\n]*+)");

  /** {@code x} and {@code Bearer x}. */
  private static final Pattern PLAIN_VALUE =
      Pattern.compile("(?:(?:Bearer|Basic)\\s++)?+[^\\s,;&)}\\]]*+", Pattern.CASE_INSENSITIVE);

  /**
   * A value of a connection string such as {@code Server=db;Password=a b, c;Database=shop} goes on
   * to the next semicolon, and the last one to the end of the line. What has a colon and a space in
   * it is a sentence.
   */
  private static final Pattern IN_CONNECTION_STRING =
      Pattern.compile(
          "(?<==\\s?)(?:[^;\\n\":]|:(?! )){0,300}+(?=;\\s?\\w[\\w ]{0,40}=)"
              + "|(?<=;\\s?[\\w ]{1,40}=\\s?)(?:[^;\\n\":]++|:(?! ))*+(?=[;\\n\"]|\\z)");

  /**
   * A signed or an encrypted token says who someone is, whatever it is called. The first part is
   * always JSON.
   */
  private static final Pattern WEB_TOKEN =
      Pattern.compile(
          "(?<![\\w-])eyJ[\\w-]{12,}+\\.[\\w-]*+\\.[\\w-]*+(?:\\.[\\w-]++){0,2}+");

  private static final Pattern NUMBER = Pattern.compile("\\d*+");

  /**
   * Who asks, as in {@code postgres://user:password@db} and {@code https://token@github.com}. The
   * password can have an @ or a / as well, and a number in front of a / is a port.
   */
  private static final Pattern USER_IN_URL =
      Pattern.compile(
          "://(?:((?:[^\\s:/@\"'<>]*+:)?)[^\\s/\"'<>]*"
              + "|([^\\s:/@\"'<>]*+:)\\d*+[^\\s/\"'<>][^\\s\"'<>]{0,200})@");

  private Secrets() {}

  /**
   * Cleans text that people wrote for themselves, such as a line of a log.
   *
   * @param limit how long the text can get
   */
  public static String hide(String text, int limit) {
    // Reading all of a very long text would hold up the app. Twice the limit, so that no secret is
    // cut in half.
    return cut(hideIn(cut(text, 2 * limit)), limit);
  }

  public static String cut(String text, int length) {
    return text.length() > length ? text.substring(0, length) : text;
  }

  /** Whether a value with this name must not be sent. */
  public static boolean isSecret(String name) {
    return WORD.matcher(name).find();
  }

  private static String hideIn(String given) {
    String text = hideNamed(USER_IN_URL.matcher(given).replaceAll("://$1$2" + HIDDEN + "@"));
    return text.contains("eyJ") ? WEB_TOKEN.matcher(text).replaceAll(HIDDEN) : text;
  }

  private static String hideNamed(String text) {
    if (!isSecret(text)) {
      return text;
    }
    StringBuilder hidden = new StringBuilder();
    Matcher name = NAME_IN_TEXT.matcher(text);
    int at = 0;
    while (name.find(at)) {
      hidden.append(text, at, name.end());
      at = name.end();
      Matcher word = WORD.matcher(name.group(1));
      if (word.find()) {
        String value = valueAt(at, text, isHeader(word.group(), name.group(2)));
        // `max_tokens: 512` counts something
        boolean isCount =
            name.group(1).substring(word.start()).equalsIgnoreCase("tokens")
                && NUMBER.matcher(value).matches();
        hidden.append(value.isEmpty() || isCount ? value : HIDDEN);
        at += value.length();
      }
    }
    return hidden.append(text, at, text.length()).toString();
  }

  private static boolean isHeader(String word, String sign) {
    return sign.equals(":")
        && (word.equalsIgnoreCase("authorization") || word.equalsIgnoreCase("cookie"));
  }

  /** A value without an end was cut, so it goes on to the end of the text. */
  private static String valueAt(int start, String text, boolean isHeader) {
    int quote = start;
    while (quote < text.length() && text.charAt(quote) == '\\') {
      quote++;
    }
    if (isQuote(quote, text)) {
      return text.substring(start, endOfQuoted(quote, text, quote - start));
    }
    char first = start < text.length() ? text.charAt(start) : ' ';
    if (first == '[' || first == '{') {
      return text.substring(start, endOfBrackets(start, text));
    }
    if (isHeader) {
      // These have spaces in them, as in `Cookie: theme=dark; sid=1`
      int end = text.indexOf('\n', start);
      return end < 0 ? text.substring(start) : text.substring(start, end);
    }
    Matcher value =
        IN_CONNECTION_STRING.matcher(text).region(start, text.length()).useTransparentBounds(true);
    if (!value.lookingAt()) {
      value = PLAIN_VALUE.matcher(text).region(start, text.length());
    }
    return value.lookingAt() ? value.group() : "";
  }

  private static boolean isQuote(int at, String text) {
    return at < text.length() && (text.charAt(at) == '"' || text.charAt(at) == '\'');
  }

  /**
   * JSON inside of other text has backslashes in front of its quotes, as in {@code \"x\"}. A quote
   * with more of them is a part of the value.
   */
  private static int endOfQuoted(int start, String text, int escapes) {
    int backslashes = 0;
    for (int at = start + 1; at < text.length(); at++) {
      char letter = text.charAt(at);
      if (letter == '\\') {
        backslashes++;
        continue;
      }
      if (letter == text.charAt(start)
          && (backslashes == escapes || escapes == 0 && backslashes % 2 == 0)) {
        return at + 1;
      }
      backslashes = 0;
    }
    return text.length();
  }

  private static int endOfBrackets(int start, String text) {
    int depth = 0;
    int backslashes = 0;
    for (int at = start; at < text.length(); at++) {
      char letter = text.charAt(at);
      if (letter == '\\') {
        backslashes++;
        continue;
      }
      switch (letter) {
        case '"', '\'' -> at = endOfQuoted(at, text, backslashes) - 1;
        case '[', '{' -> depth++;
        case ']', '}' -> {
          depth--;
          if (depth == 0) {
            return at + 1;
          }
        }
        default -> {}
      }
      backslashes = 0;
    }
    return text.length();
  }
}
