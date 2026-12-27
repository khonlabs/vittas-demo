package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Passage;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.FilterConfig;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import java.io.IOException;

/**
 * A filter of the app or of a library, with a step for what it does before and after the others.
 */
record TracedFilter(Filter filter, StepOptions options) implements Filter {

  @Override
  public void init(FilterConfig config) throws ServletException {
    filter.init(config);
  }

  @Override
  public void destroy() {
    filter.destroy();
  }

  @Override
  public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
      throws IOException, ServletException {
    Exchange exchange = Exchange.of(request);
    Passage passage = exchange == null ? null : exchange.enter(optionsFor(request));
    if (passage == null) {
      filter.doFilter(request, response, chain);
      return;
    }
    try {
      filter.doFilter(request, response, new PassingChain(chain, passage));
      passage.leave(null);
    } catch (Throwable thrown) {
      passage.leave(thrown);
      throw thrown;
    }
  }

  /** Many filters only look at a request once, and do nothing when it comes back to them. */
  private StepOptions optionsFor(ServletRequest request) {
    return request.getDispatcherType() == DispatcherType.REQUEST ? options : options.lazy();
  }

  private record PassingChain(FilterChain chain, Passage passage) implements FilterChain {

    @Override
    public void doFilter(ServletRequest request, ServletResponse response)
        throws IOException, ServletException {
      passage.goOn();
      try {
        chain.doFilter(request, response);
        passage.comeBack(null);
      } catch (Throwable thrown) {
        passage.comeBack(thrown);
        throw thrown;
      }
    }
  }
}
