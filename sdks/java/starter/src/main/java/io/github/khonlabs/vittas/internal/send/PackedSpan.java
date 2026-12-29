package io.github.khonlabs.vittas.internal.send;

import io.opentelemetry.sdk.trace.ReadableSpan;
import io.opentelemetry.sdk.trace.data.SpanData;

/** Writes one span. */
final class PackedSpan {

  private PackedSpan() {}

  static void write(Protobuf out, ReadableSpan ended) {
    SpanData span = CleanedSpan.clean(ended.toSpanData());
    Otlp.ids(out, 1, 2, span.getSpanContext());
    if (span.getParentSpanContext().isValid()) {
      out.bytes(4, span.getParentSpanContext().getSpanIdBytes());
    }
    out.text(5, span.getName());
    out.number(
        6,
        switch (span.getKind()) {
          case INTERNAL -> 1;
          case SERVER -> 2;
          case CLIENT -> 3;
          case PRODUCER -> 4;
          case CONSUMER -> 5;
        });
    out.fixed(7, span.getStartEpochNanos());
    out.fixed(8, span.getEndEpochNanos());
    Otlp.attributes(out, 9, span.getAttributes());
    span.getEvents()
        .forEach(event ->
            out.message(
                11,
                () -> {
                  out.fixed(1, event.getEpochNanos());
                  out.text(2, event.getName());
                  Otlp.attributes(out, 3, event.getAttributes());
                }));
    span.getLinks()
        .forEach(link ->
            out.message(
                13,
                () -> {
                  Otlp.ids(out, 1, 2, link.getSpanContext());
                  Otlp.attributes(out, 4, link.getAttributes());
                }));
    out.message(
        15,
        () -> {
          out.text(2, span.getStatus().getDescription());
          out.number(
              3,
              switch (span.getStatus().getStatusCode()) {
                case UNSET -> 0;
                case OK -> 1;
                case ERROR -> 2;
              });
        });
  }
}
