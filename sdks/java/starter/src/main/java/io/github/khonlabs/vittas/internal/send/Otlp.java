package io.github.khonlabs.vittas.internal.send;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.KeyValue;
import io.opentelemetry.api.common.Value;
import io.opentelemetry.api.common.ValueType;
import io.opentelemetry.api.trace.SpanContext;
import io.opentelemetry.sdk.common.InstrumentationScopeInfo;
import io.opentelemetry.sdk.resources.Resource;
import java.nio.ByteBuffer;
import java.util.Collection;
import java.util.List;
import java.util.function.BiConsumer;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Packs data the way every receiver of OpenTelemetry reads it. The numbers are those of the fields
 * in its <a href="https://github.com/open-telemetry/opentelemetry-proto">schema</a>.
 *
 * <p>The exporters of OpenTelemetry do the same, but they neither tell what has arrived nor keep
 * what has not.
 */
final class Otlp {

  private Otlp() {}

  /**
   * Packs one kind of data, which all have the same frame around them.
   *
   * @param scopeOf who made an item
   * @param write writes the fields of one item. When it fails, only that item is left out.
   */
  static <T> byte[] pack(
      Resource app,
      Collection<T> items,
      Function<T, InstrumentationScopeInfo> scopeOf,
      BiConsumer<Protobuf, T> write) {
    Protobuf out = new Protobuf();
    out.message(
        1,
        () -> {
          out.message(1, () -> attributes(out, 1, app.getAttributes()));
          items.stream()
              .collect(Collectors.groupingBy(scopeOf))
              .forEach((scope, made) -> out.message(2, () -> scope(out, scope, made, write)));
        });
    return out.toBytes();
  }

  private static <T> void scope(
      Protobuf out, InstrumentationScopeInfo scope, List<T> made, BiConsumer<Protobuf, T> write) {
    out.message(
        1,
        () -> {
          out.text(1, scope.getName());
          if (scope.getVersion() != null) {
            out.text(2, scope.getVersion());
          }
        });
    for (T item : made) {
      int before = out.size();
      Safely.run(() -> out.message(2, () -> write.accept(out, item)), () -> out.cutTo(before));
    }
  }

  static void attributes(Protobuf out, int field, Attributes attributes) {
    attributes.forEach((key, value) -> attribute(out, field, key.getKey(), value));
  }

  static void attribute(Protobuf out, int field, String name, Object value) {
    out.message(
        field,
        () -> {
          out.text(1, name);
          out.message(2, () -> value(out, value));
        });
  }

  /** Attributes have values of Java, and the lines of a log can have those of OpenTelemetry. */
  static void value(Protobuf out, Object value) {
    if (value instanceof Boolean yes) {
      out.number(2, yes ? 1 : 0);
    } else if (value instanceof Long number) {
      out.number(3, number);
    } else if (value instanceof Double number) {
      out.real(4, number);
    } else if (value instanceof List<?> all) {
      out.message(5, () -> all.forEach(one -> out.message(1, () -> value(out, one))));
    } else if (value instanceof KeyValue pair) {
      attribute(out, 1, pair.getKey(), pair.getValue());
    } else if (value instanceof Value<?> wrapped) {
      wrapped(out, wrapped);
    } else {
      out.text(1, String.valueOf(value));
    }
  }

  private static void wrapped(Protobuf out, Value<?> value) {
    if (value.getType() == ValueType.KEY_VALUE_LIST) {
      out.message(6, () -> ((List<?>) value.getValue()).forEach(pair -> value(out, pair)));
    } else if (value.getValue() instanceof ByteBuffer buffer) {
      byte[] copy = new byte[buffer.remaining()];
      buffer.duplicate().get(copy);
      out.bytes(7, copy);
    } else {
      value(out, value.getValue());
    }
  }

  /** The IDs of a span, whose fields have other numbers wherever they are. */
  static void ids(Protobuf out, int trace, int span, SpanContext context) {
    if (context.isValid()) {
      out.bytes(trace, context.getTraceIdBytes());
      out.bytes(span, context.getSpanIdBytes());
    }
  }
}
