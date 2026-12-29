package io.github.khonlabs.vittas.internal.core;

import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.SpanContext;
import io.opentelemetry.api.trace.TraceFlags;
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

  /** The name that every tool has agreed on. */
  private static final String TRACE = "traceparent";

  /** When a message was sent, in milliseconds since 1970. */
  private static final String SENT_AT = "vittas-sent-at";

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
  static Span receive(UnaryOperator<String> headers) {
    return Span.fromContext(
        W3CTraceContextPropagator.getInstance().extract(Context.root(), headers, GETTER));
  }

  /** Reads the headers of a message, which may have waited in a queue for a long time. */
  static Span receiveQueued(UnaryOperator<String> headers) {
    String sentAt = headers.apply(SENT_AT);
    if (sentAt != null && sentAt.matches("\\d{1,18}")) {
      long waited = System.currentTimeMillis() - Long.parseLong(sentAt);
      if (waited > MAX_WAIT.toMillis()) {
        return Span.getInvalid();
      }
    }
    return receive(headers);
  }

  /**
   * Lets whoever receives a request continue the trace of a step. An app that says itself which
   * trace a request belongs to is right.
   *
   * @param read gives the value of a header that the request already has, or nothing
   */
  public static void send(Step step, UnaryOperator<String> read, BiConsumer<String, String> write) {
    if (step != Step.NONE && read.apply(TRACE) == null) {
      send(step.asSpan, step, write);
    }
  }

  /**
   * Lets whoever handles a message continue the trace of this thread. A message that is passed on
   * can still have the headers that the SDK gave it before.
   */
  public static void sendQueued(UnaryOperator<String> read, BiConsumer<String, String> write) {
    if (read.apply(TRACE) == null || read.apply(SENT_AT) != null) {
      headers().forEach(write);
    }
  }

  private static void send(Span span, Step step, BiConsumer<String, String> header) {
    SpanContext known = span.getSpanContext();
    SpanContext sent =
        SpanContext.create(
            known.getTraceId(), known.getSpanId(), flagsOf(step), known.getTraceState());
    W3CTraceContextPropagator.getInstance()
        .inject(
            Context.root().with(Span.wrap(sent)),
            header,
            (headers, name, value) -> headers.accept(name, value));
  }

  /**
   * Whether the next service should record the trace. The SDK itself always does, but it must not
   * overrule what the OpenTelemetry of the app has decided, or whoever called the app. The next
   * service would record, and pay for, traces that nobody asked for. The other flags are about the
   * ID of the trace, which that OpenTelemetry has another one for, so only its decision counts.
   */
  private static TraceFlags flagsOf(Step step) {
    SpanContext own =
        Tracing.running().isOffered() ? SpanContext.getInvalid() : Span.current().getSpanContext();
    TraceFlags asked = step.entry() == null ? TraceFlags.getSampled() : step.entry().flags();
    if (!own.isValid()) {
      return asked;
    }
    int recorded = TraceFlags.getSampled().asByte();
    int others = asked.asByte() & ~recorded;
    return TraceFlags.fromByte((byte) (own.isSampled() ? others | recorded : others));
  }

  /**
   * What a message has to carry so that whoever handles it continues the trace of this thread.
   * Empty outside of a request or job.
   */
  public static Map<String, String> headers() {
    Map<String, String> headers = new TreeMap<>();
    if (Tracing.running() != null) {
      Safely.run(
          () -> send(Span.fromContext(Step.contextForSdk()), Step.currentForSdk(), headers::put));
    }
    if (!headers.isEmpty()) {
      headers.put(SENT_AT, String.valueOf(System.currentTimeMillis()));
    }
    return headers;
  }
}
