package io.github.khonlabs.vittas.internal.core;

import static org.assertj.core.api.Assertions.assertThat;

import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.context.Context;
import io.opentelemetry.context.Scope;
import io.opentelemetry.sdk.trace.SdkTracerProvider;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Work that a request leaves behind, such as a thread that polls. */
class LeftoverTest {

  private final Tracer tracer = SdkTracerProvider.builder().build().get("test");
  private Tracing before;
  private Step request;

  @BeforeEach
  void startRequest() {
    before = Tracing.running();
    Tracing.start(new Tracing("spring", tracer, true));
    request = Step.startEntry(StepOptions.of("GET /", Layer.REQUEST, ""), Span.getInvalid());
  }

  @AfterEach
  void goBack() {
    Tracing.start(before);
  }

  private void endRequest() {
    request.entry().decide(Outcome.SUCCEEDED);
    request.finish(false);
  }

  private static Step start(String name) {
    return Step.start(StepOptions.of(name, Layer.PROVIDER, ""));
  }

  @Test
  void whatStartsSoonAfterARequestBelongsToItAndLaterWorkDoesNot() {
    try (Scope ignored = request.activate()) {
      endRequest();
      assertThat(start("soon after")).isNotSameAs(Step.NONE);

      request.entry().letPass(6, TimeUnit.SECONDS);
      assertThat(start("a later round")).isSameAs(Step.NONE);
      assertThat(Step.isInside()).isFalse();
      assertThat(Span.fromContext(Step.contextForSdk()).getSpanContext().isValid()).isFalse();
      assertThat(tracer.spanBuilder("span of the app").startSpan())
          .extracting(span -> span.getSpanContext().getTraceId())
          .isNotEqualTo(request.span().getSpanContext().getTraceId());
    }
  }

  @Test
  void aStepThatIsStillGoingOnIsFollowedForTenMinutes() {
    try (Scope ignored = request.activate()) {
      endRequest();
      Step report = start("report");
      request.entry().letPass(60, TimeUnit.SECONDS);
      assertThat(Step.isInside()).isFalse();

      try (Scope inside = report.activate()) {
        Step query = start("query");
        assertThat(query).isNotSameAs(Step.NONE);
        query.end();
        // Also what runs in a step that has ended, when one around it has not
        assertThat(Step.in(query.contextIn(Context.root()))).isSameAs(query);

        request.entry().letPass(541, TimeUnit.SECONDS);
        assertThat(start("another query")).isSameAs(Step.NONE);
      }
    }
  }

  @Test
  void aLineOfTheLogDoesNotGoUnderASpanThatTheAppLeftOpenInAnOldRequest() {
    try (Scope ignored = request.activate();
        Scope app = tracer.spanBuilder("polls").startSpan().makeCurrent()) {
      endRequest();
      request.entry().letPass(6, TimeUnit.SECONDS);

      assertThat(Step.contextForSdk()).isSameAs(Context.root());
    }
  }

  @Test
  void aRequestThatIsStillOpenHasNoLimit() {
    try (Scope ignored = request.activate()) {
      request.entry().accept();
      request.entry().letPass(2, TimeUnit.HOURS);

      assertThat(start("message")).isNotSameAs(Step.NONE);
    }
  }
}
