package io.github.khonlabs.vitthas.internal.web;

import io.github.khonlabs.vitthas.internal.core.Layer;
import io.github.khonlabs.vitthas.internal.core.Names;
import io.github.khonlabs.vitthas.internal.core.Safely;
import io.github.khonlabs.vitthas.internal.core.Step;
import io.github.khonlabs.vitthas.internal.core.StepOptions;
import io.github.khonlabs.vitthas.internal.spring.Classes;
import java.lang.annotation.Annotation;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Stream;
import org.springframework.core.MethodParameter;
import org.springframework.core.annotation.AnnotationUtils;
import org.springframework.core.convert.ConversionService;
import org.springframework.http.HttpEntity;
import org.springframework.util.StringUtils;
import org.springframework.validation.annotation.ValidationAnnotationUtils;
import org.springframework.web.bind.annotation.CookieValue;
import org.springframework.web.bind.annotation.MatrixVariable;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.annotation.ModelAttributeMethodProcessor;
import org.springframework.web.method.annotation.RequestParamMethodArgumentResolver;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.method.support.UriComponentsContributor;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * Measures how the arguments of a controller are read from the request and checked. Each of them is
 * a step of its own, so a request that was rejected says which part was wrong.
 */
final class ArgumentSteps {

  private ArgumentSteps() {}

  static void trace(RequestMappingHandlerAdapter adapter) {
    List<HandlerMethodArgumentResolver> resolvers = adapter.getArgumentResolvers();
    if (resolvers != null) {
      adapter.setArgumentResolvers(resolvers.stream().map(ArgumentSteps::trace).toList());
    }
  }

  private static HandlerMethodArgumentResolver trace(HandlerMethodArgumentResolver resolver) {
    if (resolver instanceof Traced) {
      return resolver;
    }
    return resolver instanceof UriComponentsContributor contributor
        ? new TracedContributor(resolver, contributor)
        : new Traced(resolver);
  }

  private static class Traced implements HandlerMethodArgumentResolver {

    private final HandlerMethodArgumentResolver resolver;

    /** Nothing for an argument that is not worth a step. */
    private final Map<MethodParameter, Optional<StepOptions>> descriptions =
        new ConcurrentHashMap<>();

    Traced(HandlerMethodArgumentResolver resolver) {
      this.resolver = resolver;
    }

    @Override
    public boolean supportsParameter(MethodParameter parameter) {
      return resolver.supportsParameter(parameter);
    }

    @Override
    public Object resolveArgument(
        MethodParameter parameter,
        ModelAndViewContainer container,
        NativeWebRequest request,
        WebDataBinderFactory binders)
        throws Exception {
      Exchange exchange = Exchange.of(request);
      if (exchange == null || !exchange.pauseHandler()) {
        return resolver.resolveArgument(parameter, container, request, binders);
      }
      Step step =
          Safely.get(
              () ->
                  descriptions
                      .computeIfAbsent(parameter, unknown -> describe(resolver, unknown))
                      .map(exchange::begin)
                      .orElse(Step.NONE),
              Step.NONE);
      try {
        Object value = resolver.resolveArgument(parameter, container, request, binders);
        exchange.end(step, null);
        exchange.resumeHandler();
        return value;
      } catch (Throwable thrown) {
        Safely.run(() -> explain(step, thrown, parameter));
        exchange.end(step, thrown);
        throw thrown;
      }
    }

    private static void explain(Step step, Throwable thrown, MethodParameter parameter) {
      String name = parameter.getParameterName();
      String invalid = InvalidFields.in(thrown, name == null ? "" : name);
      if (invalid != null) {
        step.describe(Names.INVALID, invalid);
      }
    }
  }

  /** Spring builds links to controllers with the same objects that read their arguments. */
  private static final class TracedContributor extends Traced implements UriComponentsContributor {

    private final UriComponentsContributor contributor;

    TracedContributor(
        HandlerMethodArgumentResolver resolver, UriComponentsContributor contributor) {
      super(resolver);
      this.contributor = contributor;
    }

    @Override
    public void contributeMethodArgument(
        MethodParameter parameter,
        Object value,
        UriComponentsBuilder builder,
        Map<String, Object> variables,
        ConversionService conversion) {
      contributor.contributeMethodArgument(parameter, value, builder, variables, conversion);
    }
  }

  private static Optional<StepOptions> describe(
      HandlerMethodArgumentResolver resolver, MethodParameter parameter) {
    if (!Classes.isFramework(resolver.getClass())) {
      StepOptions own =
          StepOptions.of(
              Classes.nameOf(resolver.getClass()), Layer.PIPE, "HandlerMethodArgumentResolver");
      return Optional.of(Classes.inPackage(own, resolver.getClass()).lazy());
    }
    return partOf(resolver, parameter)
        .map(part -> {
          boolean isChecked =
              Stream.of(parameter.getParameterAnnotations())
                  .anyMatch(
                      rule -> ValidationAnnotationUtils.determineValidationHints(rule) != null);
          StepOptions options =
              StepOptions.of(
                  part.name() + " (" + part.source() + ")",
                  Layer.PIPE,
                  (isChecked ? "@Valid " : "") + part.nativeName());
          return isChecked ? options : options.lazy();
        });
  }

  /**
   * @param source the part of the request that the argument comes from
   */
  private record Part(String name, String source, String nativeName) {}

  private static Optional<Part> partOf(
      HandlerMethodArgumentResolver resolver, MethodParameter parameter) {
    String type = parameter.nestedIfOptional().getNestedParameterType().getSimpleName();
    for (Annotation annotation : parameter.getParameterAnnotations()) {
      String nativeName = "@" + annotation.annotationType().getSimpleName();
      if (annotation instanceof RequestBody) {
        return Optional.of(new Part(type, "body", nativeName));
      }
      String source = sourceOf(annotation);
      if (source != null) {
        String declared = (String) AnnotationUtils.getValue(annotation);
        String name = StringUtils.hasText(declared) ? declared : parameter.getParameterName();
        return Optional.of(new Part(name == null ? type : name, source, nativeName));
      }
    }
    if (HttpEntity.class.isAssignableFrom(parameter.getParameterType())) {
      return Optional.of(new Part(type, "body", type));
    }
    if (resolver instanceof ModelAttributeMethodProcessor) {
      return Optional.of(new Part(type, "query", "@ModelAttribute"));
    }
    if (resolver instanceof RequestParamMethodArgumentResolver) {
      String name = parameter.getParameterName();
      return Optional.of(new Part(name == null ? type : name, "query", "@RequestParam"));
    }
    // Things of the framework, such as the request itself
    return Optional.empty();
  }

  private static String sourceOf(Annotation annotation) {
    if (annotation instanceof PathVariable || annotation instanceof MatrixVariable) {
      return "path";
    }
    if (annotation instanceof RequestParam) {
      return "query";
    }
    if (annotation instanceof RequestHeader) {
      return "header";
    }
    if (annotation instanceof CookieValue) {
      return "cookie";
    }
    return annotation instanceof RequestPart ? "body" : null;
  }
}
