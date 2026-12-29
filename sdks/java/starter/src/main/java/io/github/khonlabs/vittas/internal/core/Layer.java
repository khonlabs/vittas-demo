package io.github.khonlabs.vittas.internal.core;

import io.opentelemetry.api.trace.SpanKind;
import java.util.Locale;

/** The common layers of every framework, in the order a request passes them. */
public enum Layer {
  /**
   * Vittas counts each server span as a request, and this layer also has steps, such as writing the
   * answer. So only {@link HttpRequest} makes a server span.
   */
  REQUEST(SpanKind.INTERNAL),
  JOB(SpanKind.CONSUMER),
  MIDDLEWARE(SpanKind.INTERNAL),
  GUARD(SpanKind.INTERNAL),
  PIPE(SpanKind.INTERNAL),
  HANDLER(SpanKind.INTERNAL),
  PROVIDER(SpanKind.INTERNAL),
  DB(SpanKind.CLIENT),
  EXTERNAL(SpanKind.CLIENT);

  final SpanKind kind;

  Layer(SpanKind kind) {
    this.kind = kind;
  }

  String id() {
    return name().toLowerCase(Locale.ROOT);
  }
}
