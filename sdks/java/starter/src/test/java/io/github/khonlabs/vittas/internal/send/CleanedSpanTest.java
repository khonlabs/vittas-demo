package io.github.khonlabs.vittas.internal.send;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.khonlabs.vittas.internal.core.Names;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.sdk.trace.ReadableSpan;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import io.opentelemetry.sdk.trace.data.SpanData;
import java.sql.SQLException;
import java.util.List;
import org.junit.jupiter.api.Test;

class CleanedSpanTest {

  @Test
  void spansOfOtherInstrumentationKeepValuesInTheApp() {
    SQLException taken =
        new SQLException(
            "ERROR: duplicate key value\n  Detail: Key (email)=(ada@example.com) already exists.");
    Span query =
        SdkTracerProvider.builder()
            .build()
            .get("io.opentelemetry.jdbc")
            .spanBuilder("INSERT shop.members")
            .setAttribute("db.query.text", "INSERT INTO members VALUES ('ada@example.com')")
            .setAttribute("db.query.parameter.0", "ada@example.com")
            .setAttribute("url.path", "/members/ada@example.com")
            .startSpan();
    query.recordException(new IllegalStateException("Could not save ada@example.com", taken));
    query.setStatus(StatusCode.ERROR, taken.getMessage());
    query.end();

    SpanData sent = CleanedSpan.cleanAll(List.of(((ReadableSpan) query).toSpanData())).get(0);

    assertThat(sent.getName()).isEqualTo("INSERT members");
    assertThat(sent.getAttributes().asMap())
        .containsEntry(Names.QUERY, "INSERT INTO members VALUES (?)")
        .containsEntry(Names.PATH, "/members/:id")
        .hasSize(3);
    assertThat(sent.getStatus().getDescription()).isEqualTo("ERROR: duplicate key value");
    Attributes exception = sent.getEvents().get(0).getAttributes();
    assertThat(exception.get(Names.EXCEPTION_STACK))
        .contains("\n\tat " + getClass().getName())
        .doesNotContain("Detail");
  }
}
