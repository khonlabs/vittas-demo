package io.github.khonlabs.vittas.internal.web;

import io.github.khonlabs.vittas.internal.core.Layer;
import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.core.StepOptions;
import io.github.khonlabs.vittas.internal.spring.Fields;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.security.web.FilterChainProxy.FilterChainDecorator;
import org.springframework.security.web.FilterChainProxy.VirtualFilterChainDecorator;
import org.springframework.security.web.debug.DebugFilter;

/**
 * Measures each filter of Spring Security, which has its own list of them inside a single filter of
 * the server.
 */
record SecuritySteps(WebNames names) {

  void trace(Filter filter) {
    if (!(innermost(filter) instanceof FilterChainProxy proxy)) {
      return;
    }
    FilterChainDecorator present =
        Fields.read(proxy, "filterChainDecorator", FilterChainDecorator.class);
    if (present != null && !(present instanceof TracedDecorator)) {
      proxy.setFilterChainDecorator(new TracedDecorator(present, names));
    }
  }

  /**
   * Spring Security puts its filter into others of the same class, more than once, and only the
   * innermost has the filters and what the app or Actuator put around them.
   */
  private static Filter innermost(Filter filter) {
    Filter inner =
        filter instanceof DebugFilter debug
            ? debug.getFilterChainProxy()
            : Fields.read(filter, "springSecurityFilterChain", Filter.class);
    return inner == null ? filter : innermost(inner);
  }

  /** Spring Security asks it for the filters of every request. */
  private static final class TracedDecorator implements FilterChainDecorator {

    private static final FilterChainDecorator PLAIN = new VirtualFilterChainDecorator();

    private final FilterChainDecorator present;
    private final WebNames names;
    private final Map<Filter, TracedFilter> known = new ConcurrentHashMap<>();

    TracedDecorator(FilterChainDecorator present, WebNames names) {
      this.present = present;
      this.names = names;
    }

    @Override
    public FilterChain decorate(FilterChain original) {
      return present.decorate(original);
    }

    @Override
    public FilterChain decorate(FilterChain original, List<Filter> filters) {
      if (present instanceof VirtualFilterChainDecorator) {
        return PLAIN.decorate(
            original,
            Safely.get(() -> filters.stream().<Filter>map(this::trace).toList(), filters));
      }
      // Actuator names its metrics after the class of each filter, so it has to see the real ones
      FilterChain made = present.decorate(original, filters);
      return Safely.get(() -> around(made, filters), made);
    }

    @SuppressWarnings("unchecked")
    private FilterChain around(FilterChain made, List<Filter> filters) {
      FilterChain last = Fields.read(made, "originalChain", FilterChain.class);
      List<Filter> wrapped = Fields.read(made, "additionalFilters", List.class);
      if (last == null || wrapped == null || wrapped.size() != filters.size()) {
        return made;
      }
      Filter[] traced = new Filter[filters.size()];
      for (int index = 0; index < traced.length; index++) {
        TracedFilter described = trace(filters.get(index));
        traced[index] =
            new TracedFilter(wrapped.get(index), described.options(), described.afterwards());
      }
      return PLAIN.decorate(last, List.of(traced));
    }

    private TracedFilter trace(Filter filter) {
      return known.computeIfAbsent(
          filter,
          unknown -> {
            StepOptions options =
                names.describe(unknown.getClass(), "filter", Layer.GUARD, "Spring Security filter");
            return new TracedFilter(unknown, options);
          });
    }
  }
}
