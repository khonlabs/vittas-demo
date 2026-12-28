package io.github.khonlabs.vittas.internal.logs;

import io.github.khonlabs.vittas.internal.clean.Message;
import io.github.khonlabs.vittas.internal.clean.Secrets;
import io.github.khonlabs.vittas.internal.core.Failure;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.Tracing;
import io.github.khonlabs.vittas.internal.send.Sdk;
import io.opentelemetry.api.OpenTelemetry;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.api.logs.LogRecordBuilder;
import io.opentelemetry.api.logs.Severity;
import io.opentelemetry.context.Context;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * One line that the app wrote to its log.
 *
 * @param at milliseconds since 1970
 * @param logger who wrote it, such as {@code shop.OrderService}
 * @param values that the app logged next to the message
 * @param thrown the exception that the line is about, or nothing
 */
record LogLine(
    long at,
    Severity severity,
    String message,
    String logger,
    Map<String, ?> values,
    Throwable thrown) {

  /** An app that writes more than this while it starts only sends the first ones of them. */
  private static final int MAX_EARLY = 1_000;

  private static final AtomicInteger EARLY = new AtomicInteger();

  void send() {
    Safely.run(() -> {
      OpenTelemetry telemetry = Sdk.telemetry();
      if (telemetry != null) {
        sendTo(telemetry);
      } else if (EARLY.getAndIncrement() < MAX_EARLY) {
        Sdk.whenStarted(this::sendTo);
      }
    });
  }

  private void sendTo(OpenTelemetry telemetry) {
    // Many lines wait while the receiver is gone, and the rest of a very long one is not sent
    // anyway
    String text = message == null ? "" : Secrets.cut(message.strip(), 2 * Message.MAX_LENGTH);
    // An app that uses OpenTelemetry by itself decides about its logs as well
    if (!Tracing.running().ownsSpans() || text.isEmpty() && thrown == null) {
      return;
    }
    LogRecordBuilder line =
        telemetry
            .getLogsBridge()
            .get(logger)
            .logRecordBuilder()
            .setContext(Context.current())
            .setTimestamp(at, TimeUnit.MILLISECONDS)
            .setSeverity(severity)
            .setSeverityText(severity.name().toLowerCase(Locale.ROOT))
            .setBody(text)
            .setAllAttributes(attributes());
    if (thrown != null) {
      line.setAllAttributes(Failure.describe(thrown));
    }
    line.emit();
  }

  private Attributes attributes() {
    AttributesBuilder attributes = Attributes.builder();
    values.forEach((name, value) -> {
      if (value instanceof Boolean yes) {
        attributes.put(name, yes);
      } else if (value instanceof Double || value instanceof Float) {
        attributes.put(name, ((Number) value).doubleValue());
      } else if (value instanceof Number number) {
        attributes.put(name, number.longValue());
      } else {
        attributes.put(name, String.valueOf(value));
      }
    });
    return attributes.build();
  }
}
