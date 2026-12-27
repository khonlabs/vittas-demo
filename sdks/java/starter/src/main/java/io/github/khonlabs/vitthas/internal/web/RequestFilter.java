package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Tracing;
import io.opentelemetry.context.Scope;
import jakarta.servlet.AsyncEvent;
import jakarta.servlet.AsyncListener;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;

/**
 * Connects the thread and the answer to the request. It is no step.
 *
 * @param isLate for an app that measures its requests with OpenTelemetry by itself. Then the
 *     request starts and ends inside the filter that does so, which has to come before this one.
 */
record RequestFilter(Routes routes, boolean isLate) implements Filter {

  @Override
  public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
      throws IOException, ServletException {
    Tracing tracing = Tracing.running();
    if (tracing == null || tracing.ownsSpans() == isLate) {
      chain.doFilter(request, response);
      return;
    }
    if (isLate) {
      Safely.run(() -> Exchange.start((HttpServletRequest) request));
    }
    Exchange exchange = Exchange.of(request);
    if (exchange == null) {
      chain.doFilter(request, response);
      return;
    }
    try {
      try (Scope ignored = exchange.activate()) {
        chain.doFilter(request, exchange.count((HttpServletResponse) response));
      }
    } catch (Throwable thrown) {
      exchange.escaped(thrown);
      if (!isLate && request.getDispatcherType() == DispatcherType.REQUEST) {
        Safely.run(() -> Aftermath.begin(exchange));
      }
      throw thrown;
    } finally {
      Safely.run(() -> leave(request, exchange));
    }
  }

  private void leave(ServletRequest request, Exchange exchange) {
    if (request.isAsyncStarted()) {
      request.getAsyncContext().addListener(new EndOfAsync(exchange, routes));
    } else if (isLate) {
      exchange.end(routes);
    }
  }

  /** The app goes on with the request on other threads. */
  private record EndOfAsync(Exchange exchange, Routes routes) implements AsyncListener {

    @Override
    public void onComplete(AsyncEvent event) {
      Safely.run(() -> exchange.end(routes));
    }

    /** A new round forgets the listeners of the one before it. */
    @Override
    public void onStartAsync(AsyncEvent event) {
      event.getAsyncContext().addListener(this);
    }

    @Override
    public void onTimeout(AsyncEvent event) {}

    @Override
    public void onError(AsyncEvent event) {
      exchange.threw(event.getThrowable());
    }
  }
}
