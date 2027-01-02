package io.github.khonlabs.vittas.internal.send;

import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.sdk.logs.data.LogRecordData;
import io.opentelemetry.sdk.trace.data.EventData;
import io.opentelemetry.sdk.trace.data.SpanData;
import java.util.List;

/** About how many letters something keeps in memory while it waits to be sent. */
final class Weight {

  /** What a span, an event or a line has besides its texts. */
  private static final int FRAME = 200;

  /** A number, or what is around a text. */
  private static final int VALUE = 8;

  private Weight() {}

  static int of(SpanData span) {
    int weight = FRAME + of(span.getAttributes());
    for (EventData event : span.getEvents()) {
      weight += FRAME + of(event.getAttributes());
    }
    return weight;
  }

  static int of(LogRecordData line) {
    return FRAME + of(line.getBodyValue()) + of(line.getAttributes());
  }

  private static int of(Attributes attributes) {
    int[] weight = {0};
    attributes.forEach((key, value) -> weight[0] += of(value));
    return weight[0];
  }

  private static int of(Object value) {
    if (value instanceof String text) {
      return VALUE + text.length();
    }
    if (value instanceof List<?> all) {
      return VALUE + all.stream().mapToInt(Weight::of).sum();
    }
    if (value instanceof io.opentelemetry.api.common.Value<?> wrapped) {
      return of(wrapped.getValue());
    }
    return VALUE;
  }
}
