package io.github.khonlabs.vittas.internal.send;

import static java.util.stream.Collectors.joining;
import static java.util.stream.Collectors.toUnmodifiableSet;

import io.github.khonlabs.vittas.internal.clean.Address;
import io.github.khonlabs.vittas.internal.clean.Message;
import io.github.khonlabs.vittas.internal.clean.Sql;
import io.github.khonlabs.vittas.internal.core.Names;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.sdk.trace.data.DelegatingSpanData;
import io.opentelemetry.sdk.trace.data.EventData;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.data.StatusData;
import java.net.URI;
import java.util.Collection;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Stream;

/**
 * Gives spans of other instrumentation the same shape as the steps of the SDK, without personal
 * data.
 */
final class CleanedSpan extends DelegatingSpanData {

  /** Everything else is dropped, such as IP, user agent and query string. */
  private static final Set<String> ALLOWED =
      Stream.concat(
              Stream.of(
                      Names.DATABASE,
                      Names.OPERATION,
                      Names.QUERY,
                      Names.DATABASE_SYSTEM,
                      Names.ERROR_TYPE,
                      Names.REQUEST_SIZE,
                      Names.METHOD,
                      Names.RESPONSE_SIZE,
                      Names.STATUS,
                      Names.ROUTE,
                      Names.SERVER,
                      Names.PORT,
                      Names.URL,
                      Names.PATH,
                      Names.SCHEME)
                  .map(AttributeKey::getKey),
              Stream.of(
                  "db.response.status_code", "graphql.operation.name", "graphql.operation.type"))
          .collect(toUnmodifiableSet());

  private final String name;
  private final Attributes attributes;
  private final List<EventData> events;
  private final StatusData status;

  private CleanedSpan(SpanData span, String name, Attributes attributes) {
    super(span);
    this.name = name;
    this.attributes = attributes;
    this.events = span.getEvents().stream().map(CleanedSpan::clean).toList();
    this.status =
        StatusData.create(
            span.getStatus().getStatusCode(), Message.clean(span.getStatus().getDescription()));
  }

  static List<SpanData> cleanAll(Collection<SpanData> spans) {
    return spans.stream().map(CleanedSpan::clean).filter(Objects::nonNull).toList();
  }

  /**
   * Libraries that measure other libraries. Spans that the app makes itself are sent as they are.
   */
  private static boolean isInstrumented(SpanData span) {
    return span.getInstrumentationScopeInfo().getName().startsWith("io.opentelemetry.");
  }

  private static SpanData clean(SpanData span) {
    if (!isInstrumented(span)) {
      return span;
    }
    Attributes given = span.getAttributes();
    AttributesBuilder kept = given.toBuilder();
    kept.removeIf(key -> !ALLOWED.contains(key.getKey()));
    boolean isRequest = span.getKind() == SpanKind.SERVER;
    kept.put(
        Names.NATIVE, isRequest ? "HTTP request" : span.getInstrumentationScopeInfo().getName());
    String name = span.getName();
    String url = given.get(Names.URL);
    if (url != null) {
      try {
        Address address = Address.of(URI.create(url));
        name = given.get(Names.METHOD) + " " + address.target();
        kept.put(Names.URL, address.url());
      } catch (IllegalArgumentException notAnAddress) {
        // Not sent, instead of sending it as it is
        return null;
      }
    }
    String path = given.get(Names.PATH);
    if (path != null) {
      kept.put(Names.PATH, Address.shapeOf(path));
    }
    String query = given.get(Names.QUERY);
    if (query != null) {
      String system = Objects.requireNonNullElse(given.get(Names.DATABASE_SYSTEM), "");
      String cleaned = Sql.clean(query, system);
      name = Sql.summaryOf(cleaned);
      kept.put(Names.QUERY, cleaned);
    }
    return new CleanedSpan(span, name, kept.build());
  }

  /** What Java prints for an exception repeats the messages of all its causes. */
  private static EventData clean(EventData event) {
    if (!event.getName().equals("exception")) {
      return event;
    }
    Attributes given = event.getAttributes();
    String type = Objects.requireNonNullElse(given.get(Names.EXCEPTION_TYPE), "");
    String message =
        Message.clean(Objects.requireNonNullElse(given.get(Names.EXCEPTION_MESSAGE), ""));
    String frames =
        Objects.requireNonNullElse(given.get(Names.EXCEPTION_STACK), "")
            .lines()
            .filter(line -> line.startsWith("\tat "))
            .collect(joining("\n"));
    Attributes cleaned =
        Attributes.of(
            Names.EXCEPTION_TYPE, type,
            Names.EXCEPTION_MESSAGE, message,
            Names.EXCEPTION_STACK, type + ": " + message + "\n" + frames);
    return EventData.create(event.getEpochNanos(), event.getName(), cleaned);
  }

  @Override
  public String getName() {
    return name;
  }

  @Override
  public Attributes getAttributes() {
    return attributes;
  }

  @Override
  public List<EventData> getEvents() {
    return events;
  }

  @Override
  public StatusData getStatus() {
    return status;
  }
}
