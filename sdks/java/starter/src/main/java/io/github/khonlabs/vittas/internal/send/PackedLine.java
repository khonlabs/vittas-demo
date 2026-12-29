package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.clean.Message;
import io.github.khonlabs.vittas.internal.clean.Secrets;
import io.opentelemetry.api.logs.Severity;
import io.opentelemetry.sdk.logs.data.LogRecordData;
import java.util.List;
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

  private PackedLine() {}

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
    line.getAttributes()
        .forEach((key, value) ->
            Otlp.attribute(
                out,
                6,
                key.getKey(),
                // Those of an exception are clean, and a stack has more lines than a message
                clean(key.getKey(), value, isMessage && !key.getKey().startsWith("exception."))));
    Otlp.ids(out, 9, 10, line.getSpanContext());
    out.fixed(11, line.getObservedTimestampEpochNanos());
  }

  /** Numbers and booleans are never secrets. */
  private static Object clean(String name, Object value, boolean isMessage) {
    if (value instanceof Number || value instanceof Boolean) {
      return value;
    }
    if (Secrets.isSecret(name)) {
      return Secrets.HIDDEN;
    }
    if (value instanceof List<?> all) {
      return all.stream().map(one -> clean("", one, isMessage)).toList();
    }
    return clean(String.valueOf(value), isMessage, Pipeline.MAX_VALUE_LENGTH);
  }

  /** A line about a failure often repeats the exception, with the values that a database has. */
  private static String clean(String text, boolean isMessage, int limit) {
    return Secrets.hide(isMessage ? Message.clean(text) : text, limit);
  }
}
