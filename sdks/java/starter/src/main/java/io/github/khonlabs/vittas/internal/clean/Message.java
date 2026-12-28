package io.github.khonlabs.vittas.internal.clean;

import java.net.URI;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The text of an exception, which repeats values that must not leave the app. */
public final class Message {

  /**
   * How long a line of a log and the text of an exception can be. Longer ones are a payload that
   * someone printed whole.
   */
  public static final int MAX_LENGTH = 8_192;

  private static final Pattern URL = Pattern.compile("\\bhttps?://[^\\s\"'<>]++");
  private static final Pattern END_OF_SENTENCE = Pattern.compile("[.,:;)]++$");

  /**
   * Where a database starts to show the row or its statement, or a library what it sent, as in
   * {@code Detail: Key (email)=(ada@example.com) already exists.}
   */
  private static final Pattern ROW =
      Pattern.compile(
          "(?:\\n[ \\t]*+\\[?+(?:detail|where|params|parameters):"
              // H2 and ClickHouse
              + "|; SQL statement:\\n|[:.] In scope |: while executing '?function ).*+",
          Pattern.CASE_INSENSITIVE | Pattern.DOTALL);

  /**
   * How a database says that it does not accept a value. The value goes to the last quote, because
   * it can have quotes itself, and to the end of the text when that was cut.
   */
  private record Refusal(Pattern pattern, String shape) {

    static Refusal of(String pattern, String shape) {
      return new Refusal(Pattern.compile(pattern, Pattern.DOTALL), shape);
    }
  }

  private static final List<Refusal> REFUSALS =
      List.of(
          // PostgreSQL
          Refusal.of("(invalid input (?:syntax|value) for [^:\"]*+: )\"(?:.*\"|.*+)", "$1\"?\""),
          Refusal.of(
              "(malformed \\w++ literal: |in tsquery: |out of range: )\"(?:.*\"|.*+)", "$1\"?\""),
          Refusal.of("\"[^\"]*+\"( is out of range for type)", "\"?\"$1"),
          // MySQL and MariaDB
          Refusal.of("(Duplicate entry )'(?:.*'( for key)|.*+)", "$1'?'$2"),
          Refusal.of("([Ii]ncorrect \\w++ value: )'(?:.*'( for )|.*'|.*+)", "$1'?'$2"),
          Refusal.of("(syntax to use near )'(?:.*'( at line )|.*+)", "$1'?'$2"),
          // SQL Server
          Refusal.of("(duplicate key value is )\\((?:.*\\)|.*+)", "$1(?)"),
          Refusal.of("(converting the \\w++ value )'(?:.*'( to data type)|.*+)", "$1'?'$2"),
          // MongoDB
          Refusal.of("(dup key: )\\{(?:.*\\}|.*+)", "$1{?}"),
          // H2
          Refusal.of(
              "((?:error converting|for column \"[^\\n]{1,200}?\":|Cannot parse \"[^\"\\n]{1,60}\" constant) )"
                  + "\"(?:.*\"|.*+)",
              "$1\"?\""),
          Refusal.of("(key violation: \"[^\\n]{1,500}?\\( /\\* )(?:.*\\)\"|.*+)", "$1?)\""),
          // ClickHouse
          Refusal.of(
              "((?:Cannot (?:parse|convert) string|Unknown element) )'(?:.*' |.*+)", "$1'?' "),
          Refusal.of("(\\(parsed just )'(?:.*'\\)|.*+)", "$1'?')"),
          Refusal.of("(\\bValue )[^\\n]{1,1000}?( cannot be parsed as )", "$1?$2"),
          Refusal.of(
              "(Cannot (?:parse uuid|parse date here:|read floating point value here:) )"
                  + "(?:.*(: Cannot parse )|.*+)",
              "$1?$2"));

  private Message() {}

  /** Hides values that a database repeats, the ids and queries of addresses, and secrets. */
  public static String clean(String message) {
    String text = ROW.matcher(Secrets.cut(message, 2 * MAX_LENGTH)).replaceFirst("").strip();
    for (Refusal refusal : REFUSALS) {
      text = refusal.pattern().matcher(text).replaceAll(refusal.shape());
    }
    text =
        URL.matcher(text)
            .replaceAll(found -> Matcher.quoteReplacement(cleanAddress(found.group())));
    return Secrets.hide(text, MAX_LENGTH);
  }

  private static String cleanAddress(String found) {
    String address = END_OF_SENTENCE.matcher(found).replaceFirst("");
    try {
      return Address.of(URI.create(address)).url() + found.substring(address.length());
    } catch (IllegalArgumentException notAnAddress) {
      return Secrets.HIDDEN;
    }
  }
}
