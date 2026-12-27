package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.spring.Fields;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterRegistration;
import jakarta.servlet.ServletContext;
import jakarta.servlet.ServletContextEvent;
import jakarta.servlet.ServletContextListener;
import java.lang.reflect.Method;
import java.util.EnumSet;
import java.util.stream.Stream;
import org.springframework.boot.web.servlet.ServletContextInitializer;
import org.springframework.core.Ordered;
import org.springframework.util.ReflectionUtils;

/**
 * Measures every filter, whoever added it.
 *
 * <p>Filters come from beans, from annotations and from code that calls the server, and only the
 * server knows all of them. It has a moment after the last one was added and before the first one
 * starts, in which each filter is put into a {@link TracedFilter}. A bean stays what it is, so the
 * app can still inject it.
 */
final class FilterSteps implements ServletContextInitializer, Ordered {

  private final WebNames names;
  private final Routes routes;

  FilterSteps(WebNames names, Routes routes) {
    this.names = names;
    this.routes = routes;
  }

  /**
   * First, so that its listener hears about a request before the others and its filter runs first.
   */
  @Override
  public int getOrder() {
    return HIGHEST_PRECEDENCE;
  }

  @Override
  public void onStartup(ServletContext context) {
    context.addListener(new RequestListener(routes));
    add(context, "vitthas", new RequestFilter(routes, false));
    context.addListener(new BeforeFiltersStart(context));
  }

  static void add(ServletContext context, String name, RequestFilter filter) {
    FilterRegistration.Dynamic registration = context.addFilter(name, filter);
    registration.setAsyncSupported(true);
    registration.addMappingForUrlPatterns(EnumSet.allOf(DispatcherType.class), false, "/*");
  }

  /**
   * @param context the one that a listener gets does not tell about filters
   */
  private final class BeforeFiltersStart implements ServletContextListener {

    private final ServletContext context;

    BeforeFiltersStart(ServletContext context) {
      this.context = context;
    }

    @Override
    public void contextInitialized(ServletContextEvent event) {
      Safely.run(() -> context.getFilterRegistrations().forEach(FilterSteps.this::trace));
    }
  }

  private void trace(String name, FilterRegistration registration) {
    // Tomcat, and then Jetty
    Stream.of("filterDef", "this$0")
        .map(field -> Fields.read(registration, field, Object.class))
        .filter(holder -> holder != null && call(holder, "getFilter") instanceof Filter)
        .findFirst()
        .ifPresent(holder -> swap(name, holder, (Filter) call(holder, "getFilter")));
  }

  private void swap(String name, Object holder, Filter filter) {
    // Spring Security measures its own filters, and this one only leads to them
    boolean isDoor =
        filter.getClass().getName().equals("org.springframework.web.filter.DelegatingFilterProxy");
    if (isDoor || filter instanceof RequestFilter || filter instanceof TracedFilter) {
      return;
    }
    Method setter = ReflectionUtils.findMethod(holder.getClass(), "setFilter", Filter.class);
    if (setter != null) {
      ReflectionUtils.invokeMethod(
          setter,
          holder,
          new TracedFilter(filter, names.describe(filter.getClass(), name, "servlet Filter")));
    }
  }

  private static Object call(Object target, String name) {
    Method method = ReflectionUtils.findMethod(target.getClass(), name);
    return method == null ? null : ReflectionUtils.invokeMethod(method, target);
  }
}
