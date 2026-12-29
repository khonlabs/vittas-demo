package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.clean.Message;
import io.github.khonlabs.vittas.internal.clean.Secrets;
import io.opentelemetry.sdk.logs.data.LogRecordData;
import java.util.List;

/**
 * Writes one line of a log without the secrets in it, also when a logger sends it to OpenTelemetry
 * itself.
 */
final class PackedLine {

  private PackedLine() {}

  static void write(Protobuf out, LogRecordData line) {
    out.fixed(1, line.getTimestampEpochNanos());
    out.number(2, line.getSeverity().getSeverityNumber());
    if (line.getSeverityText() != null) {
      out.text(3, line.getSeverityText());
    }
    if (line.getBodyValue() != null) {
      String text = Secrets.hide(line.getBodyValue().asString(), Message.MAX_LENGTH);
      out.message(5, () -> Otlp.value(out, text));
    }
    line.getAttributes()
        .forEach((key, value) ->
            Otlp.attribute(out, 6, key.getKey(), clean(Secrets.isSecret(key.getKey()), value)));
    Otlp.ids(out, 9, 10, line.getSpanContext());
    out.fixed(11, line.getObservedTimestampEpochNanos());
  }

  /** Numbers and booleans are never secrets. */
  private static Object clean(boolean isSecret, Object value) {
    if (value instanceof Number || value instanceof Boolean) {
      return value;
    }
    if (isSecret) {
      return Secrets.HIDDEN;
    }
    if (value instanceof List<?> all) {
      return all.stream().map(one -> clean(false, one)).toList();
    }
    return Secrets.hide(String.valueOf(value), Pipeline.MAX_VALUE_LENGTH);
  }
}
