package io.github.khonlabs.vitthas.internal.web;

import io.opentelemetry.context.Scope;

/**
 * Tomcat writes about an exception to its log after the last filter. This makes that line belong to
 * the request, until the server says that the request has ended.
 */
final class Aftermath {

  private static final ThreadLocal<Scope> OPEN = new ThreadLocal<>();

  private Aftermath() {}

  static void begin(Exchange exchange) {
    end();
    OPEN.set(exchange.activate());
  }

  static void end() {
    Scope open = OPEN.get();
    if (open != null) {
      OPEN.remove();
      open.close();
    }
  }
}
