package io.github.khonlabs.vitthas.internal.core;

import io.github.khonlabs.vitthas.internal.clean.Address;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.common.AttributesBuilder;
import io.opentelemetry.api.trace.StatusCode;
import java.net.URI;

/** Requests that the app sends to other services. */
public final class Outgoing {

  private Outgoing() {}

  /**
   * @param client the library that sends it, such as {@code RestClient}
   */
  public static StepOptions describe(String method, URI uri, String client) {
    Address address = Address.of(uri);
    AttributesBuilder attributes =
        Attributes.builder().put(Names.METHOD, method).put(Names.URL, address.url());
    if (uri.getHost() != null) {
      attributes.put(Names.SERVER, uri.getHost());
    }
    if (uri.getPort() > 0) {
      attributes.put(Names.PORT, uri.getPort());
    }
    return StepOptions.of(method + " " + address.target(), Layer.EXTERNAL, client)
        .with(attributes.build());
  }

  public static void answered(Step step, int status) {
    step.describe(Names.STATUS, (long) status);
    if (status >= 400 && step != Step.NONE) {
      step.describe(Names.ERROR_TYPE, String.valueOf(status));
      Safely.run(() -> step.span().setStatus(StatusCode.ERROR));
    }
  }
}
