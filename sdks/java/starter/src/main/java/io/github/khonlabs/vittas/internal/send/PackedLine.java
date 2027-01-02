package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.clean.Message;
import io.github.khonlabs.vittas.internal.clean.Secrets;
import io.opentelemetry.api.logs.Severity;
import io.opentelemetry.sdk.logs.data.LogRecordData;
import java.util.List;
import java.util.Objects;
import java.util.regex.Pattern;

/**
 * Writes one line of a log without the secrets in it, also when a logger sends it to OpenTelemetry
 * itself.
 */
final class PackedLine {

  /** Their words are not those of the app, and Spring repeats what the caller sent in a warning. */
  private static final Pattern LIBRARY =
      Pattern.compile(
          "^(?:org\\.(?:springframework|apache|eclipse|hibernate|postgresql|quartz)|com\\.zaxxer"
              + "|io\\.(?:lettuce|netty|undertow)|graphql|notprivacysafe)\\.");

  /** For everything together that the app logged next to one message, as in every SDK. */
  private static final int MAX_VALUES_LENGTH = 16_384;

  /**
   * What a value counts besides its name and text, because a list of numbers can be long as well.
   */
  private static final int VALUE_LENGTH = 8;

  private final boolean isMessage;
  private int left = MAX_VALUES_LENGTH;

  private PackedLine(boolean isMessage) {
    this.isMessage = isMessage;
  }

  static void write(Protobuf out, LogRecordData line) {
    boolean isMessage =
        line.getSeverity().getSeverityNumber() >= Severity.ERROR.getSeverityNumber()
            || LIBRARY.matcher(line.getInstrumentationScopeInfo().getName()).find();
    out.fixed(1, line.getTimestampEpochNanos());
    out.number(2, line.getSeverity().getSeverityNumber());
    if (line.getSeverityText() != null) {
      out.text(3, line.getSeverityText());
    }
    if (line.getBodyValue() != null) {
      String text = clean(line.getBodyValue().asString(), isMessage, Message.MAX_LENGTH);
      out.message(5, () -> Otlp.value(out, text));
    }
    PackedLine values = new PackedLine(isMessage);
    line.getAttributes()
        .forEach((key, value) -> {
          String name = key.getKey();
          // What the SDK says about an exception is clean, and a stack has more lines than a
          // message
          Object cleaned =
              name.startsWith("exception.")
                  ? clean(String.valueOf(value), false, Pipeline.MAX_VALUE_LENGTH)
                  : values.take(name, value);
          if (cleaned != null) {
            Otlp.attribute(out, 6, name, cleaned);
          }
        });
    Otlp.ids(out, 9, 10, line.getSpanContext());
    out.fixed(11, line.getObservedTimestampEpochNanos());
  }

  /** Gives nothing when the values before this one were long enough. Numbers are never secrets. */
  private Object take(String name, Object value) {
    left -= name.length() + VALUE_LENGTH;
    if (left <= 0) {
      return null;
    }
    if (value instanceof Number || value instanceof Boolean) {
      return value;
    }
    if (Secrets.isSecret(name)) {
      return Secrets.HIDDEN;
    }
    if (value instanceof List<?> all) {
      return all.stream().map(one -> take("", one)).filter(Objects::nonNull).toList();
    }
    String text = clean(String.valueOf(value), isMessage, left);
    left -= text.length();
    return text;
  }

  /** A line about a failure often repeats the exception, with the values that a database has. */
  private static String clean(String text, boolean isMessage, int limit) {
    return Secrets.hide(isMessage ? Message.clean(text) : text, limit);
  }
}
