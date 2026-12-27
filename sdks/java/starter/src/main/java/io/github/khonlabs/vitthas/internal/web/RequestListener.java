package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Tracing;
import jakarta.servlet.ServletRequestEvent;
import jakarta.servlet.ServletRequestListener;
import jakarta.servlet.http.HttpServletRequest;

/**
 * Starts and ends each request. The server calls it before the first filter, and after it has made
 * a page for an error that the app did not answer.
 */
record RequestListener(Routes routes) implements ServletRequestListener {

  @Override
  public void requestInitialized(ServletRequestEvent event) {
    Tracing tracing = Tracing.running();
    if (tracing != null
        && tracing.ownsSpans()
        && event.getServletRequest() instanceof HttpServletRequest request) {
      Safely.run(() -> Exchange.start(request));
    }
  }

  @Override
  public void requestDestroyed(ServletRequestEvent event) {
    Exchange exchange = Exchange.of(event.getServletRequest());
    if (exchange != null && !event.getServletRequest().isAsyncStarted()) {
      Safely.run(() -> exchange.end(routes));
    }
  }
}
