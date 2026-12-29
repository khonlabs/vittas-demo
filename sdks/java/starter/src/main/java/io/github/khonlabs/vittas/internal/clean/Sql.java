package io.github.khonlabs.vittas.internal.clean;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Takes the values out of a query. Reads it once from left to right, so quotes inside text are not
 * misread.
 */
public final class Sql {

  /**
   * Longer text is an insert of many rows, or has a file in it. The rest would only cost time, and
   * is not kept anyway.
   */
  public static final int MAX_LENGTH = 16_384;

  private static final Pattern NUMBER =
      Pattern.compile("0x[\\da-f]++|\\d++(?:\\.\\d++)?(?:e[+-]?\\d++)?", Pattern.CASE_INSENSITIVE);
  private static final Pattern DOLLAR_TAG = Pattern.compile("\\$\\w*+\\$");

  /** As in {@code q'[it's]'}, where the app chooses the sign after the quote. */
  private static final Pattern ORACLE_QUOTE =
      Pattern.compile("n?q'.", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);

  /** Names of columns and positions of parameters, such as {@code total2} and {@code $1}. */
  private static final Pattern NAME = Pattern.compile("[\\w\\x{80}-\\x{10FFFF}]++|[$?:@]\\w++");

  private static final Pattern OPERATION = Pattern.compile("^\\W*+(\\w++)");

  /** {@code EXTRACT(HOUR FROM created_at)} uses the word FROM with a column name. */
  private static final Pattern FROM_IN_FUNCTION =
      Pattern.compile(
          "\\b(?:extract|substring|trim|overlay)\\s*+\\([^()]*+\\)", Pattern.CASE_INSENSITIVE);

  private static final Pattern TABLE =
      Pattern.compile(
          "\\b(?:from|into|update|join|table)\\s++(?:only\\s++|if\\s++(?:not\\s++)?exists\\s++)?([\\w.\"`\\[\\]]++)",
          Pattern.CASE_INSENSITIVE);

  private final String text;
  private final boolean isMySql;
  private final boolean isOracle;
  private final boolean isSqlServer;

  /** A comment can have others inside it, and ends where the outer one does. */
  private final boolean nestsComments;

  /** A backslash in front of a quote makes it a part of the text. */
  private final boolean escapes;

  private final StringBuilder shape = new StringBuilder();
  private int at;

  private Sql(String text, String system) {
    this.text = text;
    this.isMySql = system.equals("mysql") || system.equals("mariadb");
    this.isOracle = system.equals("oracle.db");
    this.isSqlServer = system.equals("microsoft.sql_server");
    this.nestsComments = isSqlServer || system.equals("postgresql") || system.equals("h2database");
    this.escapes = isMySql || system.equals("clickhouse");
  }

  /**
   * Replaces every value in a query with {@code ?}, leaving only its shape. Comments are removed
   * because apps often put data in them.
   */
  public static String clean(String query, String system) {
    return new Sql(Secrets.cut(query, MAX_LENGTH), system).read();
  }

  /** The short name of a query, such as {@code SELECT orders}. */
  public static String summaryOf(String query) {
    Matcher operation = OPERATION.matcher(query);
    String summary = operation.find() ? operation.group(1).toUpperCase(Locale.ROOT) : "";
    Matcher table = TABLE.matcher(FROM_IN_FUNCTION.matcher(query).replaceAll(""));
    if (!table.find()) {
      return summary;
    }
    String path = table.group(1).replaceAll("[\"`\\[\\]]", "");
    return summary + " " + path.substring(path.lastIndexOf('.') + 1);
  }

  private String read() {
    while (at < text.length()) {
      int start = at;
      if (skipSpace() || skipComment()) {
        writeSpace();
      } else if (skipValue()) {
        shape.append('?');
      } else {
        if (!skipName()) {
          at++;
        }
        shape.append(text, start, at);
      }
    }
    return shape.toString().stripTrailing();
  }

  private void writeSpace() {
    if (!shape.isEmpty() && shape.charAt(shape.length() - 1) != ' ') {
      shape.append(' ');
    }
  }

  private boolean skipSpace() {
    int start = at;
    while (at < text.length() && Character.isWhitespace(text.charAt(at))) {
      at++;
    }
    return at > start;
  }

  private boolean skipComment() {
    if (text.startsWith("--", at) || isMySql && text.charAt(at) == '#') {
      skipPast("\n", at);
    } else if (text.startsWith("/*", at)) {
      skipBlock();
    } else {
      return false;
    }
    return true;
  }

  private void skipBlock() {
    int depth = 0;
    do {
      boolean opens = text.startsWith("/*", at) && (depth == 0 || nestsComments);
      boolean closes = !opens && text.startsWith("*/", at);
      depth += opens ? 1 : closes ? -1 : 0;
      at += opens || closes ? 2 : 1;
    } while (depth > 0 && at < text.length());
    at = Math.min(at, text.length());
  }

  /** Goes to the end when there is no such text, because the query was cut or mistyped. */
  private void skipPast(String end, int from) {
    int index = text.indexOf(end, from);
    at = index < 0 ? text.length() : index + end.length();
  }

  private boolean skipValue() {
    char first = text.charAt(at);
    if (first == '\'') {
      skipQuoted('\'', escapes);
    } else if (first == '"' && isMySql) {
      skipQuoted('"', true);
    } else if ((first == 'E' || first == 'e') && !isMySql && text.startsWith("'", at + 1)) {
      at++;
      skipQuoted('\'', true);
    } else if (isOracle && skip(ORACLE_QUOTE)) {
      skipPast(endOfOracleQuote(text.charAt(at - 1)) + "'", at);
    } else if (first >= '0' && first <= '9') {
      skip(NUMBER);
    } else if (first == '$' && !isMySql) {
      int start = at;
      if (!skip(DOLLAR_TAG)) {
        return false;
      }
      skipPast(text.substring(start, at), at);
    } else {
      return false;
    }
    return true;
  }

  private static char endOfOracleQuote(char start) {
    return switch (start) {
      case '[' -> ']';
      case '{' -> '}';
      case '(' -> ')';
      case '<' -> '>';
      default -> start;
    };
  }

  private boolean skip(Pattern pattern) {
    Matcher found = pattern.matcher(text).region(at, text.length());
    if (!found.lookingAt()) {
      return false;
    }
    at = found.end();
    return true;
  }

  /**
   * A quote inside the text is written twice, which reads the same as two texts next to each other.
   */
  private void skipQuoted(char quote, boolean escapes) {
    for (at++; at < text.length(); at++) {
      char letter = text.charAt(at);
      if (letter == '\\' && escapes) {
        at++;
      } else if (letter == quote) {
        if (!text.startsWith(String.valueOf(quote), at + 1)) {
          at++;
          return;
        }
        at++;
      }
    }
    at = text.length();
  }

  private boolean skipName() {
    char first = text.charAt(at);
    if (first == '"' || first == '`') {
      skipPast(String.valueOf(first), at + 1);
      return true;
    }
    if (first == '[' && isSqlServer) {
      skipPast("]", at + 1);
      return true;
    }
    return skip(NAME);
  }
}
