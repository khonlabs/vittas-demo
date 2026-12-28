package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.clean.Message;
import io.github.khonlabs.vittas.internal.clean.Secrets;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.api.common.Value;
import io.opentelemetry.api.logs.Severity;
import io.opentelemetry.api.trace.SpanContext;
import io.opentelemetry.sdk.common.InstrumentationScopeInfo;
import io.opentelemetry.sdk.logs.data.LogRecordData;
import io.opentelemetry.sdk.resources.Resource;
import java.util.List;

/**
 * A line of a log without the secrets in it, also when a logger sends it to OpenTelemetry itself.
 */
record CleanedLog(LogRecordData line, Value<?> body, Attributes attributes)
    implements LogRecordData {

  static LogRecordData clean(LogRecordData line) {
    Value<?> body = line.getBodyValue();
    return new CleanedLog(
        line,
        body == null ? null : Value.of(Secrets.hide(body.asString(), Message.MAX_LENGTH)),
        cleanAttributes(line.getAttributes()));
  }

  private static Attributes cleanAttributes(Attributes attributes) {
    AttributesBuilder cleaned = Attributes.builder();
    attributes.forEach((key, value) -> put(cleaned, key, value));
    return cleaned.build();
  }

  /** Numbers and booleans are never secrets. */
  @SuppressWarnings("unchecked") // The type of the key says what the value is
  private static void put(AttributesBuilder cleaned, AttributeKey<?> key, Object value) {
    boolean isSecret = Secrets.isSecret(key.getKey());
    switch (key.getType()) {
      case STRING ->
          cleaned.put(key.getKey(), isSecret ? Secrets.HIDDEN : cleanValue((String) value));
      case STRING_ARRAY ->
          cleaned.put(
              (AttributeKey<List<String>>) key,
              ((List<String>) value)
                  .stream().map(text -> isSecret ? Secrets.HIDDEN : cleanValue(text)).toList());
      default -> {
        if (!isSecret || value instanceof Number || value instanceof Boolean) {
          cleaned.put((AttributeKey<Object>) key, value);
        }
      }
    }
  }

  private static String cleanValue(String value) {
    return Secrets.hide(value, Pipeline.MAX_VALUE_LENGTH);
  }

  @Override
  public Value<?> getBodyValue() {
    return body;
  }

  @Override
  @SuppressWarnings("deprecation") // The interface still asks for it
  public io.opentelemetry.sdk.logs.data.Body getBody() {
    return io.opentelemetry.sdk.logs.data.Body.string(body == null ? "" : body.asString());
  }

  @Override
  public Attributes getAttributes() {
    return attributes;
  }

  @Override
  public int getTotalAttributeCount() {
    return line.getTotalAttributeCount();
  }

  @Override
  public Resource getResource() {
    return line.getResource();
  }

  @Override
  public InstrumentationScopeInfo getInstrumentationScopeInfo() {
    return line.getInstrumentationScopeInfo();
  }

  @Override
  public long getTimestampEpochNanos() {
    return line.getTimestampEpochNanos();
  }

  @Override
  public long getObservedTimestampEpochNanos() {
    return line.getObservedTimestampEpochNanos();
  }

  @Override
  public SpanContext getSpanContext() {
    return line.getSpanContext();
  }

  @Override
  public Severity getSeverity() {
    return line.getSeverity();
  }

  @Override
  public String getSeverityText() {
    return line.getSeverityText();
  }
}
