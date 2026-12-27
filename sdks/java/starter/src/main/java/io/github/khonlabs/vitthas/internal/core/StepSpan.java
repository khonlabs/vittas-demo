package io.github.khonlabs.vitthas.internal.core;

import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.SpanContext;
import io.opentelemetry.api.trace.StatusCode;
import java.util.concurrent.TimeUnit;

/** Stands for the span of a step until someone needs it. The step itself decides when it ends. */
record StepSpan(Step step) implements Span {

  @Override
  public SpanContext getSpanContext() {
    return step.span().getSpanContext();
  }

  @Override
  public boolean isRecording() {
    return true;
  }

  @Override
  public <T> Span setAttribute(AttributeKey<T> key, T value) {
    step.span().setAttribute(key, value);
    return this;
  }

  @Override
  public Span addEvent(String name, Attributes attributes) {
    step.span().addEvent(name, attributes);
    return this;
  }

  @Override
  public Span addEvent(String name, Attributes attributes, long timestamp, TimeUnit unit) {
    step.span().addEvent(name, attributes, timestamp, unit);
    return this;
  }

  @Override
  public Span addLink(SpanContext link, Attributes attributes) {
    step.span().addLink(link, attributes);
    return this;
  }

  @Override
  public Span setStatus(StatusCode code, String description) {
    step.span().setStatus(code, description);
    return this;
  }

  @Override
  public Span recordException(Throwable thrown, Attributes attributes) {
    step.span().recordException(thrown, attributes);
    return this;
  }

  @Override
  public Span updateName(String name) {
    step.span().updateName(name);
    return this;
  }

  @Override
  public void end() {}

  @Override
  public void end(long timestamp, TimeUnit unit) {}
}
