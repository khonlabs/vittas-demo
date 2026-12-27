package io.github.khonlabs.vitthas.internal.core;

import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.propagation.W3CTraceContextPropagator;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.propagation.TextMapGetter;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.BiConsumer;
import java.util.function.UnaryOperator;

/** Carries a trace from one service to the next in the headers of what they send each other. */
public final class Propagation {

  /** When a message was sent, in milliseconds since 1970. */
  public static final String SENT_AT = "vitthas-sent-at";

  /**
   * A trace with a longer gap in the middle says little about either end, so the job gets a trace
   * of its own.
   */
  private static final Duration MAX_WAIT = Duration.ofMinutes(1);

  private static final TextMapGetter<UnaryOperator<String>> GETTER =
      new TextMapGetter<>() {
        @Override
        public Iterable<String> keys(UnaryOperator<String> headers) {
          return List.of();
        }

        @Override
        public String get(UnaryOperator<String> headers, String name) {
          return headers == null ? null : headers.apply(name);
        }
      };

  private Propagation() {}

  /** Reads the headers of a request. {@code headers} gives the value of one, or nothing. */
  static Context receive(UnaryOperator<String> headers) {
    return W3CTraceContextPropagator.getInstance().extract(Context.root(), headers, GETTER);
  }

  /** Reads the headers of a message, which may have waited in a queue for a long time. */
  static Context receiveQueued(UnaryOperator<String> headers) {
    String sentAt = headers.apply(SENT_AT);
    if (sentAt != null && sentAt.matches("\\d{1,18}")) {
      long waited = System.currentTimeMillis() - Long.parseLong(sentAt);
      if (waited > MAX_WAIT.toMillis()) {
        return Context.root();
      }
    }
    return receive(headers);
  }

  /** Gives each header that lets whoever receives a request continue the trace of a step. */
  public static void send(Step step, BiConsumer<String, String> header) {
    send(step.contextIn(Context.current()), header);
  }

  private static void send(Context context, BiConsumer<String, String> header) {
    Span span = Span.fromContextOrNull(context);
    if (Tracing.running() != null && span != null && span.isRecording()) {
      W3CTraceContextPropagator.getInstance()
          .inject(context, header, (headers, name, value) -> headers.accept(name, value));
    }
  }

  /**
   * What a message has to carry so that whoever handles it continues the trace of this thread.
   * Empty outside of a request or job.
   */
  public static Map<String, String> headers() {
    Map<String, String> headers = new TreeMap<>();
    Safely.run(() -> send(Context.current(), headers::put));
    if (!headers.isEmpty()) {
      headers.put(SENT_AT, String.valueOf(System.currentTimeMillis()));
    }
    return headers;
  }
}
