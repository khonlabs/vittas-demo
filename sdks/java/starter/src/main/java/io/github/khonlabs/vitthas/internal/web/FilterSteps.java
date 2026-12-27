package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.spring.Classes;
import io.github.khonlabs.vitthas.internal.spring.Fields;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterRegistration;
import jakarta.servlet.ServletContext;
import jakarta.servlet.ServletContextEvent;
import jakarta.servlet.ServletContextListener;
import java.lang.reflect.Method;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.springframework.boot.web.servlet.ServletContextInitializer;
import org.springframework.core.Ordered;
import org.springframework.util.ReflectionUtils;
import org.springframework.web.filter.DelegatingFilterProxy;

/**
 * Measures every filter, whoever added it.
 *
 * <p>Filters come from beans, from annotations and from code that calls the server, and only the
 * server knows all of them. It has a moment after the last one was added and before the first one
 * starts, in which each filter is put into a {@link TracedFilter}. A bean stays what it is, so the
 * app can still inject it.
 */
final class FilterSteps implements ServletContextInitializer, Ordered {

  /** Every app has these, and none of them does anything worth a step. */
  private static final Pattern TRIVIAL =
      Pattern.compile(
          "(?:Ordered)?(?:CharacterEncoding|FormContent|HiddenHttpMethod|RequestContext)Filter"
              + "|WsFilter");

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
      Safely.run(() -> holdersIn(context).forEach(FilterSteps.this::trace));
    }
  }

  /** What the server keeps each filter in. */
  private static Map<String, Object> holdersIn(ServletContext context) {
    Map<String, Object> holders = new HashMap<>();
    Object jetty = call(context, "getContext", "getServletContextHandler", "getServletHandler");
    if (jetty != null && call(jetty, "getFilters") instanceof Object[] all) {
      Stream.of(all).forEach(holder -> holders.put((String) call(holder, "getName"), holder));
      return holders;
    }
    context
        .getFilterRegistrations()
        .forEach((name, registration) -> {
          Object tomcat = Fields.read(registration, "filterDef", Object.class);
          if (tomcat != null) {
            holders.put(name, tomcat);
          }
        });
    return holders;
  }

  private void trace(String name, Object holder) {
    // Jetty only gives it back this way before it has started
    Object found = call(holder, "getInstance");
    if (!((found == null ? call(holder, "getFilter") : found) instanceof Filter filter)) {
      return;
    }
    // Spring Security measures its own filters, and this one only leads to them
    boolean isDoor = filter instanceof DelegatingFilterProxy;
    boolean isTrivial =
        Classes.isFramework(filter.getClass())
            && TRIVIAL.matcher(filter.getClass().getSimpleName()).matches();
    boolean isOwn = filter instanceof RequestFilter || filter instanceof TracedFilter;
    if (isDoor || isTrivial || isOwn) {
      return;
    }
    Method setter = ReflectionUtils.findMethod(holder.getClass(), "setFilter", Filter.class);
    if (setter != null) {
      ReflectionUtils.invokeMethod(
          setter,
          holder,
          new TracedFilter(
              filter, names.describe(filter.getClass(), name, Layer.MIDDLEWARE, "servlet Filter")));
    }
  }

  /** Calls each method on what the one before it gave. */
  private static Object call(Object target, String... names) {
    Object result = target;
    for (String name : names) {
      Method method = ReflectionUtils.findMethod(result.getClass(), name);
      boolean canCall = method != null && method.trySetAccessible();
      result = canCall ? ReflectionUtils.invokeMethod(method, result) : null;
      if (result == null) {
        return null;
      }
    }
    return result;
  }
}
