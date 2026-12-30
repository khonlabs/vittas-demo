package io.github.khonlabs.vittas.internal.clean;

import java.net.URI;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The text of an exception, which repeats values that must not leave the app. Lines of the log
 * about one have the same text in them.
 */
public final class Message {

  /**
   * How long a line of a log and the text of an exception can be. Longer ones are a payload that
   * someone printed whole.
   */
  public static final int MAX_LENGTH = 8_192;

  private static final Pattern URL = Pattern.compile("\\bhttps?://[^\\s\"'<>]++");

  /**
   * Such as the person who a mail server does not know. No error needs it to be understood. What
   * has a version behind the @ is a package.
   */
  private static final Pattern EMAIL =
      Pattern.compile(
          "(?<![\\p{L}\\p{N}_.+-])[\\p{L}\\p{N}_.+-]++@(?!v?\\d++\\.\\d)"
              + "[\\p{L}\\p{N}_-]++(?:\\.[\\p{L}\\p{N}_-]++)++");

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
   * The same in the language of the machine, because the driver of PostgreSQL translates its words.
   * The first line starts with how bad it is, such as {@code FEHLER:}.
   */
  private static final Pattern ROW_IN_ANOTHER_LANGUAGE =
      Pattern.compile(
          "((?<!\\p{L})[\\p{Lu}\\p{Lo}ー]{2,30}: [^\\n]*+)\\n  [\\p{L}ー][^\\n:：]{0,30}[:：].*+",
          Pattern.DOTALL);

  /** A query in the message of Spring or Hibernate, which can have values in it. */
  private static final Pattern QUERY =
      Pattern.compile(
          "(?:(?<=SQL (?:grammar )?\\[)|(?<=\\[)(?:select|insert|update|delete|merge|with|call)\\s)"
              + ".*?(?=\\](?:[;:\\]]? |\\]?$))",
          Pattern.CASE_INSENSITIVE | Pattern.DOTALL);

  /** The path of the caller, in the words of Spring. */
  private static final Pattern RESOURCE =
      Pattern.compile("(?<=No static resource )\\S*?(?=\\.(?:[\\s\\]]|$))");

  /**
   * How a library says that it does not accept a value. The value goes to the last quote, because
   * it can have quotes itself, and to the end of the text when that was cut.
   *
   * @param signs what the text has in it when the pattern can fit. Looking for them takes far less
   *     time, and nearly every text has none.
   */
  private record Refusal(List<String> signs, Pattern pattern, String shape) {

    static Refusal of(String pattern, String shape, String... signs) {
      return new Refusal(List.of(signs), Pattern.compile(pattern, Pattern.DOTALL), shape);
    }

    String hideIn(String text) {
      return signs.stream().anyMatch(text::contains)
          ? pattern.matcher(text).replaceAll(shape)
          : text;
    }
  }

  private static final List<Refusal> REFUSALS =
      List.of(
          // PostgreSQL
          Refusal.of("(Batch entry \\d++ )(?:.*?( was aborted)|.*+)", "$1?$2", "Batch entry "),
          Refusal.of(
              "(invalid input (?:syntax|value) for [^:\"]*+: )\"(?:.*\"|.*+)",
              "$1\"?\"",
              "invalid input "),
          Refusal.of(
              "(\\bKey \\([^\\n]{1,500}?\\)=)\\((?:.*\\)|.*+)", "$1(?)", ")=("),
          Refusal.of(
              "(malformed \\w++ literal: |in tsquery: |out of range: )\"(?:.*\"|.*+)",
              "$1\"?\"",
              "malformed ",
              "in tsquery: ",
              "out of range: "),
          Refusal.of(
              "\"[^\"]*+\"( is out of range for type)", "\"?\"$1", " is out of range for type"),
          // MySQL and MariaDB
          Refusal.of("(Duplicate entry )'(?:.*'( for key)|.*+)", "$1'?'$2", "Duplicate entry "),
          Refusal.of("([Ii]ncorrect \\w++ value: )'(?:.*'( for )|.*'|.*+)", "$1'?'$2", "ncorrect "),
          Refusal.of(
              "(syntax to use near )'(?:.*'( at line )|.*+)", "$1'?'$2", "syntax to use near "),
          // SQL Server
          Refusal.of(
              "(duplicate key value is )\\((?:.*\\)|.*+)", "$1(?)", "duplicate key value is "),
          Refusal.of(
              "(converting the \\w++ value )'(?:.*'( to data type)|.*+)",
              "$1'?'$2",
              "converting the "),
          Refusal.of("(Truncated value: )'(?:.*'|.*+)", "$1'?'", "Truncated value: "),
          // MongoDB
          Refusal.of("(dup key: )\\{(?:.*\\}|.*+)", "$1{?}", "dup key: "),
          // H2
          Refusal.of(
              "((?:error converting|for column \"[^\\n]{1,200}?\":|Cannot parse \"[^\"\\n]{1,60}\" constant) )"
                  + "\"(?:.*\"|.*+)",
              "$1\"?\"",
              "error converting ",
              "for column ",
              "Cannot parse "),
          Refusal.of(
              "(key violation: \"[^\\n]{1,500}?\\( /\\* )(?:.*\\)\"|.*+)",
              "$1?)\"",
              "key violation: "),
          // ClickHouse
          Refusal.of(
              "((?:Cannot (?:parse|convert) string|Unknown element) )'(?:.*' |.*+)",
              "$1'?' ",
              "Cannot parse string ",
              "Cannot convert string ",
              "Unknown element "),
          Refusal.of("(\\(parsed just )'(?:.*'\\)|.*+)", "$1'?')", "(parsed just "),
          Refusal.of(
              "(\\bValue )[^\\n]{1,1000}?( cannot be parsed as )",
              "$1?$2",
              " cannot be parsed as "),
          Refusal.of(
              "(Cannot (?:parse uuid|parse date here:|read floating point value here:) )"
                  + "(?:.*(: Cannot parse )|.*+)",
              "$1?$2",
              "Cannot parse uuid ",
              "Cannot parse date here: ",
              "Cannot read floating point value here: "),
          // The drivers of databases and Redis
          Refusal.of("(Bad value for type [^:\\n]{1,60}: ).*+", "$1?", "Bad value for type "),
          Refusal.of("( at position \\d++ in SQL ).*+", "$1?", " in SQL "),
          Refusal.of("(time zone )\"[^\"]*+\"", "$1\"?\"", "time zone \""),
          Refusal.of(
              "(unknown command [^\\n]{0,99}?, with args beginning with: ).*+",
              "$1?",
              "with args beginning with: "),
          // Java, when it reads a number, a date or a name
          Refusal.of("(For input string: )\"(?:.*\"|.*+)", "$1\"?\"", "For input string: "),
          Refusal.of("(Invalid UUID string: ).*+", "$1?", "Invalid UUID string: "),
          Refusal.of(
              "(No enum constant (?:[a-z_][\\w$]*+\\.)*+[\\w$]++\\.).*+",
              "$1?",
              "No enum constant "),
          Refusal.of("(Text )'.*'( could not be parsed)", "$1'?'$2", " could not be parsed"),
          Refusal.of("(Unparseable date: )\"(?:.*\"|.*+)", "$1\"?\"", "Unparseable date: "),
          Refusal.of(
              "(Unknown time-zone ID: |ZoneId, invalid format: |no protocol: | index \\d++: ).*+",
              "$1?",
              "Unknown time-zone ID: ",
              "ZoneId, invalid format: ",
              "no protocol: ",
              " index "),
          Refusal.of("( near index \\d++\\n).*+", "$1?", " near index "),
          Refusal.of(
              "(Duplicate key ).*?(\\(attempted merging values ).*+",
              "$1? $2?)",
              "(attempted merging values "),
          // Jackson
          Refusal.of(
              "(Unrecognized token )'.*?'(: was expecting )", "$1'?'$2", "Unrecognized token "),
          Refusal.of(
              "(Unrecognized field )\".*?\"( \\(class )", "$1\"?\"$2", "Unrecognized field "),
          Refusal.of("( from String )\"(?:.*\"(: )|.*+)", "$1\"?\"$2", " from String \""),
          Refusal.of("(Numeric value )\\([^)]*+\\)", "$1(?)", "Numeric value ("),
          Refusal.of("(\\(through reference chain: ).*+", "$1?)", "(through reference chain: "),
          // Spring
          Refusal.of("(rejected value )\\[.*?\\](; codes \\[)", "$1[?]$2", "rejected value ["),
          Refusal.of(
              "( for value |Invalid boolean value )\\[(?:.*\\]|.*+)",
              "$1[?]",
              " for value [",
              "Invalid boolean value ["),
          Refusal.of(
              "(Invalid property )'.*?'( of bean class \\[[\\w.$]++\\]).*+",
              "$1'?'$2",
              "Invalid property '"),
          Refusal.of(
              "(Could not parse (?:Content-Type|'Accept' header) )\\[.*\\](: )",
              "$1[?]$2",
              "Could not parse "),
          Refusal.of("(Invalid mime type )\"(?:.*\"|.*+)", "$1\"?\"", "Invalid mime type "),
          Refusal.of("(Content-Type )'.*?'( is not supported)", "$1'?'$2", "Content-Type '"),
          // What another service answered
          Refusal.of(
              "(\\b[45]\\d\\d [A-Za-z' -]{0,60}+(?:\"[^\"\\s]*+\")?: )\"(?:.*\"|.*+)",
              "$1\"?\"",
              ": \""),
          // Tomcat
          Refusal.of("( with value )\\[.*\\]( has been )", "$1[?]$2", " with value ["),
          Refusal.of(
              "(Invalid character found in [^\\[\\n]{1,40})\\[.*?\\](\\. )",
              "$1[?]$2",
              "Invalid character found in "));

  private Message() {}

  /** Hides values that a database repeats, the ids and queries of addresses, secrets and emails. */
  public static String clean(String message) {
    String text = ROW.matcher(Secrets.cut(message, 2 * MAX_LENGTH)).replaceFirst("").strip();
    text = ROW_IN_ANOTHER_LANGUAGE.matcher(text).replaceFirst("$1");
    text = QUERY.matcher(text).replaceAll(found -> quote(Sql.clean(found.group(), "")));
    for (Refusal refusal : REFUSALS) {
      text = refusal.hideIn(text);
    }
    text = RESOURCE.matcher(text).replaceAll(found -> quote(Address.shapeOf(found.group())));
    text = URL.matcher(text).replaceAll(found -> quote(cleanAddress(found.group())));
    // Secrets come first, because the end of `user:password@db.example.com` looks like an email
    text = Secrets.hide(text, 2 * MAX_LENGTH);
    return Secrets.cut(text.contains("@") ? EMAIL.matcher(text).replaceAll("?") : text, MAX_LENGTH);
  }

  private static String quote(String replacement) {
    return Matcher.quoteReplacement(replacement);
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
