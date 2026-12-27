package io.github.khonlabs.vitthas.internal.send;

import static java.util.stream.Collectors.toUnmodifiableSet;

import io.github.khonlabs.vitthas.internal.clean.Address;
import io.github.khonlabs.vitthas.internal.clean.Sql;
import io.github.khonlabs.vitthas.internal.core.Names;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.sdk.trace.data.DelegatingSpanData;
import io.opentelemetry.sdk.trace.data.SpanData;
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

  private CleanedSpan(SpanData span, String name, Attributes attributes) {
    super(span);
    this.name = name;
    this.attributes = attributes;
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
    String query = given.get(Names.QUERY);
    if (query != null) {
      String system = Objects.requireNonNullElse(given.get(Names.DATABASE_SYSTEM), "");
      String cleaned = Sql.clean(query, system);
      name = Sql.summaryOf(cleaned);
      kept.put(Names.QUERY, cleaned);
    }
    return new CleanedSpan(span, name, kept.build());
  }

  @Override
  public String getName() {
    return name;
  }

  @Override
  public Attributes getAttributes() {
    return attributes;
  }
}
