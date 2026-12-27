package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.github.khonlabs.vitthas.internal.spring.Fields;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.ListableBeanFactory;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.security.web.FilterChainProxy.FilterChainDecorator;
import org.springframework.security.web.FilterChainProxy.VirtualFilterChainDecorator;
import org.springframework.security.web.debug.DebugFilter;

/**
 * Measures each filter of Spring Security, which has its own list of them inside a single filter of
 * the server.
 */
record SecuritySteps(ListableBeanFactory beans, WebNames names)
    implements SmartInitializingSingleton {

  @Override
  public void afterSingletonsInstantiated() {
    Safely.run(() -> beans.getBeansOfType(Filter.class).values().forEach(this::trace));
  }

  private void trace(Filter filter) {
    Filter shown = filter instanceof DebugFilter debug ? debug.getFilterChainProxy() : filter;
    if (!(shown instanceof FilterChainProxy proxy)) {
      return;
    }
    // Spring Security puts its proxy into another one that reads and changes only this one
    FilterChainProxy inner =
        Fields.read(proxy, "springSecurityFilterChain", FilterChainProxy.class);
    FilterChainProxy real = inner == null ? proxy : inner;
    FilterChainDecorator present =
        Fields.read(real, "filterChainDecorator", FilterChainDecorator.class);
    if (present != null && !(present instanceof TracedDecorator)) {
      real.setFilterChainDecorator(new TracedDecorator(present, names, new ConcurrentHashMap<>()));
    }
  }

  /** Spring Security asks it for the filters of every request. */
  private record TracedDecorator(
      FilterChainDecorator present, WebNames names, Map<Filter, StepOptions> descriptions)
      implements FilterChainDecorator {

    private static final FilterChainDecorator PLAIN = new VirtualFilterChainDecorator();

    @Override
    public FilterChain decorate(FilterChain original) {
      return present.decorate(original);
    }

    @Override
    public FilterChain decorate(FilterChain original, List<Filter> filters) {
      if (present instanceof VirtualFilterChainDecorator) {
        return PLAIN.decorate(original, trace(filters, filters));
      }
      // Actuator names its metrics after the class of each filter, so it has to see the real ones
      FilterChain made = present.decorate(original, filters);
      return Safely.get(() -> around(made, filters), made);
    }

    @SuppressWarnings("unchecked")
    private FilterChain around(FilterChain made, List<Filter> filters) {
      FilterChain last = Fields.read(made, "originalChain", FilterChain.class);
      List<Filter> wrapped = Fields.read(made, "additionalFilters", List.class);
      boolean isKnown = last != null && wrapped != null && wrapped.size() == filters.size();
      return isKnown ? PLAIN.decorate(last, trace(wrapped, filters)) : made;
    }

    /**
     * @param originals what the filters are called after
     */
    private List<Filter> trace(List<Filter> filters, List<Filter> originals) {
      Filter[] traced = new Filter[filters.size()];
      for (int index = 0; index < traced.length; index++) {
        StepOptions options = descriptions.computeIfAbsent(originals.get(index), this::describe);
        traced[index] = new TracedFilter(filters.get(index), options);
      }
      return List.of(traced);
    }

    private StepOptions describe(Filter filter) {
      return names.describe(filter.getClass(), "filter", Layer.GUARD, "Spring Security filter");
    }
  }
}
