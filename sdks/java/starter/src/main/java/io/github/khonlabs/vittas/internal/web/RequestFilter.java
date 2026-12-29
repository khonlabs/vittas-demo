package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.opentelemetry.context.Scope;
import jakarta.servlet.AsyncEvent;
import jakarta.servlet.AsyncListener;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;

/** Connects the thread and the answer to the request. It is no step. */
record RequestFilter(Routes routes) implements Filter {

  @Override
  public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
      throws IOException, ServletException {
    Exchange exchange = Exchange.of(request);
    if (exchange == null) {
      chain.doFilter(request, response);
      return;
    }
    try {
      try (Scope ignored = Safely.get(exchange::activate, Scope.noop())) {
        chain.doFilter(
            request, Safely.get(() -> exchange.count((HttpServletResponse) response), response));
      }
    } catch (Throwable thrown) {
      exchange.escaped(thrown);
      if (request.getDispatcherType() == DispatcherType.REQUEST) {
        Safely.run(() -> Aftermath.begin(exchange));
      }
      throw thrown;
    } finally {
      Safely.run(() -> {
        if (request.isAsyncStarted()) {
          request.getAsyncContext().addListener(new EndOfAsync(exchange, routes));
        }
      });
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
