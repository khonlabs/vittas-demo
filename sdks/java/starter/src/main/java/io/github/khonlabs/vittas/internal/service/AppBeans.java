package io.github.khonlabs.vittas.internal.service;

import static java.util.stream.Collectors.joining;

import io.github.khonlabs.vittas.internal.core.Safely;
import io.github.khonlabs.vittas.internal.spring.Classes;
import io.github.khonlabs.vittas.internal.spring.Proxies;
import java.io.Serializable;
import java.lang.annotation.Annotation;
import java.lang.annotation.Inherited;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import java.util.stream.Stream;
import org.springframework.beans.factory.ListableBeanFactory;
import org.springframework.boot.autoconfigure.AutoConfigurationPackages;
import org.springframework.core.ResolvableType;
import org.springframework.core.annotation.MergedAnnotation;
import org.springframework.core.annotation.MergedAnnotations;
import org.springframework.core.annotation.MergedAnnotations.SearchStrategy;
import org.springframework.stereotype.Controller;
import org.springframework.util.ClassUtils;
import org.springframework.util.ReflectionUtils;
import org.springframework.util.function.SingletonSupplier;

/** Tells the beans that the app wrote from all the others. */
final class AppBeans {

  private static final String ASPECT = "org.aspectj.lang.annotation.Aspect";

  /** Each of them has a step of its own, or only sets up the app. */
  private static final List<String> OTHER_ROLES =
      List.of(
          "org.springframework.web.bind.annotation.ControllerAdvice",
          "org.springframework.boot.context.properties.ConfigurationProperties",
          ASPECT);

  private static final List<Class<?>> OTHER_TYPES =
      Stream.of(
              "jakarta.servlet.Filter",
              "jakarta.servlet.Servlet",
              "org.springframework.beans.factory.FactoryBean",
              "org.springframework.beans.factory.config.BeanFactoryPostProcessor",
              "org.springframework.beans.factory.config.BeanPostProcessor",
              "org.springframework.web.method.support.HandlerMethodArgumentResolver",
              "org.springframework.web.method.support.HandlerMethodReturnValueHandler",
              "org.springframework.web.servlet.HandlerExceptionResolver",
              "org.springframework.web.servlet.HandlerInterceptor")
          .map(AppBeans::find)
          .filter(Objects::nonNull)
          .toList();

  /**
   * Their other methods are only for Spring, such as those that make beans, or have a step already.
   */
  private static final List<String> ONLY_TRIGGERS =
      List.of(
          "org.springframework.context.annotation.Configuration",
          "org.springframework.stereotype.Controller");

  private static final String ROUTE = "org.springframework.web.bind.annotation.RequestMapping";
  private static final String COMPONENT = "org.springframework.stereotype.Component";

  private final ListableBeanFactory beans;

  /** How many beans there are of an interface of the app. */
  private final Map<Class<?>, Integer> counts = new ConcurrentHashMap<>();

  /** Found when the first bean asks, because every bean is known by then. */
  private final Supplier<Set<Class<?>>> answers = SingletonSupplier.of(this::findAnswers);

  private final Supplier<String> pointcuts = SingletonSupplier.of(this::findPointcuts);

  AppBeans(ListableBeanFactory beans) {
    this.beans = beans;
  }

  private static Class<?> find(String name) {
    ClassLoader loader = AppBeans.class.getClassLoader();
    return ClassUtils.isPresent(name, loader) ? ClassUtils.resolveClassName(name, loader) : null;
  }

  /** Says no to a class that Java cannot look into, because a library that it uses is missing. */
  boolean isMeasured(Class<?> given) {
    return Safely.get(() -> isMeasurable(given), false);
  }

  private boolean isMeasurable(Class<?> given) {
    if (Proxy.isProxyClass(given) || ClassUtils.isLambdaClass(given)) {
      return false;
    }
    Class<?> type = Classes.writtenBy(given);
    if (Classes.isFramework(type)
        || OTHER_TYPES.stream().anyMatch(other -> other.isAssignableFrom(type))) {
      return false;
    }
    MergedAnnotations annotations = annotationsOf(type);
    return (isInApp(type) || annotations.isPresent(COMPONENT))
        && OTHER_ROLES.stream().noneMatch(annotations::isPresent)
        && (!hasOnlyTriggers(annotations) || Trigger.isIn(type))
        && !comparesItself(type)
        && !isToldApart(type)
        && Stream.of(type.getAnnotations()).noneMatch(this::isReadByTheApp)
        && !isCopied(type)
        && Proxies.isReplaceable(type);
  }

  /**
   * An app with several implementations of an interface often keeps them in a map by their class,
   * or asks each for the type of what it handles. A proxy has another class and does not tell.
   */
  private boolean isToldApart(Class<?> type) {
    boolean hasMarks =
        Stream.of(ReflectionUtils.getUniqueDeclaredMethods(type))
            .flatMap(method -> Stream.of(method.getAnnotations()))
            .anyMatch(mark -> isReadByTheApp(mark) && !isForSpring(mark.annotationType()));
    return hasMarks
        || Stream.of(ClassUtils.getAllInterfacesForClass(type))
            .filter(this::isInApp)
            .anyMatch(part -> part.getTypeParameters().length > 0 || countOf(part) > 1);
  }

  private int countOf(Class<?> type) {
    // Not while the map is being changed, because looking at a bean can lead back here
    Integer known = counts.get(type);
    if (known == null) {
      known = beans.getBeanNamesForType(type, true, false).length;
      counts.put(type, known);
    }
    return known;
  }

  /** Such as {@code @AdminOnly} with {@code @PreAuthorize} on it, or one that an aspect is for. */
  private boolean isForSpring(Class<? extends Annotation> mark) {
    return Stream.of(mark.getAnnotations()).anyMatch(on -> Classes.isFramework(on.annotationType()))
        || pointcuts.get().contains(mark.getSimpleName());
  }

  /** What the aspects of the app say about themselves, with the types of their arguments. */
  private String findPointcuts() {
    Class<?> aspect = find(ASPECT);
    if (aspect == null) {
      return "";
    }
    return Stream.of(beans.getBeanNamesForAnnotation(aspect.asSubclass(Annotation.class)))
        .map(name -> beans.getType(name, false))
        .filter(Objects::nonNull)
        .flatMap(type -> Stream.of(ReflectionUtils.getUniqueDeclaredMethods(type)))
        .map(method ->
            Arrays.toString(method.getAnnotations()) + Arrays.toString(method.getParameterTypes()))
        .collect(joining());
  }

  /**
   * Whether something writes down what is in the bean, such as a session that is kept in Redis or
   * the JSON of an answer. That would find Spring's parts of the proxy.
   */
  private boolean isCopied(Class<?> type) {
    return Serializable.class.isAssignableFrom(type)
        || answers.get().stream().anyMatch(answer -> answer.isAssignableFrom(type))
        || Stream.of(beans.getBeanNamesForType(type, true, false))
            .anyMatch(name -> !beans.isSingleton(name));
  }

  /** The types of the app that its controllers give back. */
  private Set<Class<?>> findAnswers() {
    Set<Class<?>> found = new HashSet<>();
    for (String name : beans.getBeanNamesForAnnotation(Controller.class)) {
      Class<?> type = beans.getType(name, false);
      if (type != null) {
        ReflectionUtils.doWithMethods(
            Classes.writtenBy(type),
            method -> collect(ResolvableType.forMethodReturnType(method, type), found),
            // A controller can also be a record, with a method for each service that it uses
            method ->
                MergedAnnotations.from(method, SearchStrategy.TYPE_HIERARCHY).isPresent(ROUTE));
      }
    }
    return found;
  }

  private void collect(ResolvableType type, Set<Class<?>> found) {
    Class<?> known = type.resolve();
    if (known != null && isInApp(known)) {
      found.add(known);
    }
    Stream.of(type.getGenerics()).forEach(part -> collect(part, found));
  }

  /** {@code a.equals(b)} looks into the fields of {@code b}, and those of a proxy are empty. */
  private static boolean comparesItself(Class<?> type) {
    Method equals = ReflectionUtils.findMethod(type, "equals", Object.class);
    return equals != null && equals.getDeclaringClass() != Object.class;
  }

  /**
   * An annotation that the app made up, such as {@code @Handles("order")}. The app may look for it
   * on the class of the bean, and a proxy has another class. One that only gives {@code @Component}
   * another name says nothing that is worth looking for.
   */
  private boolean isReadByTheApp(Annotation annotation) {
    Class<? extends Annotation> type = annotation.annotationType();
    if (!isInApp(type) || type.isAnnotationPresent(Inherited.class)) {
      return false;
    }
    MergedAnnotation<?> read = MergedAnnotation.from(annotation);
    boolean isOnlyAName =
        MergedAnnotations.from(type).isPresent(COMPONENT)
            && Stream.of(type.getDeclaredMethods())
                .allMatch(value -> read.hasDefaultValue(value.getName()));
    return !isOnlyAName;
  }

  boolean isMeasured(Method method, Class<?> given) {
    return Safely.get(() -> isMeasurable(method, given), false);
  }

  private static boolean isMeasurable(Method method, Class<?> given) {
    if (Classes.isFramework(method.getDeclaringClass()) || ReflectionUtils.isObjectMethod(method)) {
      return false;
    }
    Class<?> type = Classes.writtenBy(given);
    return !hasOnlyTriggers(annotationsOf(type)) || Trigger.of(method, type) != null;
  }

  private static boolean hasOnlyTriggers(MergedAnnotations annotations) {
    return ONLY_TRIGGERS.stream().anyMatch(annotations::isPresent);
  }

  private static MergedAnnotations annotationsOf(Class<?> type) {
    return MergedAnnotations.from(type, SearchStrategy.TYPE_HIERARCHY);
  }

  /** Beans can also come from methods, without any annotation on their class. */
  private boolean isInApp(Class<?> type) {
    return AutoConfigurationPackages.has(beans)
        && AutoConfigurationPackages.get(beans).stream()
            .anyMatch(name -> (type.getPackageName() + ".").startsWith(name + "."));
  }
}
