package io.github.khonlabs.vitthas.internal.spring;

import io.github.khonlabs.vitthas.internal.send.Sdk;
import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.type.AnnotatedTypeMetadata;

/** An app without an API key gets no bean of the SDK, and runs as if it were not there. */
public final class WhenMeasured implements Condition {

  @Override
  public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
    return Sdk.isPrepared();
  }
}
