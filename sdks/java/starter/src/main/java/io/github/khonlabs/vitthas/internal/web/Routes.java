package io.github.khonlabs.vitthas.internal.web;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.MappingMatch;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.stream.Stream;
import org.springframework.http.server.PathContainer;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.servlet.HandlerMapping;
import org.springframework.web.servlet.mvc.method.RequestMappingInfo;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import org.springframework.web.util.pattern.PathPattern;

/** Finds the pattern of a request, such as {@code /orders/{id}}. */
final class Routes {

  private record Known(PathPattern pattern, Set<RequestMethod> methods) {

    /** No methods means every method. */
    private boolean accepts(String method) {
      return methods.isEmpty() || methods.stream().anyMatch(known -> known.name().equals(method));
    }
  }

  private final List<Known> known = new CopyOnWriteArrayList<>();

  void add(RequestMappingHandlerMapping mapping) {
    known.addAll(
        mapping.getHandlerMethods().keySet().stream().flatMap(Routes::patternsOf).toList());
  }

  private static Stream<Known> patternsOf(RequestMappingInfo route) {
    if (route.getPathPatternsCondition() == null) {
      return Stream.empty();
    }
    return route.getPathPatternsCondition().getPatterns().stream()
        .map(pattern -> new Known(pattern, route.getMethodsCondition().getMethods()));
  }

  /** What Spring found for this request. */
  static String of(HttpServletRequest request) {
    Object pattern = request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
    return pattern == null ? null : prefixOf(request) + pattern;
  }

  /**
   * Looks for the route of a request that Spring never got to see, because a filter answered it.
   * Gives nothing when there is no route for it.
   */
  String search(HttpServletRequest request) {
    String prefix = prefixOf(request);
    String path = request.getRequestURI();
    if (!path.startsWith(prefix)) {
      return null;
    }
    PathContainer parts = PathContainer.parsePath(path.substring(prefix.length()));
    return known.stream()
        .filter(route -> route.pattern().matches(parts))
        .min(
            Comparator.<Known, Boolean>comparing(route -> !route.accepts(request.getMethod()))
                .thenComparing(Known::pattern))
        .map(route -> prefix + route.pattern().getPatternString())
        .orElse(null);
  }

  /** The path that the whole app or the servlet of Spring has in front of its routes. */
  private static String prefixOf(HttpServletRequest request) {
    boolean hasPath = request.getHttpServletMapping().getMappingMatch() == MappingMatch.PATH;
    return request.getContextPath() + (hasPath ? request.getServletPath() : "");
  }
}
